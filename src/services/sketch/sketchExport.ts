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
import { blankCode } from '../../utils/markdownFences';
import { ensureFolderExists } from '../../utils/minutesUtils';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { SketchDrafts, type SketchPage } from './sketchDraft';
import { sketchName, strokesIn, withStrokes } from './sketchPage';
import { PAGE_HEIGHT, PAGE_WIDTH, drawPage, writtenPart } from './sketchRender';
import type { StoredStroke } from './strokeManager';

export const SKETCH_NOT_SAVED = 'sketch-not-saved';
export const SKETCH_EXPORT_MIME = 'image/png';
const DRAFTS_KEY = 'ai-organiser-sketch-pages';

/** The open note a page goes into, at its cursor. */
export interface SketchPlace { view: MarkdownView; editor: Editor }
/** `inNote`: false when the picture is safe but the note could not take it. */
export interface SavedPage { file: TFile; inNote: boolean }

export function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => { if (blob) resolve(blob); else reject(new Error('Failed to export sketch')); }, SKETCH_EXPORT_MIME);
    });
}
export const buildSketchEmbed = (file: Pick<TFile, 'path'>): string => `![[${file.path}]]`;

/** A picture from its bytes, to draw or to write on. */
async function pictureOf(bytes: ArrayBuffer): Promise<ImageBitmap> {
    return createImageBitmap(new Blob([bytes], { type: SKETCH_EXPORT_MIME }));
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

/** Puts the page at the end of a note that is not open for writing. One that shows it already stays as it is. */
async function appendToNote(plugin: AIOrganiserPlugin, notePath: string, file: TFile): Promise<boolean> {
    const note = plugin.app.vault.getAbstractFileByPath(notePath);
    if (!(note instanceof TFile)) return false;
    const shown = (text: string): boolean => [...blankCode(text).matchAll(/!\[\[([^\]|#\n]+)/g)].some((m) => m[1].trim() === file.path || plugin.app.metadataCache.getFirstLinkpathDest(m[1].trim(), notePath)?.path === file.path);
    const done = await applyNoteEdit(plugin, {
        kind: 'composite', filePath: notePath, baseline: await plugin.app.vault.read(note),
        recompute: (current) => ok({ content: shown(current) ? current : `${current.replace(/\s+$/, '')}${current.trim() === '' ? '' : '\n\n'}${buildSketchEmbed(file)}\n` }),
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

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly draw: typeof render = render) {
        const app = plugin.app;
        this.drafts = new SketchDrafts({ load: () => app.loadLocalStorage(DRAFTS_KEY) as unknown, save: (v) => app.saveLocalStorage(DRAFTS_KEY, v) });
    }

    /** `embedded` and `picture` of the page may be of an earlier moment: what an earlier save of the same page did is looked up. */
    private readonly known = new Map<number, { picture: string; embedded: boolean }>();

    save(page: SketchPage, place: SketchPlace | null = null): Promise<Result<SavedPage>> {
        const run = this.turn.then(async (): Promise<Result<SavedPage>> => {
            try { return await this.saveNow(page, place); } catch (e) {
                logger.warn('Sketch', 'A page could not be saved', e);
                return err(SKETCH_NOT_SAVED);
            }
        });
        this.turn = run;
        return run;
    }

    private async saveNow(page: SketchPage, place: SketchPlace | null): Promise<Result<SavedPage>> {
        const { app, settings } = this.plugin;
        const before = this.known.get(page.start);
        const folder = normalizePath(getSketchOutputFullPath(settings));
        const path = before?.picture ?? page.picture ?? normalizePath(`${folder}/${sketchName(page.start)}`);
        const old = app.vault.getAbstractFileByPath(path);
        const was = page.flat && old instanceof TFile ? this.under.get(page.start) ?? await app.vault.readBinary(old) : null;
        if (was) this.under.set(page.start, was);
        const drawn = await this.draw(page.strokes, was ? await pictureOf(was) : null);
        // On a flat picture the strokes are part of the picture from now on: alone they would not be the page
        const bytes = page.flat ? drawn : await withStrokes(drawn, page.start, page.strokes);
        const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        let file: TFile;
        const may = assertWritable(settings, old instanceof TFile ? 'modify' : 'create', path);
        if (!may.ok) return may;
        if (old instanceof TFile) { await app.vault.modifyBinary(old, data); file = old; } else {
            await ensureFolderExists(app.vault, path.slice(0, path.lastIndexOf('/')));
            file = await app.vault.createBinary(path, data);
        }
        let inNote = page.embedded || before?.embedded === true || page.note === null;
        this.known.set(page.start, { picture: file.path, embedded: inNote });
        if (!inNote && page.note !== null) {
            const open = place && place.view.file?.path === page.note && place.view.getMode() === 'source';
            inNote = open ? assertWritable(settings, 'modify', page.note).ok && putInOpenNote(place, file) : await appendToNote(this.plugin, page.note, file);
            this.known.set(page.start, { picture: file.path, embedded: inNote });
        }
        // The words are in the vault either way; a note that is gone or protected is said, not tried again at every start
        this.drafts.letGo(page);
        return ok({ file, inNote });
    }

    /** What lay under a flat page when it was opened: each save draws the strokes on that, never on its own result. */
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

    /** A saved page to write on: its strokes, or the picture itself where it has none. */
    async open(file: TFile, start: number, note: string | null): Promise<Result<{ page: SketchPage; background: ImageBitmap | null }>> {
        await this.turn;
        try {
            const bytes = await this.plugin.app.vault.readBinary(file);
            const strokes = await strokesIn(new Uint8Array(bytes));
            const flat = strokes === null;
            const background = flat ? await pictureOf(bytes) : null;
            // Larger than a page: saving would cut it
            if (background && (background.width > PAGE_WIDTH || background.height > PAGE_HEIGHT)) return err('sketch-not-opened');
            if (flat) this.under.set(start, bytes);
            return ok({ page: { start, strokes: strokes ?? [], note, picture: file.path, flat, embedded: true }, background });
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
