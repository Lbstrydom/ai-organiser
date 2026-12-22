/**
 * "Similar notes are here": the folders where the notes most like this one sit, found in the semantic index from the note's OWN stored
 * embeddings. No embedding call and nothing sent anywhere: a note that is not indexed yet gets nothing. A folder is offered only when the
 * nearest notes agree on it, so a guess is never shown. The vote is pure; `similarNotesFor` is the thin read of the store.
 */
import type { IVectorStore, SearchResult, VectorDocument } from '../vector/types';
import { logger } from '../../utils/logger';
import { folderOf } from '../../utils/smallHelpers';

/** How many distinct nearest notes take part in the vote */
export const NEIGHBOURS = 10;
/** A folder holding this many of them is offered */
export const AGREE = 3;
/** Or this many, when no other folder holds more than one */
export const AGREE_ALONE = 2;
/** At most this many of the note's own chunks make the query vector */
export const MAX_OWN_CHUNKS = 20;
/** Chunks fetched in the first search, and once more in the wider second search when too few distinct notes came back */
export const FIRST_FETCH = 60;
export const SECOND_FETCH = 240;

export interface Neighbour { path: string; score: number }
export interface FolderVote { folder: string; count: number }

export { folderOf } from '../../utils/smallHelpers';

/** Folders the nearest notes agree on, best first, at most three. Neighbours outside `allowed` do not count. */
export function voteFolders(neighbours: readonly Neighbour[], allowed: ReadonlySet<string>): FolderVote[] {
    const counts = new Map<string, { count: number; best: number }>();
    for (const n of neighbours.slice(0, NEIGHBOURS)) {
        const folder = folderOf(n.path);
        if (!allowed.has(folder)) continue;
        const c = counts.get(folder) ?? { count: 0, best: 0 };
        c.count++;
        c.best = Math.max(c.best, n.score);
        counts.set(folder, c);
    }
    const all = [...counts.entries()];
    const out = all.filter(([folder, c]) => c.count >= AGREE || (c.count >= AGREE_ALONE && all.every(([f, o]) => f === folder || o.count <= 1)));
    return out
        .sort((a, b) => b[1].count - a[1].count || b[1].best - a[1].best || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([folder, c]) => ({ folder, count: c.count }));
}

/** The mean of the note's own chunk vectors (body chunks only, one length), or null when there is none to use. */
export function queryVector(own: readonly VectorDocument[]): number[] | null {
    const chunks = own
        .filter((d) => !d.metadata?.sourceAttachment && Array.isArray(d.embedding) && d.embedding.length > 0)
        .sort((a, b) => a.chunkIndex - b.chunkIndex)
        .slice(0, MAX_OWN_CHUNKS);
    if (chunks.length === 0) return null;
    const dims = chunks[0].embedding!.length;
    if (chunks.some((d) => d.embedding!.length !== dims)) return null;
    const sum = new Array<number>(dims).fill(0);
    for (const d of chunks) for (let i = 0; i < dims; i++) sum[i] += d.embedding![i];
    if (sum.some((v) => !Number.isFinite(v))) return null;
    return sum.map((v) => v / chunks.length);
}

/** Each note once, at its best chunk's score, best first */
function distinctNotes(results: readonly SearchResult[]): Neighbour[] {
    const best = new Map<string, number>();
    for (const r of results) {
        const path = r['document'].filePath;
        best.set(path, Math.max(best.get(path) ?? -Infinity, r.score));
    }
    return [...best.entries()].map(([path, score]) => ({ path, score })).sort((a, b) => b.score - a.score);
}

/**
 * The nearest other notes inside `allowed` folders, from the stored embeddings of `path`. Two searches at most (the store over-fetches a
 * filtered search to a bounded number of chunks). Never rejects: any trouble gives no neighbours.
 */
export async function similarNotesFor(store: IVectorStore | null | undefined, path: string, allowed: ReadonlySet<string>): Promise<Neighbour[]> {
    if (!store) return [];
    try {
        const vector = queryVector(await store.getDocumentsByFile(path));
        if (!vector) return [];
        const keep = (d: VectorDocument): boolean => d.filePath !== path && allowed.has(folderOf(d.filePath));
        let results = await store.search(vector, FIRST_FETCH, keep);
        let notes = distinctNotes(results);
        // A filtered search returns fewer chunks than asked when most nearby chunks are outside the allowed folders, so a short page does not
        // mean the index ran out: search once more, wider, whenever too few notes came back.
        if (notes.length < NEIGHBOURS) {
            results = await store.search(vector, SECOND_FETCH, keep);
            notes = distinctNotes(results);
        }
        return notes.slice(0, NEIGHBOURS);
    } catch (e) {
        logger.warn('Filing', 'Could not read similar notes from the index', e);
        return [];
    }
}
