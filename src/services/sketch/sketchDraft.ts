/**
 * Pages of the sketch pad that are not in their picture file yet, kept on this device after every stroke: closing the pad, going to another
 * app or a crash then loses nothing. Not in the vault, because a sync service would carry every stroke. A page is let go only when the
 * picture holds that very state of it.
 */
import { isRecord } from '../../utils/typeGuards';
import { mergePages, type PageContent } from './sketchMerge';
import { keysOf, packStrokes, unpackStrokes } from './sketchPage';

export interface SketchPage extends PageContent {
    /** The moment of the first stroke, or the one in the name of a page opened again: the page's identity */
    start: number;
    /** The note it was opened from; null: a saved page opened on its own */
    note: string | null;
    /** Its picture file, once there is one */
    picture: string | null;
    /** The picture it is written on, which stays as it is; null: an empty page */
    on: string | null;
    /** The note shows it already */
    embedded: boolean;
}
export interface DraftStorage { load(): unknown; save(value: unknown): void }

const packed = (p: SketchPage): Record<string, unknown> => ({ ...p, strokes: packStrokes(p.strokes) });
function pageOf(v: unknown): SketchPage | null {
    if (!isRecord(v) || typeof v.start !== 'number') return null;
    const strokes = unpackStrokes(v.strokes);
    if (!strokes) return null;
    const picture = typeof v.picture === 'string' ? v.picture : null;
    // An earlier version wrote into such a picture itself
    const flat = v.flat === true && picture !== null;
    return {
        start: v.start, strokes, gone: keysOf(v.gone), note: typeof v.note === 'string' ? v.note : null,
        picture: flat ? null : picture, on: flat ? picture : typeof v.on === 'string' ? v.on : null, embedded: !flat && v.embedded === true,
    };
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

const KEEP_MS = 14 * 24 * 60 * 60_000;
const KEEP_CHARS = 2 * 1024 * 1024;

/**
 * What this device last saved of each page, by its file. A sync service keeps one of two versions of a picture and drops the other without a
 * word; with this the device whose strokes were dropped can put them back (`SketchPages.check`). Only the last days, and never much.
 */
export class SavedPages {
    constructor(private readonly storage: DraftStorage, private readonly now: () => number = () => Date.now()) {}

    private all(): Array<[string, { at: number; strokes: unknown; gone: unknown }]> {
        const v = this.storage.load();
        return isRecord(v) ? Object.entries(v).flatMap(([path, p]) => (isRecord(p) && typeof p.at === 'number' ? [[path, { at: p.at, strokes: p.strokes, gone: p.gone }] as [string, { at: number; strokes: unknown; gone: unknown }]] : [])) : [];
    }

    paths(): string[] { return this.all().map(([path]) => path); }

    of(path: string): PageContent | null {
        const p = this.all().find(([at]) => at === path)?.[1];
        const strokes = p ? unpackStrokes(p.strokes) : null;
        return p && strokes ? { strokes, gone: keysOf(p.gone) } : null;
    }

    remember(path: string, page: PageContent): void {
        const had = this.of(path);
        const now = had ? mergePages(page, had) : page;
        const rows = [[path, { at: this.now(), strokes: packStrokes(now.strokes), gone: now.gone }] as const, ...this.all().filter(([p, v]) => p !== path && this.now() - v.at < KEEP_MS).sort((a, b) => b[1].at - a[1].at)];
        let room = KEEP_CHARS;
        const kept = rows.filter(([, v]) => { const size = JSON.stringify(v).length; if (size > room) return false; room -= size; return true; });
        try { this.storage.save(Object.fromEntries(kept)); } catch { /* no room on the device: the page itself is in the vault */ }
    }

    forget(path: string): void {
        const rest = this.all().filter(([p]) => p !== path);
        try { this.storage.save(rest.length === 0 ? null : Object.fromEntries(rest)); } catch { /* looked at once more at the next start */ }
    }
}
