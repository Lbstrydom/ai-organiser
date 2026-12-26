/**
 * What only the text of a note can tell the menu: whether it holds web addresses, whether it is mostly a link, whether it is an outline
 * for slides. Building a menu reads no file, so this is worked out before: when a note is opened, when it changes, and for the small notes
 * once per session, a few at a time after the start. It is remembered per file object: a rename keeps it, a deleted file frees it. A large
 * note that was not opened yet has no marks.
 */
import type { Plugin, TFile } from 'obsidian';
import { notPeopleFile } from '../core/peopleFiles';
import { logger } from '../utils/logger';
import { extractYouTubeVideoId } from './youtubeService';
import { isStorylineNote } from './chat/storylineNote';

export interface NoteTextMarks {
    readonly webLinks: boolean;
    /** A web address, or a linked file that can be read: something for a quick look. */
    readonly sources: boolean;
    readonly storyline: boolean;
    /** At least one web address, and little text beside it. */
    readonly mostlyLink: boolean;
    /** It is mostly a link, and that link is one YouTube video. */
    readonly video: boolean;
}

/** The most text beside its links that a note may have and still be about the link: about 65 words, a title and a description. */
export const LINK_NOTE_MAX_TEXT = 400;
/** A larger note is an ordinary note, however little text of its own it has: the same answer before and after it was opened. */
export const LINK_NOTE_MAX_SIZE = 8192;
/** The most notes read ahead in one session, the newest first. */
export const FILL_MAX = 2000;
const FILL_START_MS = 5000;
/** Work this long, then leave the app alone for a moment. */
const FILL_SLICE_MS = 8;
const FILL_PAUSE_MS = 30;

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
const URL = /https?:\/\/[^\s<>)\]"']+/g;

/** How much text a note has beside its addresses: no properties, no headings, no markdown around a link. */
export const textBesideLinks = (text: string): number => besideLinks(text.replace(FRONTMATTER, ''));

/** The same for a text whose properties are already off: taking them off twice would take a part between two rules for properties. */
// The link's target carries the extension, never its label
const LINKED_SOURCE = /(\[\[[^[\]|#\n]*\.(pdf|docx?|pptx?|xlsx?|rtf|txt|mp3|m4a|wav|ogg|webm)(?=[\]|#])|\]\([^)\]\s"]*\.(pdf|docx?|pptx?|xlsx?|rtf|txt|mp3|m4a|wav|ogg|webm)(?=[)#\s]))/i;

function besideLinks(body: string): number {
    return body.replace(URL, '')
        .replace(/^#{1,6}[ \t].*$/gm, '')
        .replace(/[[\]()<>!*_>`-]/g, '')
        .replace(/\s+/g, ' ').trim().length;
}

/** In bytes, as the size of a file is: the same note is small or not before and after it was opened. */
const isSmall = (text: string): boolean => text.length <= LINK_NOTE_MAX_SIZE && new TextEncoder().encode(text).length <= LINK_NOTE_MAX_SIZE;

/** Every address in this small text is the same YouTube video. */
function isOneVideo(body: string): boolean {
    const ids = new Set((body.match(URL) ?? []).map(extractYouTubeVideoId));
    return ids.size === 1 && !ids.has(null);
}

export function readTextMarks(text: string): NoteTextMarks {
    const body = text.replace(FRONTMATTER, '');
    const webLinks = /https?:\/\//.test(text);
    const mostlyLink = /https?:\/\//.test(body) && isSmall(text) && besideLinks(body) <= LINK_NOTE_MAX_TEXT;
    const sources = webLinks || LINKED_SOURCE.test(text);
    return { webLinks, sources, storyline: text.includes('aio-slide') && isStorylineNote(text), mostlyLink, video: mostlyLink && isOneVideo(body) };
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

    /** Read ahead the small notes nobody opened yet, so that a click on one gives the same rows as when it is open. Resolves with how many were read. */
    async fill(files: readonly TFile[], read: (file: TFile) => Promise<string>, stopped: () => boolean): Promise<number> {
        const wanted = files.filter((f) => f.extension === 'md' && notPeopleFile(f) && f.stat.size > 0 && f.stat.size <= LINK_NOTE_MAX_SIZE && !this.known.has(f))
            .sort((a, b) => b.stat.mtime - a.stat.mtime).slice(0, FILL_MAX);
        let done = 0;
        let start = performance.now();
        for (const file of wanted) {
            if (stopped()) break;
            // One note that cannot be read stays unknown; the others are read
            try { await this.opened(file, read); done++; } catch (e) { logger.debug('Menu', 'A note could not be read ahead for the menu', e); }
            if (performance.now() - start >= FILL_SLICE_MS) {
                await new Promise((resolve) => window.setTimeout(resolve, FILL_PAUSE_MS));
                start = performance.now();
            }
        }
        return done;
    }

    /** Follow what is opened and changed for as long as the plugin runs; the note open at the start is read when the layout is ready. */
    watch(plugin: Plugin): void {
        const { workspace, metadataCache, vault } = plugin.app;
        const open = (file: TFile | null): void => {
            if (file) void this.opened(file, (f) => vault.cachedRead(f)).catch((e: unknown) => logger.debug('Menu', 'A note could not be read for the menu', e));
        };
        // Obsidian reports a change for every note it indexes, thousands after a sync, with its text: a small one costs nothing, a large one only when somebody opened it
        plugin.registerEvent(metadataCache.on('changed', (file, data) => {
            if (data.length <= LINK_NOTE_MAX_SIZE || this.known.has(file) || this.reading.has(file) || workspace.getActiveFile() === file) this.remember(file, data);
        }));
        plugin.registerEvent(workspace.on('file-open', open));
        let stopped = false;
        let timer = 0;
        plugin.register(() => { stopped = true; window.clearTimeout(timer); });
        workspace.onLayoutReady(() => {
            if (stopped) return;
            open(workspace.getActiveFile());
            timer = window.setTimeout(() => { void this.fill(vault.getMarkdownFiles(), (f) => vault.cachedRead(f), () => stopped); }, FILL_START_MS);
        });
    }
}
