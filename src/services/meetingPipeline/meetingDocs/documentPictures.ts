/**
 * Pictures of a document, read by the person's own AI model: size checked from the header before anything is drawn, made small,
 * sent a few at a time. The text is of that picture only, cleaned and limited. One picture without an answer is not read; a
 * failed request is an error of the run.
 */
import { err, ok, type Result } from '../../../core/result';
import type { ContentPart } from '../../adapters/types';
import { buildHandwritingPrompt, buildPicturePrompt, buildScreenshotPrompt } from '../../prompts/meetingDocumentPrompts';
import type { PictureData } from './documentTypes';
import { cleanText } from './ooxml';

export const MAX_PICTURE_PIXELS = 40_000_000;
export const PICTURE_MAX_SIDE = 2048;
export const MAX_PICTURES_PER_REQUEST = 3;
export const MAX_PICTURE_CHARS = 1_500;
export const PICTURE_ANSWER_TOKENS = 6_000;
/** A screenshot that is the whole document: a task board or a table has far more text than a picture on a slide. */
export const MAX_SCREENSHOT_CHARS = 4_500;
export const CUT_MARK = '\n[not all of the text of the picture is here]';

export interface PictureImage { base64: string; mediaType: string }
export interface PreparedPicture extends PictureImage {
    id: string;
    screenshot?: true;
    /** A screenshot cut into pieces: the pieces after the first. */
    more?: PictureImage[];
}

export interface PicturePreparePort {
    /** Converts and makes smaller (the app's image processor). */
    process(bytes: ArrayBuffer, ext: string, maxDimension: number): Promise<PictureImage>;
    /** A screenshot in pieces that keep its text readable (`planPieces`). */
    pieces(bytes: ArrayBuffer, ext: string): Promise<PictureImage[]>;
}

/** Width and height from the file's own header; null when this module cannot tell. */
export function pictureSize(bytes: Uint8Array): { width: number; height: number } | null {
    const u16 = (at: number): number => (bytes[at] << 8) | bytes[at + 1];
    const u32 = (at: number): number => u16(at) * 65536 + u16(at + 2);
    const l16 = (at: number): number => bytes[at] | (bytes[at + 1] << 8);
    const l24 = (at: number): number => l16(at) | (bytes[at + 2] << 16);
    const tag = (at: number, s: string): boolean => [...s].every((c, i) => bytes[at + i] === c.charCodeAt(0));
    if (bytes.length >= 24 && bytes[0] === 0x89 && tag(1, 'PNG')) return { width: u32(16), height: u32(20) };
    if (bytes.length >= 10 && tag(0, 'GIF8')) return { width: l16(6), height: l16(8) };
    if (bytes.length >= 26 && tag(0, 'BM')) return { width: Math.abs(l16(18) | (l16(20) << 16)), height: Math.abs(l16(22) | (l16(24) << 16)) };
    if (bytes.length >= 30 && tag(0, 'RIFF') && tag(8, 'WEBP')) {
        if (tag(12, 'VP8X')) return { width: l24(24) + 1, height: l24(27) + 1 };
        if (tag(12, 'VP8 ')) return { width: l16(26) & 0x3fff, height: l16(28) & 0x3fff };
        if (tag(12, 'VP8L')) { const v = l16(21) + l16(23) * 65536; return { width: (v % 16384) + 1, height: (Math.floor(v / 16384) % 16384) + 1 }; }
        return null;
    }
    if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
        let at = 2;
        while (at + 9 < bytes.length) {
            if (bytes[at] !== 0xff) return null;
            const marker = bytes[at + 1];
            if (marker === 0xff) { at++; continue; }
            if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: u16(at + 7), height: u16(at + 5) };
            at += 2 + u16(at + 2);
        }
    }
    return null;
}

/** CSS pixels per unit of an SVG length. A unit not listed (percent, em) makes the size unknown. */
const SVG_UNITS: Readonly<Record<string, number>> = { '': 1, px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, q: 96 / 101.6 };

/** The root's width or height in pixels; `fallback` when it states none; 0 when what it states cannot be measured. */
function svgLength(root: string, name: string, fallback: number): number {
    const stated = new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(root)?.[1];
    if (stated === undefined) return fallback;
    const m = /^\s*(\d*\.?\d+(?:e[+-]?\d+)?)\s*([a-z%]*)\s*$/i.exec(stated);
    return m ? Number(m[1]) * (SVG_UNITS[m[2].toLowerCase()] ?? 0) : 0;
}

/** An SVG is drawn only when it has no script and points at nothing outside itself, and is not absurdly large. */
/** References only within the drawing: an embedded picture would be drawn without its size having been checked. */
export function safeSvg(bytes: Uint8Array): boolean {
    const text = new TextDecoder().decode(bytes);
    if (/<!DOCTYPE|<!ENTITY|<script|<foreignObject|\son[a-z]+\s*=|@import/i.test(text)) return false;
    if (/(?:href|src)\s*=\s*["'](?!#)/i.test(text) || /url\(\s*["']?(?!#)/i.test(text)) return false;
    const root = /<svg\b[^>]*>/i.exec(text)?.[0];
    if (!root) return false;
    const box = /viewBox\s*=\s*["']\s*[-0-9.]+[\s,]+[-0-9.]+[\s,]+([0-9.]+)[\s,]+([0-9.]+)/.exec(root);
    const width = svgLength(root, 'width', Number(box?.[1] ?? 0));
    const height = svgLength(root, 'height', Number(box?.[2] ?? 0));
    return width > 0 && height > 0 && width * height <= MAX_PICTURE_PIXELS;
}

/** Null when the picture must not or cannot be drawn: it counts as not read. */
export async function preparePicture(picture: PictureData, id: string, port: PicturePreparePort): Promise<PreparedPicture | null> {
    if (picture.ext === 'svg') {
        if (!safeSvg(picture.bytes)) return null;
    } else {
        const size = pictureSize(picture.bytes);
        if (!size || size.width < 1 || size.height < 1 || size.width * size.height > MAX_PICTURE_PIXELS) return null;
    }
    try {
        const own = picture.bytes.slice().buffer;
        if (picture.screenshot) {
            const [first, ...more] = await port.pieces(own, picture.ext);
            if (!first || [first, ...more].some((x) => x.base64 === '')) return null;
            return { id, ...first, screenshot: true, ...(more.length > 0 ? { more } : {}) };
        }
        const made = await port.process(own, picture.ext, PICTURE_MAX_SIDE);
        return made.base64 === '' ? null : { id, base64: made.base64, mediaType: made.mediaType };
    } catch {
        return null;
    }
}

/** How many pictures go in one request, and the room for its answer, within what the provider allows. */
export function pictureBudget(outputLimit: number): { perRequest: number; maxTokens: number } {
    const perRequest = Math.max(1, Math.min(MAX_PICTURES_PER_REQUEST, Math.floor((outputLimit - 500) / MAX_PICTURE_CHARS)));
    return { perRequest, maxTokens: Math.max(1, Math.min(PICTURE_ANSWER_TOKENS, outputLimit)) };
}

export interface PictureText { text: string; shortened: boolean }

/** A screenshot is always asked alone: each is its own document, and requests never mix documents. */
export function pictureRequest(pictures: readonly PreparedPicture[], /** 'page': all of it by hand; 'written': something shown, with the person's writing on it */ by?: 'page' | 'written'): ContentPart[] {
    const images = pictures.flatMap((p): PictureImage[] => [p, ...(p.more ?? [])]);
    const only = pictures[0];
    const prompt = only?.screenshot ? (by === 'page' ? buildHandwritingPrompt : buildScreenshotPrompt)(only.id, images.length, MAX_SCREENSHOT_CHARS - CUT_MARK.length, by === 'written') : buildPicturePrompt(pictures.map((p) => p.id));
    return [
        { type: 'text', text: prompt },
        ...images.map((p): ContentPart => ({ type: 'image', data: p.base64, mediaType: p.mediaType })),
    ];
}

/** The JSON of an answer, with or without a code fence around it; null when there is none. */
export function answerJson(content: string): unknown {
    const start = content.indexOf('{');
    const end = content.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try { return JSON.parse(content.slice(start, end + 1)); } catch { return null; }
}

/** The complete `{"p":…,"text":…}` entries of an answer that was cut off. */
function completeEntries(content: string): unknown[] {
    const out: unknown[] = [];
    for (const m of content.matchAll(/\{\s*"p"\s*:\s*"[^"\\]{1,12}"\s*,\s*"text"\s*:\s*"(?:[^"\\]|\\.)*"(?:\s*,\s*"complete"\s*:\s*(?:true|false))?\s*\}/g)) {
        try { out.push(JSON.parse(m[0])); } catch { /* not a whole entry */ }
    }
    return out;
}

export interface PictureAnswer {
    texts: Map<string, PictureText>;
    /** Asked for and not answered. */
    missing: string[];
    cutOff: boolean;
}

export function parsePictureAnswer(content: string, asked: readonly string[], truncated: boolean, screenshot = false): Result<PictureAnswer> {
    const maxChars = screenshot ? MAX_SCREENSHOT_CHARS : MAX_PICTURE_CHARS;
    const json = answerJson(content) as { pictures?: unknown } | null;
    let list: unknown[] | null = json && Array.isArray(json.pictures) ? json.pictures : null;
    if (!list && truncated) list = completeEntries(content);
    if (!list) return err('meeting-docs-pictures-failed');
    const texts = new Map<string, PictureText>();
    for (const entry of list) {
        const { p, text, complete } = (entry ?? {}) as { p?: unknown; text?: unknown; complete?: unknown };
        if (typeof p !== 'string' || typeof text !== 'string' || !asked.includes(p) || texts.has(p)) continue;
        const clean = cleanText(text);
        if (clean === '') continue;
        // A screenshot is whole only when the model says so and its answer was not cut off.
        const shortened = clean.length > maxChars || (screenshot && (truncated || complete !== true));
        // A cut screenshot says so in its own text: a missing task must not look like there was none.
        const kept = shortened && screenshot ? clean.slice(0, maxChars - CUT_MARK.length) + CUT_MARK : clean.slice(0, maxChars);
        texts.set(p, { text: kept, shortened });
    }
    return ok({ texts, missing: asked.filter((id) => !texts.has(id)), cutOff: truncated });
}
