/**
 * Two versions of one page of the sketch pad into one (pure): written on the tablet and on the computer, or saved by one while the other had it
 * open. Every stroke has a key of its own, and a page keeps the keys of the strokes that were erased from it, so no clock and no server has
 * to decide: every stroke of both stays, but for those that either erased. The same strokes come out in any order and
 * however often it is done; only which of two crossing strokes lies on top can differ when three devices wrote at once.
 */
import { checksum } from '../meetingPipeline/meetingDocs/ownedBlock';
import { packStrokes } from './sketchPage';
import type { StoredStroke } from './strokeManager';

/** `gone`: the keys of the strokes erased since the page was begun */
export interface PageContent { strokes: readonly StoredStroke[]; gone: readonly string[] }

const older = new WeakMap<StoredStroke, string>();
/** Its key; a stroke of an earlier version, which has none, is known by what was drawn. */
export function strokeKey(stroke: StoredStroke): string {
    const had = stroke.key ?? older.get(stroke);
    if (had !== undefined) return had;
    const key = checksum(JSON.stringify(packStrokes([stroke])));
    older.set(stroke, key);
    return key;
}

/** The strokes of `b` that `a` neither has nor erased. */
export function strokesMissing(a: PageContent, b: PageContent): StoredStroke[] {
    const known = new Set([...a.strokes.map(strokeKey), ...a.gone, ...b.gone]);
    return b.strokes.filter((s) => !known.has(strokeKey(s)));
}

export function mergePages(a: PageContent, b: PageContent): PageContent {
    const gone = new Set([...a.gone, ...b.gone]);
    // Which version lies below is told by the strokes themselves, so where two cross, every device draws the same one on top
    const order = (p: PageContent): string => p.strokes.map(strokeKey).join();
    const [below, above] = order(a) <= order(b) ? [a, b] : [b, a];
    return { strokes: [...below.strokes.filter((s) => !gone.has(strokeKey(s))), ...strokesMissing(below, above)], gone: [...gone].sort() };
}

/** The same strokes and the same erasures; their order says nothing. */
export function samePage(a: PageContent, b: PageContent): boolean {
    const all = (p: PageContent): string => JSON.stringify([p.strokes.map(strokeKey).sort(), [...new Set(p.gone)].sort()]);
    return all(a) === all(b);
}
