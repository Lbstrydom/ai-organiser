/**
 * Pages of the sketch pad that are not in their picture file yet, kept on this device after every stroke: closing the pad, going to another
 * app or a crash then loses nothing. Not in the vault, because a sync service would carry every stroke. A page is let go only when the
 * picture holds that very state of it.
 */
import { isRecord } from '../../utils/typeGuards';
import { packStrokes, unpackStrokes } from './sketchPage';
import type { StoredStroke } from './strokeManager';

export interface SketchPage {
    /** The moment of the first stroke, or the one in the name of a page opened again: the page's identity */
    start: number;
    strokes: readonly StoredStroke[];
    /** The note it was opened from; null: a saved page opened on its own */
    note: string | null;
    /** Its picture file, once there is one */
    picture: string | null;
    /** The picture had no strokes in it: it lies under what is written now */
    flat: boolean;
    /** The note shows it already */
    embedded: boolean;
}
export interface DraftStorage { load(): unknown; save(value: unknown): void }

const packed = (p: SketchPage): Record<string, unknown> => ({ ...p, strokes: packStrokes(p.strokes) });
function pageOf(v: unknown): SketchPage | null {
    if (!isRecord(v) || typeof v.start !== 'number') return null;
    const strokes = unpackStrokes(v.strokes);
    if (!strokes) return null;
    return { start: v.start, strokes, note: typeof v.note === 'string' ? v.note : null, picture: typeof v.picture === 'string' ? v.picture : null, flat: v.flat === true, embedded: v.embedded === true };
}

export class SketchDrafts {
    /** What this run kept last for each page: a save lets go only what it has seen. */
    private readonly latest = new Map<number, SketchPage>();
    constructor(private readonly storage: DraftStorage) {}

    private all(): Record<string, unknown> {
        const v = this.storage.load();
        return isRecord(v) ? { ...v } : {};
    }

    /** False: the device has no room for it, so the picture must be written now. */
    keep(page: SketchPage): boolean {
        this.latest.set(page.start, page);
        try { this.storage.save({ ...this.all(), [page.start]: packed(page) }); return true; } catch { return false; }
    }

    /** After the picture was written with this state of the page. A stroke drawn meanwhile keeps the draft. */
    letGo(page: SketchPage): void {
        const now = this.latest.get(page.start);
        if (now && now !== page) return;
        this.latest.delete(page.start);
        const all = this.all();
        delete all[page.start];
        try { this.storage.save(Object.keys(all).length === 0 ? null : all); } catch { /* it is written once more at the next start */ }
    }

    /** Pages an earlier run left behind. */
    left(): SketchPage[] {
        return Object.values(this.all()).flatMap((v) => { const p = pageOf(v); return p && !this.latest.has(p.start) ? [p] : []; }).sort((a, b) => a.start - b.start);
    }
}
