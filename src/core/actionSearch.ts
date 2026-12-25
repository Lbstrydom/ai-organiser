/**
 * How a typed text finds an action: whole words before beginnings of words, the name before its other words. Pure; the window decides in which
 * part of the list a found action stands. Descriptions, stages and parts inside words count only when nothing is found without them
 * (see `find`), because one common word would otherwise bring up half the list.
 */

/** Words with an s that is no plural and that would become another word without it. */
const NO_PLURAL = new Set(['news']);

/** One spelling for -ise and -ize, also while the word is half typed (so every "is", wherever it stands), and without the s of a plural. */
function foldWord(word: string): string {
    const w = word.replace(/is/g, 'iz');
    return w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !NO_PLURAL.has(w) ? w.slice(0, -1) : w;
}

export function foldWords(text: string): string[] {
    return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’]s\b|['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(foldWord);
}

const SMALL = new Set(foldWords('a an the my me i it its is are was were be to of for from in on at by with and or this that these what how do can'));

/** The words of a query that have to be found: small ones count only when there is nothing else. */
export function queryWords(query: string): string[] {
    const all = foldWords(query);
    const real = all.filter((w) => !SMALL.has(w));
    return real.length > 0 ? real : all;
}

export interface Searchable {
    readonly name: string;
    /** Everyday words, old names, the names other menus use */
    readonly words?: readonly string[];
    /** Asked only when names and words find nothing: description, stage, old places */
    readonly more?: readonly string[];
}

interface Folded { readonly name: readonly string[]; readonly names: readonly string[]; readonly words: readonly string[]; readonly more: readonly string[]; readonly texts: readonly string[] }

const run = (words: readonly string[]): string => ` ${words.join(' ')} `;

function fold(item: Searchable): Folded {
    const name = foldWords(item.name);
    const phrases = (item.words ?? []).map(foldWords);
    return { name, names: [name, ...phrases].map(run), words: phrases.flat(), more: (item.more ?? []).flatMap(foldWords), texts: [item.name, ...(item.words ?? [])] };
}

const begins = (words: readonly string[], typed: string): boolean => words.some((w) => w.startsWith(typed));

/** Points for one typed word, 0 when it is not there. */
type Points = (f: Folded, typed: string) => number;
const byName: Points = (f, w) => (f.name.includes(w) ? 12 : f.words.includes(w) ? 9 : begins(f.name, w) ? 6 : begins(f.words, w) ? 5 : 0);
const byMore: Points = (f, w) => byName(f, w) || (f.more.includes(w) ? 3 : begins(f.more, w) ? 2 : 0);
const byPart: Points = (f, w) => byMore(f, w) || ([...f.name, ...f.words, ...f.more].some((x) => x.includes(w)) ? 1 : 0);

export interface Found<T> { readonly item: T; readonly score: number; /** Every typed word stands in the name itself */ readonly named: boolean }

export type LooseMatch = (text: string) => { score: number } | null;

export class ActionSearch<T> {
    private readonly folded: ReadonlyArray<{ item: T; f: Folded; extra: number }>;

    /** `extra`: what is added for this item when it is found (the row for the thing the window was opened for) */
    constructor(items: readonly T[], of: (item: T) => Searchable, extra: (item: T) => number = () => 0) {
        this.folded = items.map((item) => ({ item, f: fold(of(item)), extra: extra(item) }));
    }

    /** Best first, equal ones in the order they were given. `loose` is asked last, for typing errors. */
    find(query: string, loose: LooseMatch | null = null): Found<T>[] {
        const typed = queryWords(query);
        if (typed.length === 0) return [];
        const phrase = run(foldWords(query));
        for (const points of [byName, byMore, byPart]) {
            const found = this.folded.flatMap(({ item, f, extra }) => {
                const each = typed.map((w) => points(f, w));
                if (each.includes(0)) return [];
                const score = each.reduce((a, b) => a + b, 0) / typed.length + (f.names[0] === phrase ? 6 : f.names.includes(phrase) ? 4 : f.names.some((n) => n.includes(phrase)) ? 3 : 0) + extra;
                return [{ item, score, named: typed.every((w) => begins(f.name, w)) }];
            });
            if (found.length > 0) return found.sort((a, b) => b.score - a.score);
        }
        if (!loose) return [];
        return this.folded.flatMap(({ item, f }) => {
            // Each name by itself: letters picked together from ten names say nothing
            const score = Math.max(...f.texts.map((text) => loose(text)?.score ?? -Infinity));
            return score > -Infinity ? [{ item, score, named: false }] : [];
        }).sort((a, b) => b.score - a.score);
    }
}
