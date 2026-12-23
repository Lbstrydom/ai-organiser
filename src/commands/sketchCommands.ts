import { actionName } from '../core/actionRegistry';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { Editor, MarkdownFileInfo, MarkdownView, Notice, Platform, TFile } from 'obsidian';
import AIOrganiserPlugin from '../main';
import { isFeatureEnabled } from '../services/featureService';
import { sketchPages } from '../services/sketch/sketchExport';
import { sketchStart } from '../services/sketch/sketchPage';
import { addMenuProvider } from '../ui/pluginMenu';
import { SketchPadModal } from '../ui/modals/SketchPadModal';

/** A new page in the note of this view: at the cursor while it is open for writing, else at its end. */
function newPage(plugin: AIOrganiserPlugin, view: MarkdownView): void {
    if (!view.file) { new Notice(plugin.t.messages.openNoteFirst || 'Open a note first'); return; }
    new SketchPadModal(plugin, { note: view.file.path, place: { view, editor: view.editor } }).open();
}

/** A saved page to write on, from the note that shows it. */
async function openPage(plugin: AIOrganiserPlugin, file: TFile, start: number): Promise<void> {
    const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
    const opened = await sketchPages(plugin).open(file, start, view?.file?.path ?? null);
    if (!opened.ok) { new Notice(formatGuidance(describeError(plugin.t, opened.error)), 9000); return; }
    new SketchPadModal(plugin, { note: view?.file?.path ?? null, place: view ? { view, editor: view.editor } : null, saved: opened.value }).open();
}

/** One tap from any open note, on a phone or tablet, where the command list is a long way off. */
function addPencil(plugin: AIOrganiserPlugin): void {
    const drawn = new Map<MarkdownView, HTMLElement>();
    const look = (): void => {
        const on = isFeatureEnabled(plugin.settings, 'sketch');
        const views = on ? plugin.app.workspace.getLeavesOfType('markdown').flatMap((l) => (l.view instanceof MarkdownView ? [l.view] : [])) : [];
        for (const [view, el] of drawn) if (!views.includes(view)) { el.remove(); drawn.delete(view); }
        for (const view of views) if (!drawn.has(view)) drawn.set(view, view.addAction('pencil-line', plugin.t.sketch.writeHere, () => newPage(plugin, view)));
    };
    plugin.registerEvent(plugin.app.workspace.on('layout-change', look));
    plugin.register(() => { for (const el of drawn.values()) el.remove(); });
    plugin.app.workspace.onLayoutReady(look);
}

/** A tap with a pen or a finger on a saved page opens it. A mouse has the right-click menu, and its click selects as always. */
function openOnTap(plugin: AIOrganiserPlugin): void {
    plugin.registerDomEvent(activeDocument, 'click', (event: MouseEvent) => {
        const type = 'pointerType' in event ? event.pointerType : '';
        if ((type !== 'touch' && type !== 'pen') || !isFeatureEnabled(plugin.settings, 'sketch')) return;
        const embed = (event.target as HTMLElement | null)?.closest?.('.internal-embed.image-embed, .image-embed');
        const link = embed?.getAttribute('src')?.split(/[#|]/)[0] ?? '';
        const start = sketchStart(link);
        const file = start === null ? null : plugin.app.metadataCache.getFirstLinkpathDest(link, plugin.app.workspace.getActiveFile()?.path ?? '');
        if (start === null || !file) return;
        event.preventDefault();
        event.stopPropagation();
        void openPage(plugin, file, start);
    }, { capture: true });
}

export function registerSketchCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'new-sketch',
        name: actionName(plugin.t, 'new-sketch'),
        icon: 'pencil',
        editorCallback: (editor: Editor, ctx: MarkdownView | MarkdownFileInfo) => {
            const view = ctx instanceof MarkdownView ? ctx : null;
            if (!view) {
                new Notice(plugin.t.messages.openNoteFirst || 'Open a note first');
                return;
            }
            newPage(plugin, view);
        }
    });
    addMenuProvider(plugin, (target) => {
        const file = target.kind === 'file' ? target.file : null;
        const start = file && isFeatureEnabled(plugin.settings, 'sketch') ? sketchStart(file.path) : null;
        return file && start !== null ? [{ id: 'open-sketch-page', title: plugin.t.sketch.writeOn, icon: 'pencil-line', priority: 'cursor' as const, run: () => openPage(plugin, file, start) }] : [];
    });
    if (Platform.isMobile) addPencil(plugin);
    // Pages that were being written when the app went away
    plugin.app.workspace.onLayoutReady(() => {
        openOnTap(plugin);
        void sketchPages(plugin).finishLeft().then((done) => {
            for (const r of done) new Notice(r.ok ? plugin.t.sketch.recovered.replace('{path}', () => r.value.file.path) : formatGuidance(describeError(plugin.t, r.error)), 12_000);
        });
    });
}
