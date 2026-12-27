/**
 * The only pdf.js code of the Scribe import: Obsidian's bundled pdf.js, asked to decode images itself (no platform decoder),
 * so that the same picture gives the same pixels, and the same hash, on every computer and phone.
 */
import { loadPdfJs } from 'obsidian';
import { Result, ok, err } from '../../core/result';
import { logger } from '../../utils/logger';
import {
    MAX_SCRIBE_BYTES, MAX_SCRIBE_PAGES, THUMB_H, THUMB_W,
    type DocImage, type DocInk, type DocPage, type DocText, type OpenedScribePdf, type ScribePictures,
} from './scribeDocument';

/** What this module uses of pdf.js. */
export interface ScribePdfLib {
    getDocument(src: Record<string, unknown>): { promise: Promise<PdfDoc> };
    OPS: Record<string, number>;
}
interface PdfDoc {
    numPages: number;
    getPage(n: number): Promise<PdfPage>;
    destroy(): Promise<void> | void;
}
interface PdfPage {
    getViewport(o: { scale: number; offsetX?: number; offsetY?: number }): { width: number; height: number; convertToViewportRectangle?: (r: number[]) => number[] };
    getTextContent(): Promise<{ items: Array<{ str?: string; transform?: number[]; height?: number }> }>;
    getAnnotations(): Promise<Array<{ subtype: string; rect: number[]; inkLists?: unknown[] }>>;
    getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[][] }>;
    render(o: { canvasContext: unknown; viewport: unknown }): { promise: Promise<void> };
    objs: { get(name: string, cb: (o: unknown) => void): void };
    commonObjs?: { get(name: string, cb: (o: unknown) => void): void };
    cleanup?: () => void;
}

export interface ScribePdfDeps {
    loadPdfJs: () => Promise<unknown>;
    createCanvas: (w: number, h: number) => HTMLCanvasElement | null;
    sha256: (bytes: Uint8Array) => Promise<string>;
}

export const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
    const digest = await window.crypto.subtle.digest('SHA-256', bytes as BufferSource);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
};

export const defaultPdfDeps = (): ScribePdfDeps => ({
    loadPdfJs: async () => (await loadPdfJs()) ?? (window as { pdfjsLib?: unknown }).pdfjsLib,
    createCanvas: (w, h) => {
        const canvas = activeDocument.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        return canvas;
    },
    sha256: sha256Hex,
});

/** pdf.js has given an ink stroke as points ({x,y}) and as a flat list of numbers. */
export function strokeOf(list: unknown): number[] {
    if (!list || typeof list !== 'object') return [];
    const values = Array.isArray(list) || ArrayBuffer.isView(list) ? Array.from(list as ArrayLike<unknown>) : Object.values(list);
    const out: number[] = [];
    for (const v of values) {
        if (typeof v === 'number') out.push(v);
        else if (v && typeof v === 'object' && 'x' in v && 'y' in v) out.push(Number((v as { x: unknown }).x), Number((v as { y: unknown }).y));
    }
    return out;
}

interface RawImage { width: number; height: number; kind?: number; data?: Uint8Array | Uint8ClampedArray }

/** Far above a Scribe page (4.6 million); more is not an export and is not decoded. */
const MAX_PIXELS = 40_000_000;
const MAX_RENDER_HEIGHT = 4000;

/** Grey level (0-255) of every pixel, for the three kinds pdf.js gives: 1 bit, RGB, RGBA. */
export function greyOf(img: RawImage): Uint8Array | null {
    const { width, height, data } = img;
    if (!data || width <= 0 || height <= 0 || width * height > MAX_PIXELS) return null;
    const out = new Uint8Array(width * height);
    if (img.kind === 1) {
        const row = (width + 7) >> 3;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) out[y * width + x] = (data[y * row + (x >> 3)] & (128 >> (x & 7))) ? 255 : 0;
        return out;
    }
    const step = img.kind === 3 ? 4 : 3;
    for (let i = 0; i < out.length; i++) {
        const at = i * step;
        out[i] = (data[at] * 77 + data[at + 1] * 150 + data[at + 2] * 29) >> 8;
    }
    return out;
}

/** The ink grid and the ink share of a grey picture. A cell is inked when enough of its pixels are dark. */
export function inkGrid(grey: Uint8Array, width: number, height: number): { thumb: string; inkShare: number } {
    const dark = new Uint32Array(THUMB_W * THUMB_H);
    const total = new Uint32Array(THUMB_W * THUMB_H);
    let ink = 0;
    for (let y = 0; y < height; y++) {
        const row = Math.min(THUMB_H - 1, Math.floor((y * THUMB_H) / height)) * THUMB_W;
        for (let x = 0; x < width; x++) {
            const cell = row + Math.min(THUMB_W - 1, Math.floor((x * THUMB_W) / width));
            total[cell]++;
            if (grey[y * width + x] < 160) { dark[cell]++; ink++; }
        }
    }
    const bits = new Uint8Array(Math.ceil((THUMB_W * THUMB_H) / 8));
    for (let i = 0; i < dark.length; i++) if (dark[i] > total[i] * 0.01) bits[i >> 3] |= 128 >> (i & 7);
    return { thumb: btoa(String.fromCharCode(...bits)), inkShare: ink / Math.max(1, width * height) };
}

const imageObject = (page: PdfPage, name: string): Promise<RawImage | null> => new Promise((resolve) => {
    const store = name.startsWith('g_') && page.commonObjs ? page.commonObjs : page.objs;
    try { store.get(name, (o) => resolve((o as RawImage) ?? null)); } catch { resolve(null); }
});

async function pageImages(page: PdfPage, lib: ScribePdfLib, deps: ScribePdfDeps): Promise<DocImage[]> {
    const paint = new Set([lib.OPS.paintImageXObject, lib.OPS.paintJpegXObject, lib.OPS.paintInlineImageXObject].filter((n) => typeof n === 'number'));
    const ops = await page.getOperatorList();
    const out: DocImage[] = [];
    for (let i = 0; i < ops.fnArray.length; i++) {
        if (!paint.has(ops.fnArray[i])) continue;
        const arg = ops.argsArray[i]?.[0];
        const raw = typeof arg === 'string' ? await imageObject(page, arg) : (arg as RawImage | undefined) ?? null;
        const grey = raw ? greyOf(raw) : null;
        if (!raw || !grey || !raw.data) throw new Error('a picture in the file could not be read');
        const head = new TextEncoder().encode(`${raw.width}x${raw.height}:${raw.kind ?? 0}:`);
        const all = new Uint8Array(head.length + raw.data.length);
        all.set(head);
        all.set(raw.data, head.length);
        out.push({ hash: await deps.sha256(all), width: raw.width, height: raw.height, ...inkGrid(grey, raw.width, raw.height) });
    }
    return out;
}

async function readPage(page: PdfPage, lib: ScribePdfLib, deps: ScribePdfDeps): Promise<DocPage> {
    const size = page.getViewport({ scale: 1 });
    const texts: DocText[] = [];
    for (const it of (await page.getTextContent()).items) {
        if (!it.str || !it.str.trim() || !it.transform) continue;
        texts.push({ text: it.str, x: it.transform[4], y: it.transform[5], h: it.height ?? 0 });
    }
    const inks: DocInk[] = [];
    for (const a of await page.getAnnotations()) {
        if (a.subtype !== 'Ink') continue;
        const [x1, y1, x2, y2] = a.rect;
        inks.push({ rect: [x1, y1, x2, y2], strokes: (a.inkLists ?? []).map(strokeOf).filter((s) => s.length > 0) });
    }
    return { width: size.width, height: size.height, texts, inks, images: await pageImages(page, lib, deps) };
}

function pictures(pdf: PdfDoc, deps: ScribePdfDeps): ScribePictures {
    let closed = false;
    return {
        async render(index, box, maxWidth) {
            const page = await pdf.getPage(index + 1);
            try {
                const full = page.getViewport({ scale: 1 });
                const region = box ?? [0, 0, full.width, full.height];
                const width = Math.max(1, region[2] - region[0]);
                const height = Math.max(1, region[3] - region[1]);
                const scale = Math.min(maxWidth / width, MAX_RENDER_HEIGHT / height, 2.5);
                // PDF y runs upwards, the canvas downwards: shift the page so that the box lands on the canvas.
                const viewport = page.getViewport({ scale, offsetX: -region[0] * scale, offsetY: -(full.height - region[3]) * scale });
                const canvas = deps.createCanvas(Math.ceil(width * scale), Math.ceil(height * scale));
                const context = canvas?.getContext('2d');
                if (!canvas || !context) throw new Error('no canvas');
                context.fillStyle = '#ffffff';
                context.fillRect(0, 0, canvas.width, canvas.height);
                await page.render({ canvasContext: context, viewport }).promise;
                const url = canvas.toDataURL('image/jpeg', 0.75);
                canvas.width = 0;
                const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0));
                if (bytes.length === 0) throw new Error('empty picture');
                return bytes;
            } finally {
                page.cleanup?.();
            }
        },
        close() {
            if (closed) return;
            closed = true;
            void Promise.resolve(pdf.destroy()).catch((e: unknown) => logger.warn('Scribe', 'A PDF could not be closed', e));
        },
    };
}

/** Open a PDF and read what the import needs. `bytes` is copied: pdf.js takes over the buffer it is given. */
export async function openScribePdf(bytes: Uint8Array, deps: ScribePdfDeps = defaultPdfDeps()): Promise<Result<OpenedScribePdf>> {
    if (bytes.length > MAX_SCRIBE_BYTES) return err('scribe-file-too-large');
    let pdf: PdfDoc | null = null;
    try {
        const lib = (await deps.loadPdfJs()) as ScribePdfLib | undefined;
        if (!lib || typeof lib.getDocument !== 'function') return err('scribe-pdf-unreadable');
        pdf = await lib.getDocument({ data: bytes.slice(), isImageDecoderSupported: false, isOffscreenCanvasSupported: false, maxImageSize: MAX_PIXELS }).promise;
        if (pdf.numPages > MAX_SCRIBE_PAGES) {
            void pdf.destroy();
            return err('scribe-file-too-large');
        }
        const pages: DocPage[] = [];
        for (let n = 1; n <= pdf.numPages; n++) {
            const page = await pdf.getPage(n);
            pages.push(await readPage(page, lib, deps));
            page.cleanup?.();
            // Let Obsidian draw between pages of a long notebook.
            await new Promise((resolve) => window.setTimeout(resolve, 0));
        }
        return ok({ doc: { pages }, pictures: pictures(pdf, deps) });
    } catch (e) {
        logger.warn('Scribe', 'A PDF could not be read', e);
        if (pdf) void pdf.destroy();
        return err('scribe-pdf-unreadable');
    }
}
