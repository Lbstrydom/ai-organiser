/**
 * Which of a file's items or pages are already in the note, which are new, and which page took the place of an older one.
 * Pure. The rules: an export is matched to the record one to one, in file order; a doubt makes a new block (a double can
 * be seen, a loss cannot); ids are derived, so two computers that import the same file give a block the same id.
 */
import { THUMB_H, THUMB_W } from './scribeDocument';
import type { BookItem, NotebookPage, Parsed, ParsedBook, ParsedNotebook } from './scribeParse';
import type { Block, ScribeRecord, Source } from './scribeRecord';

export type Hash = (text: string) => Promise<string>;

/** File name without `.pdf` and the ` (n)` that a second share adds. */
export const baseName = (fileName: string): string => fileName.replace(/\.pdf$/i, '').replace(/ \(\d{1,3}\)$/, '').trim();

const SAMPLES = 8;
const TOLERANCE = 2;

/** A stroke as its point count and a few points relative to its first: where the note sits on the page does not matter. */
export function strokeShape(stroke: readonly number[]): number[] {
    const points = stroke.length >> 1;
    const out = [points];
    for (let i = 1; i <= SAMPLES; i++) {
        const at = Math.round((i * (points - 1)) / SAMPLES) * 2;
        out.push(Math.round((stroke[at] ?? 0) - (stroke[0] ?? 0)), Math.round((stroke[at + 1] ?? 0) - (stroke[1] ?? 0)));
    }
    return out;
}

export const itemShape = (item: BookItem): number[][] => item.ink.flatMap((part) => part.strokes).map(strokeShape);

export function sameShape(a: readonly number[][] | undefined, b: readonly number[][] | undefined): boolean {
    if (!a || !b || a.length !== b.length || a.length === 0) return false;
    return a.every((s, i) => s.length === b[i].length && s[0] === b[i][0] && s.every((v, j) => Math.abs(v - b[i][j]) <= TOLERANCE));
}

const normal = (text: string): string => text.normalize('NFC').replace(/\s+/g, ' ').trim();
/** Kinds, places and dates that must agree before the content is compared. A bookmark has no other content. */
const slot = (b: { kind: string; place?: string; color?: string; date?: string }): string => `${b.kind}|${b.place ?? ''}|${b.color ?? ''}|${b.date ?? ''}`;

export interface Candidate {
    fp: string;
    kind: Block['kind'];
    place?: string;
    color?: string;
    date?: string;
    shape?: number[][];
    thumb?: string;
    /** Index in the file's items or pages. */
    index: number;
}

async function candidatesOf(parsed: ParsedBook | ParsedNotebook, hash: Hash): Promise<Candidate[]> {
    if (parsed.kind === 'notebook') {
        return Promise.all(parsed.pages.map(async (p: NotebookPage, index): Promise<Candidate> => ({
            fp: (await hash(`page|${p.key}`)).slice(0, 16), kind: 'page', index, ...(p.thumb ? { thumb: p.thumb } : {}),
        })));
    }
    return Promise.all(parsed.items.map(async (item, index): Promise<Candidate> => {
        const shape = itemShape(item);
        const content = item.kind === 'bookmark' ? '' : `${normal(item.text)}|${JSON.stringify(shape)}`;
        const meta = { kind: item.kind, place: item.isLocation ? `L${item.place}` : item.place, ...(item.color ? { color: item.color } : {}), date: item.date };
        return { ...meta, fp: (await hash(`${slot(meta)}|${content}`)).slice(0, 16), index, ...(shape.length ? { shape } : {}) };
    }));
}

/** How many cells of the old page's ink grid are inked, and how many of those the new page still has. */
export function retention(oldThumb: string, newThumb: string): { cells: number; kept: number } {
    const a = atob(oldThumb);
    const b = atob(newThumb);
    let cells = 0;
    let kept = 0;
    for (let i = 0; i < THUMB_W * THUMB_H; i++) {
        const bit = 128 >> (i & 7);
        if (!(a.charCodeAt(i >> 3) & bit)) continue;
        cells++;
        if (b.charCodeAt(i >> 3) & bit) kept++;
    }
    return { cells, kept };
}

const addedTo = (old: Block, next: Candidate): boolean => {
    if (!old.thumb || !next.thumb) return false;
    const { cells, kept } = retention(old.thumb, next.thumb);
    return cells >= 20 && kept >= cells * 0.95;
};

export interface Planned {
    candidate: Candidate;
    id: string;
    /** Set when this page is an older page with more on it: the block it takes the place of. */
    replaces?: Block;
}

export interface FilePlan {
    /** One id per item or page of the file, in file order. */
    ids: string[];
    added: Planned[];
    /** Blocks that were matched and are still unread: they can be read now. */
    unread: Planned[];
}

/**
 * Plan one file against what the record (and the note's markers, given as `known`) already holds.
 * `newer` = the file is at least as new as anything imported for this source; only then may a page replace another.
 */
export async function planFile(parsed: ParsedBook | ParsedNotebook, sourceId: string, known: readonly Block[], mtime: number, newer: boolean, hash: Hash): Promise<FilePlan> {
    const candidates = await candidatesOf(parsed, hash);
    const used = new Set<Block>();
    const ids: string[] = new Array<string>(candidates.length);
    const unread: Planned[] = [];
    // A replaced page stands only for copies older than the file that replaced it; an equal page in a newer file is new.
    const standing = known.filter((b) => !b.supersededBy || mtime < (b.supersededAt ?? 0));
    const take = (c: Candidate, b: Block): void => {
        used.add(b);
        ids[c.index] = b.id;
        if (b.unread && !b.supersededBy) unread.push({ candidate: c, id: b.id });
    };
    for (const c of candidates) {
        const b = standing.find((k) => !used.has(k) && k.fp === c.fp);
        if (b) take(c, b);
    }
    for (const c of candidates) {
        if (ids[c.index] || !c.shape) continue;
        const b = standing.find((k) => !used.has(k) && slot(k) === slot(c) && sameShape(k.shape, c.shape));
        if (b) take(c, b);
    }

    const fresh = candidates.filter((c) => !ids[c.index]);
    const gone = newer ? known.filter((b) => b.kind === 'page' && !b.supersededBy && !used.has(b)) : [];
    const taken = new Set(known.map((b) => b.id));
    const added: Planned[] = [];
    for (const c of fresh) {
        let occurrence = candidates.filter((o) => o.index < c.index && o.fp === c.fp).length;
        let id = '';
        do { id = (await hash(`${sourceId}|${c.fp}|${occurrence++}`)).slice(0, 12); } while (taken.has(id));
        taken.add(id);
        ids[c.index] = id;
        const olds = gone.filter((o) => addedTo(o, c));
        const only = olds.length === 1 && fresh.filter((f) => addedTo(olds[0], f)).length === 1;
        added.push({ candidate: c, id, ...(only ? { replaces: olds[0] } : {}) });
    }
    return { ids, added, unread };
}

export type Identity =
    | { kind: 'known' | 'new'; sourceId: string }
    /** A notebook of this name exists, but no page is shared: the same one or another? */
    | { kind: 'ask'; sourceId: string; otherId: string };

/**
 * Which book or notebook a file is. A book is its ASIN. A notebook is its name (without ` (n)`) together with shared
 * pages: a name alone is not enough, and a blank page says nothing.
 */
export async function identify(parsed: ParsedBook | ParsedNotebook, fileName: string, record: ScribeRecord, hash: Hash): Promise<Identity> {
    if (parsed.kind === 'book') {
        const sourceId = `book-${parsed.asin}`;
        return { kind: record.sources[sourceId] ? 'known' : 'new', sourceId };
    }
    const base = baseName(fileName).toLowerCase();
    const same = Object.entries(record.sources).filter(([, s]) => s.kind === 'notebook' && s.base.toLowerCase() === base);
    const written = parsed.pages.filter((p) => !p.blank);
    const fps = new Set(await Promise.all(written.map(async (p) => (await hash(`page|${p.key}`)).slice(0, 16))));
    const shared = (s: Source): number => s.blocks.filter((b) => fps.has(b.fp)).length;
    const best = same.map(([id, s]) => ({ id, n: shared(s) })).sort((a, b) => b.n - a.n)[0];
    if (best && best.n > 0) return { kind: 'known', sourceId: best.id };
    const sourceId = `notebook-${(await hash(`${base}|${[...fps].sort().join(',')}`)).slice(0, 16)}`;
    if (record.sources[sourceId]) return { kind: 'known', sourceId };
    return same.length > 0 ? { kind: 'ask', sourceId, otherId: same[0][0] } : { kind: 'new', sourceId };
}

export const isImportable = (parsed: Parsed): parsed is ParsedBook | ParsedNotebook => parsed.kind !== 'unknown';
