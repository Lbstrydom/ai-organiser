/**
 * Figures of the brief compared as numbers. Pure; no Obsidian import.
 *
 * A value is read as number, scale, unit and currency, so "EUR 200 million", "€200m" and "some 200 million euro roughly" are one value, and
 * "3%" and "3 percent" are one value. Hedges ("about", "like") are left out on both sides. The direction a value carries ("15% more",
 * "increase", "lower", a sign) is kept apart and must be the same on both sides: an increase and a decrease are never one figure. A value
 * this reader is not sure of (an unknown word beside the number, "1.500", two numbers) is not read at all, and the caller then keeps the
 * figure.
 */

export type Direction = '' | 'up' | 'down' | 'both';

/** One amount found in a text: its canonical key and the direction its neighbourhood carries */
export interface Quantity { key: string; dir: Direction; at: number }

const HEDGES: ReadonlySet<string> = new Set(['about', 'around', 'roughly', 'approximately', 'approx', 'approx.', 'nearly', 'almost', 'some', 'over', 'under', 'circa', 'ca', 'ca.', 'c', 'c.', 'like', 'just', 'abouts', '~']);
const UP: ReadonlySet<string> = new Set(['increase', 'increased', 'increases', 'increasing', 'up', 'higher', 'more', 'rise', 'rises', 'rose', 'risen', 'rising', 'raise', 'raised', 'raises',
    'grow', 'grew', 'grown', 'grows', 'growth', 'gain', 'gained', 'gains', 'plus', 'bigger', 'larger', 'greater', 'improved', 'improvement', '+']);
const DOWN: ReadonlySet<string> = new Set(['decrease', 'decreased', 'decreases', 'decreasing', 'down', 'lower', 'less', 'fall', 'falls', 'fell', 'fallen', 'falling', 'drop', 'dropped', 'drops',
    'decline', 'declined', 'declines', 'reduction', 'reduce', 'reduced', 'reduces', 'cut', 'cuts', 'smaller', 'fewer', 'minus', 'shrink', 'shrank', 'shrunk', '-', '\u2212']);
/** Words of a label that say how or when a figure holds, not what it is about: left out of its subject */
const QUALIFIERS: ReadonlySet<string> = new Set(['new', 'newest', 'latest', 'current', 'currently', 'recent', 'now', 'today', 'expected', 'estimated', 'projected', 'forecast', 'forecasted',
    'approximate', 'approximately', 'total', 'overall']);
/** A word that starts the baseline of a comparison ("price versus the April price"): what follows is not the subject */
const BASELINE: ReadonlySet<string> = new Set(['versus', 'vs', 'vs.', 'than', 'compared', 'against']);

const CURRENCY: Readonly<Record<string, string>> = {
    '€': 'eur', eur: 'eur', euro: 'eur', euros: 'eur', '£': 'gbp', gbp: 'gbp', usd: 'usd', zar: 'zar', chf: 'chf', jpy: 'jpy', cad: 'cad', aud: 'aud', sek: 'sek', nok: 'nok', dkk: 'dkk',
    // "$" and "dollar" name no one currency: they match each other and nothing else
    $: 'dollar', dollar: 'dollar', dollars: 'dollar',
};
const SCALE_WORD: Readonly<Record<string, number>> = { thousand: 1e3, k: 1e3, million: 1e6, mio: 1e6, mn: 1e6, m: 1e6, billion: 1e9, bn: 1e9, b: 1e9, trillion: 1e12, tn: 1e12 };
/** A one-letter scale ("200m", "3k") counts only when it touches the number: "200 m" may be metres */
const ATTACHED_ONLY: ReadonlySet<string> = new Set(['k', 'm', 'b']);

interface Tok { t: string; start: number; end: number }
const TOKEN = /(?<![\p{L}\p{N}])[+\u2212-](?=\d)|\d[\d.,]*\d|\d|[€$£%~,;]|\p{L}+\.?/gu;
const tokensOf = (text: string): Tok[] => [...text.toLowerCase().matchAll(TOKEN)].map((m) => ({ t: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
const isNum = (t: string): boolean => /^\d/.test(t);

/** A number as written, or null when it could be read two ways ("1.500") */
function parseNum(s: string): number | null {
    if (/^\d+$/.test(s)) return Number(s);
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return Number(s.replace(/,/g, ''));
    const dot = /^(\d+)\.(\d+)$/.exec(s);
    if (dot && dot[2].length !== 3) return Number(s);
    const comma = /^(\d+),(\d{1,2})$/.exec(s);
    if (comma) return Number(`${comma[1]}.${comma[2]}`);
    return null;
}

const directionOf = (words: readonly string[]): Direction => {
    const up = words.some((w) => UP.has(w));
    const down = words.some((w) => DOWN.has(w));
    return up && down ? 'both' : up ? 'up' : down ? 'down' : '';
};
/** Two directions together: the same stays, none gives way, opposite is "both" (unsafe) */
const joinDirection = (a: Direction, b: Direction): Direction => (a === b || b === '' ? a : a === '' ? b : 'both');

interface Read { qty: Quantity; first: number; last: number }

/** Every amount of the tokens: number, scale, unit and currency read as one key, with the direction near it (3 words before, 2 after, within its clause) */
function readQuantities(toks: readonly Tok[]): Read[] {
    const out: Read[] = [];
    toks.forEach((tk, i) => {
        if (!isNum(tk.t)) return;
        const num = parseNum(tk.t);
        if (num === null) return;
        let first = i;
        let last = i;
        let cur = '';
        let pct = false;
        let scale = 1;
        const prev = toks[i - 1];
        if (prev !== undefined && CURRENCY[prev.t] !== undefined && prev.end >= tk.start - 1) { cur = CURRENCY[prev.t]; first = i - 1; }
        let j = i + 1;
        const s = toks[j];
        if (s !== undefined && SCALE_WORD[s.t] !== undefined && (!ATTACHED_ONLY.has(s.t) || s.start === tk.end)) { scale = SCALE_WORD[s.t]; last = j; j++; }
        const u = toks[j];
        if (u !== undefined && (u.t === '%' || u.t === 'percent' || u.t === 'pct')) { pct = true; last = j; }
        else if (u !== undefined && u.t === 'per' && toks[j + 1]?.t === 'cent') { pct = true; last = j + 1; }
        else if (u !== undefined && CURRENCY[u.t] !== undefined && cur === '') { cur = CURRENCY[u.t]; last = j; }
        const near: string[] = [];
        for (let k = first - 1, n = 0; k >= 0 && n < 3; k--, n++) { if (toks[k].t === ',' || toks[k].t === ';' || isNum(toks[k].t)) break; near.push(toks[k].t); }
        for (let k = last + 1, n = 0; k < toks.length && n < 2; k++, n++) { if (toks[k].t === ',' || toks[k].t === ';' || isNum(toks[k].t)) break; near.push(toks[k].t); }
        const value = Number((num * scale).toPrecision(10));
        out.push({ qty: { key: `${value}|${cur}|${pct ? 'pct' : ''}`, dir: directionOf(near), at: tk.start }, first, last });
    });
    return out;
}

/** The amounts of a line of text, in order */
export const quantitiesOf = (text: string): Quantity[] => readQuantities(tokensOf(text)).map((r) => r.qty);

/** A figure's value read whole: one amount and its direction; null when anything beside hedges, direction words and that amount is left */
export function readValue(value: string): { key: string; dir: Direction } | null {
    const toks = tokensOf(value);
    const reads = readQuantities(toks);
    if (reads.length !== 1) return null;
    const used = new Set<number>();
    for (let k = reads[0].first; k <= reads[0].last; k++) used.add(k);
    const rest: string[] = [];
    for (let k = 0; k < toks.length; k++) {
        if (used.has(k)) continue;
        const t = toks[k].t;
        if (HEDGES.has(t)) continue;
        if (UP.has(t) || DOWN.has(t)) { rest.push(t); continue; }
        return null;
    }
    // The direction of the whole value, signs and words included
    return { key: reads[0].qty.key, dir: directionOf(rest) };
}

/** The direction a label carries ("Cost increase") */
export const labelDirection = (label: string): Direction => directionOf(tokensOf(label).map((t) => t.t));

/**
 * The words of a figure's subject: its label up to a comparison's baseline, with hedges, directions, qualifiers, numbers and short words
 * left out. What is left is what the figure is about.
 */
export function subjectWordsOf(label: string): string[] {
    const out: string[] = [];
    for (const t of tokensOf(label).map((x) => x.t)) {
        if (BASELINE.has(t)) break;
        if (isNum(t) || !/^\p{L}{3,}\.?$/u.test(t) || HEDGES.has(t) || UP.has(t) || DOWN.has(t) || QUALIFIERS.has(t)) continue;
        out.push(t.replace(/\.$/, ''));
    }
    return out;
}

/** Whether two words are one, up to an ending of at most three letters ("book" and "booked", "price" and "prices") */
export const sameWord = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 4 && Math.abs(a.length - b.length) <= 3 && (a.startsWith(b) || b.startsWith(a)));

/** The share of `subject` found in `words`, as "covered at least two thirds" (one word needs that word; two need both; three need two) */
export const subjectCovered = (subject: readonly string[], words: readonly string[]): boolean =>
    subject.length > 0 && subject.filter((w) => words.some((x) => sameWord(w, x))).length * 3 >= subject.length * 2;

/** The words of a text as a line of the note says them: letters only, no numbers */
export const lineWordsOf = (text: string): string[] => tokensOf(text).map((t) => t.t).filter((t) => /^\p{L}{3,}\.?$/u.test(t)).map((t) => t.replace(/\.$/, ''));

/** Whether the line holds `first` and, after it, `second` (a change reads from → to: the other way round is another change) */
export function holdsInOrder(line: string, keys: readonly string[]): boolean {
    const found = quantitiesOf(line);
    let from = 0;
    for (const k of keys) {
        const at = found.findIndex((q, i) => i >= from && q.key === k);
        if (at < 0) return false;
        from = at + 1;
    }
    return true;
}

export { joinDirection };

/** Whether a word is a hedge ("roughly", "about"): it says nothing of a matter */
export const isHedge = (w: string): boolean => HEDGES.has(w);
