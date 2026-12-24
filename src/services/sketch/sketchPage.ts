/**
 * A page of the sketch pad as one file: a picture every program shows, with the strokes inside it, so it can be written on again on any
 * computer and no second file has to be kept beside it. The strokes are a part of our own in the PNG (`aiSK`: other programs pass over it,
 * and one that changes the picture drops it, as the format asks). A picture without it is a background to write on.
 * The name is the moment the page was begun: that is what tells to which meeting it belongs.
 */
import { streamThrough } from '../../utils/byteStream';
import { isRecord } from '../../utils/typeGuards';
import { crc32 } from '../../utils/zipStore';
import type { StoredStroke } from './strokeManager';

const CHUNK = 'aiSK';
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_CHUNK = 8 * 1024 * 1024;
const MAX_JSON = 40 * 1024 * 1024;
const MAX_POINTS = 1_000_000;
const NAME = /(?:^|\/)sketch-(\d{12,14})(?: ?\(?\d+\)?)?\.png$/i;

export const sketchName = (start: number): string => `sketch-${start}.png`;
/** The moment in the name of a page of the pad; null: not one of its files. */
export function sketchStart(path: string): number | null {
    const m = NAME.exec(path);
    return m ? Number(m[1]) : null;
}

/** Strokes in short form: colour, width, then x, y and pressure (in hundredths) of each point. */
export const packStrokes = (strokes: readonly StoredStroke[]): unknown => strokes.map((s) => [s.color, s.width, s.points.flatMap((p) => [Math.round(p.x), Math.round(p.y), Math.round(p.pressure * 100)])]);
/** Null: not strokes, or not whole. Nothing is half read, because saving would then lose the rest. */
export function unpackStrokes(value: unknown): StoredStroke[] | null {
    if (!Array.isArray(value)) return null;
    let points = 0;
    const out: StoredStroke[] = [];
    for (const s of value as unknown[]) {
        if (!Array.isArray(s)) return null;
        const [color, width, flat] = s as unknown[];
        if (typeof color !== 'string' || !/^#[0-9a-f]{3,8}$/i.test(color) || typeof width !== 'number' || !(width > 0 && width <= 64) || !Array.isArray(flat) || flat.length === 0 || flat.length % 3 !== 0) return null;
        const n = flat as unknown[];
        points += n.length / 3;
        if (points > MAX_POINTS || !n.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
        const nums = n as number[];
        out.push({ color, width, points: Array.from({ length: nums.length / 3 }, (_, i) => ({ x: nums[i * 3], y: nums[i * 3 + 1], pressure: nums[i * 3 + 2] / 100 })) });
    }
    return out;
}

const word = (n: number): Uint8Array => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const wordAt = (b: Uint8Array, i: number): number => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
function joined(parts: readonly Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}

/** The parts of a PNG: name, and where the whole part and its data stand. Null: not a PNG, or cut off. */
function chunks(png: Uint8Array): Array<{ type: string; from: number; data: number; to: number }> | null {
    if (png.length < 20 || SIGNATURE.some((v, i) => png[i] !== v)) return null;
    const out = [];
    for (let at = 8; at < png.length;) {
        if (at + 12 > png.length) return null;
        const size = wordAt(png, at);
        const to = at + 12 + size;
        if (to > png.length) return null;
        const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
        out.push({ type, from: at, data: at + 8, to });
        if (type === 'IEND') return out;
        at = to;
    }
    return null;
}

/** The picture with its strokes inside. A picture that is no whole PNG is given back as it is: it is shown, and written on as a background. */
export async function withStrokes(png: Uint8Array, start: number, strokes: readonly StoredStroke[]): Promise<Uint8Array> {
    const parts = chunks(png);
    // More than reading takes back: the page stays a picture, and is written on as one
    if (!parts || strokes.reduce((n, s) => n + s.points.length, 0) > MAX_POINTS) return png;
    const json = new TextEncoder().encode(JSON.stringify({ v: 1, start, strokes: packStrokes(strokes) }));
    const packed = await streamThrough(json, new CompressionStream('gzip'));
    if (json.length > MAX_JSON || packed.length > MAX_CHUNK) return png;
    const body = joined([new TextEncoder().encode(CHUNK), packed]);
    const end = parts[parts.length - 1].from;
    const kept = parts.filter((p) => p.type !== CHUNK && p.type !== 'IEND').map((p) => png.subarray(p.from, p.to));
    return joined([png.subarray(0, 8), ...kept, word(packed.length), body, word(crc32(body)), png.subarray(end)]);
}

/** The strokes in a picture; null: there are none, or they are damaged, and the picture itself is the page. */
export async function strokesIn(png: Uint8Array): Promise<StoredStroke[] | null> {
    const part = chunks(png)?.find((p) => p.type === CHUNK);
    if (!part || part.to - part.from - 12 > MAX_CHUNK) return null;
    const body = png.subarray(part.from + 4, part.to - 4);
    if (crc32(body) !== wordAt(png, part.to - 4)) return null;
    try {
        const json = await streamThrough(png.subarray(part.data, part.to - 4), new DecompressionStream('gzip'), MAX_JSON);
        const value: unknown = JSON.parse(new TextDecoder().decode(json));
        return isRecord(value) && value.v === 1 ? unpackStrokes(value.strokes) : null;
    } catch { return null; }
}
