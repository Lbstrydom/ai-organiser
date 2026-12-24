/**
 * A page of the sketch pad into its picture file and its note. One page after another, each from the state it had when it was handed over.
 * The order is what makes a stop harmless: kept on the device, then the picture, then the note, then let go.
 */
import { normalizePath, TFile, type App, type Editor, type MarkdownView } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { err, ok, type Result } from '../../core/result';
import { assertWritable } from '../../core/protectedPaths';
import { getSketchOutputFullPath } from '../../core/settings';
import { insertAtCursor } from '../../utils/editorUtils';
import { logger } from '../../utils/logger';
import { asDestination, fitsWiki, swapEmbeds, writtenLinks } from '../../utils/embedLinks';
import { ensureFolderExists } from '../../utils/minutesUtils';
import { pictureSize } from '../meetingPipeline/meetingDocs/documentPictures';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { SavedPages, SketchDrafts, type DraftStorage, type SketchPage } from './sketchDraft';
import { mergePages, samePage, strokesMissing, type PageContent } from './sketchMerge';
import { conflictOf, pageIn, sketchName, sketchStart, withStrokes, writtenName, writtenOn } from './sketchPage';
import { drawPage, onPage, writtenPart } from './sketchRender';
import type { StoredStroke } from './strokeManager';

export const SKETCH_NOT_SAVED = 'sketch-not-saved';
export const SKETCH_EXPORT_MIME = 'image/png';
const DRAFTS_KEY = 'ai-organiser-sketch-pages';
/** More than this does not fit in the memory of a tablet */
const MOST_PIXELS = 100_000_000;
const LATER_MS = 60_000;
const SAVED_KEY = 'ai-organiser-sketch-saved';

/** The open note a page goes into, at its cursor. */
export interface SketchPlace { view: MarkdownView; editor: Editor }
/** `inNote`: false when the picture is safe but the note could not take it. `added`: strokes of another device that were in the file already. */
export interface SavedPage { file: TFile; inNote: boolean; added: StoredStroke[] }

export function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => { if (blob) resolve(blob); else reject(new Error('Failed to export sketch')); }, SKETCH_EXPORT_MIME);
    });
}
export const buildSketchEmbed = (file: Pick<TFile, 'path'>): string => (fitsWiki(file.path) ? `![[${file.path}]]` : `![](${asDestination(file.path, false)})`);

const TOO_LARGE = 'sketch-picture-too-large';
/** Asked before it is decoded, which is what takes the memory */
function tooLarge(bytes: ArrayBuffer): boolean {
    const size = pictureSize(new Uint8Array(bytes));
    return size !== null && size.width * size.height > MOST_PIXELS;
}

/** A picture from its bytes, to draw or to write on; one larger than the page as large as the page takes it. */
async function pictureOf(bytes: ArrayBuffer): Promise<ImageBitmap> {
    if (tooLarge(bytes)) throw new Error(TOO_LARGE);
    const whole = await createImageBitmap(new Blob([bytes]));
    const { width, height } = onPage(whole);
    if (width === whole.width && height === whole.height) return whole;
    const small = await createImageBitmap(whole, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
    whole.close();
    return small;
}

async function render(strokes: readonly StoredStroke[], background: ImageBitmap | null): Promise<Uint8Array> {
    const box = writtenPart(strokes, background);
    const canvas = activeDocument.createElement('canvas');
    canvas.width = box.width;
    canvas.height = box.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Failed to export sketch');
    ctx.translate(-box.left, -box.top);
    drawPage(ctx, strokes, background);
    return new Uint8Array(await (await canvasToBlob(canvas)).arrayBuffer());
}

/** Puts the page into a note that is not open for writing: in the place of the picture it was written on, else at the end. One that shows it already stays as it is. */
async function putInNote(plugin: AIOrganiserPlugin, notePath: string, file: TFile, on: string | null): Promise<boolean> {
    const note = plugin.app.vault.getAbstractFileByPath(notePath);
    if (!(note instanceof TFile)) return false;
    const isFile = (path: string) => (name: string): boolean => name === path || plugin.app.metadataCache.getFirstLinkpathDest(name, notePath)?.path === path;
    const shown = (text: string): boolean => writtenLinks(text).some((l) => l.embed && isFile(file.path)(l.name));
    const atEnd = (text: string): string => `${text.replace(/\s+$/, '')}${text.trim() === '' ? '' : '\n\n'}${buildSketchEmbed(file)}\n`;
    const done = await applyNoteEdit(plugin, {
        kind: 'composite', filePath: notePath, baseline: await plugin.app.vault.read(note),
        recompute: (current) => ok({ content: shown(current) ? current : (on === null ? null : swapEmbeds(current, isFile(on), file.path)) ?? atEnd(current) }),
    }, { review: false });
    return done.ok;
}

function putInOpenNote(place: SketchPlace, file: TFile): boolean {
    const embed = buildSketchEmbed(file);
    const at = insertAtCursor(place.editor, embed);
    if (at === null) return false;
    // The next page, or the next word typed, comes after this one
    place.editor.setCursor(place.editor.offsetToPos(at + embed.length));
    return true;
}

export class SketchPages {
    private turn: Promise<unknown> = Promise.resolve();
    readonly drafts: SketchDrafts;
    private readonly saved: SavedPages;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly draw: typeof render = render) {
        const app = plugin.app;
        const local = (key: string): DraftStorage => ({ load: () => app.loadLocalStorage(key) as unknown, save: (v) => app.saveLocalStorage(key, v) });
        this.drafts = new SketchDrafts(local(DRAFTS_KEY));
        this.saved = new SavedPages(local(SAVED_KEY));
    }

    /** `embedded` and `picture` of the page may be of an earlier moment: what an earlier save of the same page did is looked up. */
    private readonly known = new Map<number, { picture: string; embedded: boolean }>();

    /** One after another, whatever happens to one of them. */
    private inTurn<T>(job: () => Promise<Result<T>>): Promise<Result<T>> {
        const run = this.turn.then(async (): Promise<Result<T>> => {
            try { return await job(); } catch (e) {
                logger.warn('Sketch', 'A page could not be saved', e);
                return err(SKETCH_NOT_SAVED);
            }
        });
        this.turn = run;
        return run;
    }

    save(page: SketchPage, place: SketchPlace | null = null): Promise<Result<SavedPage>> {
        return this.inTurn(() => this.saveNow(page, place));
    }

    /** A page that neither the device nor the vault could take stays in memory and is tried again for as long as the app is open. */
    saveLater(page: SketchPage): void {
        const timer = window.setTimeout(() => {
            void this.save(page).then((saved) => { this.closed(page.start); if (!saved.ok) this.saveLater(page); });
        }, LATER_MS);
        this.plugin.register(() => window.clearTimeout(timer));
    }

    private fileAt(path: string): TFile | null {
        const file = this.plugin.app.vault.getAbstractFileByPath(path);
        return file instanceof TFile ? file : null;
    }

    private async bytesOf(file: TFile | null): Promise<ArrayBuffer | null> { return file ? this.plugin.app.vault.readBinary(file) : null; }

    private async saveNow(page: SketchPage, place: SketchPlace | null): Promise<Result<SavedPage>> {
        const before = this.known.get(page.start);
        const under = page.on === null ? null : this.under.get(page.start) ?? await this.bytesOf(this.fileAt(page.on));
        if (under) this.under.set(page.start, under);
        // The picture is gone: what was written on it is a page of its own, and an earlier copy, which still shows the picture, stays as it is
        const alone = page.on !== null && under === null;
        const own = normalizePath(`${normalizePath(getSketchOutputFullPath(this.plugin.settings))}/${sketchName(page.start)}`);
        const path = alone ? own : before?.picture ?? page.picture ?? (page.on !== null ? writtenName(page.on, page.start) : own);
        const old = this.fileAt(path);
        // Another device may have written on this page since it was opened
        const there = old ? await pageIn(new Uint8Array(await this.plugin.app.vault.readBinary(old))) : null;
        const added = there ? strokesMissing(page, there) : [];
        const now = there ? mergePages(page, there) : page;
        const written = await this.write(path, old, page.start, now, under);
        if (!written.ok) return written;
        const file = written.value;
        let inNote = !alone && (page.embedded || before?.embedded === true) || page.note === null;
        this.known.set(page.start, { picture: file.path, embedded: inNote });
        if (!inNote && page.note !== null) {
            const open = page.on === null && place && place.view.file?.path === page.note && place.view.getMode() === 'source';
            inNote = open ? assertWritable(this.plugin.settings, 'modify', page.note).ok && putInOpenNote(place, file) : await putInNote(this.plugin, page.note, file, alone ? null : page.on);
            this.known.set(page.start, { picture: file.path, embedded: inNote });
        }
        // The words are in the vault either way; a note that is gone or protected is said, not tried again at every start
        this.drafts.letGo(page);
        return ok({ file, inNote, added });
    }

    /** The picture file with these strokes in it; `under`: the picture they are written on. */
    private async write(path: string, old: TFile | null, start: number, page: PageContent, under: ArrayBuffer | null): Promise<Result<TFile>> {
        const { vault } = this.plugin.app;
        const may = assertWritable(this.plugin.settings, old ? 'modify' : 'create', path);
        if (!may.ok) return may;
        const picture = under ? await pictureOf(under) : null;
        const drawn = await this.draw(page.strokes, picture);
        // A photo takes much of the memory of a tablet
        picture?.close();
        const bytes = await withStrokes(drawn, start, page.strokes, page.gone);
        // The page is kept on this device, and the pad says it
        if (!bytes) return err('sketch-page-full');
        const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        let file = old;
        if (file) await vault.modifyBinary(file, data);
        else {
            await ensureFolderExists(vault, path.slice(0, path.lastIndexOf('/')));
            file = await vault.createBinary(path, data);
        }
        this.saved.remember(file.path, page);
        return ok(file);
    }

    /** The picture under each page that is written on one, as it was when the page was opened. */
    private readonly under = new Map<number, ArrayBuffer>();

    /** Nothing of this page is in the vault, so an empty one needs no picture. */
    isNew(page: SketchPage): boolean { return page.picture === null && !this.known.has(page.start); }

    /** The pad is done with a page. */
    closed(start: number): void {
        void this.turn.then(() => { this.under.delete(start); this.known.delete(start); });
    }

    /** Pages left on this device when the app went away: each into its picture and its note. */
    async finishLeft(): Promise<Array<Result<SavedPage>>> {
        const out: Array<Result<SavedPage>> = [];
        for (const page of this.drafts.left()) { out.push(await this.save(page)); this.closed(page.start); }
        return out;
    }

    /** Whether this device wrote on that page in the last days. */
    wrote(path: string): boolean { return this.saved.paths().includes(path); }
    wrotePaths(): string[] { return this.saved.paths(); }

    /** The file of a page this device wrote on has changed, or a conflict copy of a page came. Strokes that are not in the page go back in, and what this device erased goes out again. True: the page was written. */
    check(at: string): Promise<Result<boolean>> {
        return this.inTurn(async () => {
            const path = conflictOf(at) ?? at;
            const file = this.fileAt(path);
            const other = path === at ? null : this.fileAt(at);
            const mine = path === at ? this.saved.of(path) : other && await pageIn(new Uint8Array(await this.plugin.app.vault.readBinary(other)));
            // In a protected folder nothing was written by the app, and nothing will be
            if (!mine || !file || !assertWritable(this.plugin.settings, 'modify', path).ok) return ok(false);
            const there = await pageIn(new Uint8Array(await this.plugin.app.vault.readBinary(file)));
            if (!there) return ok(false);
            const now = mergePages(there, mine);
            // Also when only an erasure was lost: the stroke is there again, and nobody put it back
            if (samePage(there, now)) {
                // What another device erased or drew is kept here too: a still older version may come after this one
                if (path === at && !samePage(mine, now)) this.saved.remember(path, now);
                return ok(false);
            }
            const copy = writtenOn(path);
            const under = copy ? await this.bytesOf(this.fileAt(copy.original)) : null;
            // The picture under it is still on its way: looked at again at the next change or start
            if (copy && !under) return ok(false);
            const done = await this.write(path, file, copy?.start ?? sketchStart(path) ?? Date.now(), now, under);
            return done.ok ? ok(true) : done;
        });
    }

    /** A page or a picture to write on: a page with its strokes, any other picture as it is, under a new page. */
    async open(file: TFile, note: string | null): Promise<Result<{ page: SketchPage; background: ImageBitmap | null }>> {
        await this.turn;
        try {
            const bytes = await this.plugin.app.vault.readBinary(file);
            const page = await pageIn(new Uint8Array(bytes));
            // Said before anything is written, not after
            const may = assertWritable(this.plugin.settings, 'modify', page || note === null ? [file.path] : [file.path, note]);
            if (!may.ok) return may;
            if (tooLarge(bytes)) return err(TOO_LARGE);
            const copy = writtenOn(file.path);
            const first = page && copy ? this.fileAt(copy.original) : null;
            if (page && (!copy || first)) {
                const under = await this.bytesOf(first);
                const start = copy?.start ?? sketchStart(file.path) ?? Date.now();
                const background = under ? await pictureOf(under) : null;
                if (under) this.under.set(start, under);
                return ok({ page: { start, ...page, note, picture: file.path, on: first?.path ?? null, embedded: true }, background });
            }
            const start = Date.now();
            const background = await pictureOf(bytes);
            this.under.set(start, bytes);
            return ok({ page: { start, strokes: [], gone: [], note, picture: null, on: file.path, embedded: false }, background });
        } catch (e) {
            logger.warn('Sketch', 'A page could not be opened', e);
            return err('sketch-not-opened');
        }
    }
}

const pages = new WeakMap<App, SketchPages>();
/** One per vault: it knows which page is being saved. */
export function sketchPages(plugin: AIOrganiserPlugin): SketchPages {
    const had = pages.get(plugin.app);
    if (had) return had;
    const made = new SketchPages(plugin);
    pages.set(plugin.app, made);
    return made;
}
