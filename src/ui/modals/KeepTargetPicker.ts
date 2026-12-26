import { FuzzySuggestModal, type App, type CachedMetadata, type TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { notPeopleFile } from '../../core/peopleFiles';
import { mayKeepIn } from '../../services/filing/keepTargets';
import { isKeptHeading } from '../../utils/keptSection';

/** Whether something is kept for later in a note, from what Obsidian knows of it. A heading with nothing under it, as older versions made them, does not count. */
export function cacheHoldsKept(cache: CachedMetadata | null): boolean {
    const heading = cache?.headings?.find((h) => h.level === 2 && isKeptHeading(h.heading));
    if (!heading) return false;
    const next = cache?.sections?.find((s) => s.position.start.offset > heading.position.start.offset);
    if (!next || next.type === 'thematicBreak') return false;
    const own = next.type === 'heading' ? cache?.headings?.find((h) => h.position.start.offset === next.position.start.offset) : undefined;
    return !own || own.level > 2;
}

/** The notes a thing can be kept in: those that hold kept things first, then by last change. Protected notes, notes in folders that are left out and the lists of people are not among them. */
export function keepTargets(plugin: AIOrganiserPlugin): TFile[] {
    const { app } = plugin;
    const may = mayKeepIn(plugin);
    return app.vault.getMarkdownFiles()
        .filter((f) => notPeopleFile(f) && may(f))
        .map((file) => ({ file, holds: cacheHoldsKept(app.metadataCache.getFileCache(file)) }))
        .sort((a, b) => Number(b.holds) - Number(a.holds) || b.file.stat.mtime - a.file.stat.mtime)
        .map(({ file }) => file);
}

/** Choose the note a thing goes to. `only` leaves out more notes than keeping does. */
export class KeepTargetPicker extends FuzzySuggestModal<TFile> {
    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly onPick: (file: TFile) => void, private readonly only?: (file: TFile) => boolean) {
        super(app);
        if (only) this.emptyStateText = plugin.t.filing.addNoNote;
        this.setPlaceholder(plugin.t.modals.keepForLater.findNote);
    }

    getItems(): TFile[] { return this.only ? keepTargets(this.plugin).filter(this.only) : keepTargets(this.plugin); }
    getItemText(file: TFile): string { return file.path.replace(/\.md$/i, ''); }
    onChooseItem(file: TFile): void { this.onPick(file); }
}
