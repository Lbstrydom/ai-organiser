/**
 * What only the text of a note can tell the menu: whether it holds web addresses, whether it is mostly a link, whether it is an outline
 * for slides. Building a menu reads no file, so this is worked out when a note is opened, kept up to date when it changes, and remembered
 * for the session, per file object: a rename keeps it, a deleted file frees it. A note not opened since the start has no marks yet.
 */
import type { Plugin, TFile } from 'obsidian';
import { logger } from '../utils/logger';
import { isStorylineNote } from './chat/storylineNote';

export interface NoteTextMarks {
    readonly webLinks: boolean;
    readonly storyline: boolean;
    /** At least one web address, and little text beside it. */
    readonly mostlyLink: boolean;
}

/** The most text beside its links that a note may have and still be about the link. */
export const LINK_NOTE_MAX_TEXT = 600;

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
const URL = /https?:\/\/[^\s<>)\]"']+/g;

/** How much text a note has beside its addresses: no properties, no headings, no markdown around a link. */
export const textBesideLinks = (text: string): number => besideLinks(text.replace(FRONTMATTER, ''));

/** The same for a text whose properties are already off: taking them off twice would take a part between two rules for properties. */
function besideLinks(body: string): number {
    return body.replace(URL, '')
        .replace(/^#{1,6}[ \t].*$/gm, '')
        .replace(/[[\]()<>!*_>`-]/g, '')
        .replace(/\s+/g, ' ').trim().length;
}

export function readTextMarks(text: string): NoteTextMarks {
    const body = text.replace(FRONTMATTER, '');
    const webLinks = /https?:\/\//.test(text);
    // A long note without its addresses can only be short when it is nearly all addresses, so the size of the text alone never decides.
    return { webLinks, storyline: text.includes('aio-slide') && isStorylineNote(text), mostlyLink: /https?:\/\//.test(body) && besideLinks(body) <= LINK_NOTE_MAX_TEXT };
}

export class TextMarks {
    private readonly known = new WeakMap<TFile, NoteTextMarks>();
    /** Counts what was remembered per file, so a slow read never replaces what a later change said. */
    private readonly turn = new WeakMap<TFile, number>();

    /** Notes being read for the first time: a change that comes meanwhile counts, and a second opening does not read again. */
    private readonly reading = new WeakSet<TFile>();

    of(file: TFile): NoteTextMarks | null { return this.known.get(file) ?? null; }

    remember(file: TFile, text: string): void {
        this.turn.set(file, (this.turn.get(file) ?? 0) + 1);
        this.known.set(file, readTextMarks(text));
    }

    /** Read a note that was just opened, once. Rejects when the file cannot be read; it then stays unknown. */
    async opened(file: TFile, read: (file: TFile) => Promise<string>): Promise<void> {
        if (file.extension !== 'md' || this.known.has(file) || this.reading.has(file)) return;
        const turn = this.turn.get(file);
        this.reading.add(file);
        try {
            const text = await read(file);
            if (this.turn.get(file) === turn) this.remember(file, text);
        } finally {
            this.reading.delete(file);
        }
    }

    /** Follow what is opened and changed for as long as the plugin runs; the note open at the start is read when the layout is ready. */
    watch(plugin: Plugin): void {
        const { workspace, metadataCache, vault } = plugin.app;
        const open = (file: TFile | null): void => {
            if (file) void this.opened(file, (f) => vault.cachedRead(f)).catch((e: unknown) => logger.debug('Menu', 'A note could not be read for the menu', e));
        };
        // Obsidian reports a change for every note it indexes, thousands after a sync: only notes somebody opened are followed
        plugin.registerEvent(metadataCache.on('changed', (file, data) => { if (this.known.has(file) || this.reading.has(file) || workspace.getActiveFile() === file) this.remember(file, data); }));
        plugin.registerEvent(workspace.on('file-open', open));
        workspace.onLayoutReady(() => open(workspace.getActiveFile()));
    }
}
