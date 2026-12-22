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
const TOKEN = /(?<![\p{L}\p{N}])[+\u2212-](?=\s*[€$£]?\s*\d)|\d[\d.,]*\d|\d|[€$£%~,;]|[.!?:](?=\s|$)|\p{L}+/gu;
const tokensOf = (text: string): Tok[] => [...text.toLowerCase().matchAll(TOKEN)].map((m) => ({ t: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
const isNum = (t: string): boolean => /^\d/.test(t);
/** A clause break: a direction never reaches across it */
const isBreak = (t: string): boolean => t === ',' || t === ';' || t === '.' || t === '!' || t === '?' || t === ':';

/** A number as written, as digits and a power of ten, or null when it could be read two ways ("1.500") */
function parseNum(s: string): { digits: string; exp: number } | null {
    const make = (whole: string, frac: string): { digits: string; exp: number } => ({ digits: `${whole}${frac}`.replace(/^0+(?=\d)/, ''), exp: -frac.length });
    if (/^\d+$/.test(s)) return make(s, '');
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) { const [w, f = ''] = s.replace(/,/g, '').split('.'); return make(w, f); }
    const dot = /^(\d+)\.(\d+)$/.exec(s);
    if (dot && dot[2].length !== 3) return make(dot[1], dot[2]);
    const comma = /^(\d+),(\d{1,2})$/.exec(s);
    if (comma) return make(comma[1], comma[2]);
    return null;
}
const POWER: Readonly<Record<number, number>> = { 1: 0, 1e3: 3, 1e6: 6, 1e9: 9, 1e12: 12 };
/** The exact amount as one string: significant digits and a power of ten, so 1.5 billion and 1500 million are one and 12345678901 is not 12345678902 */
function amountKey(n: { digits: string; exp: number }, scale: number): string {
    const trimmed = n.digits.replace(/0+$/, '');
    if (trimmed === '') return '0';
    return `${trimmed}e${n.exp + (n.digits.length - trimmed.length) + POWER[scale]}`;
}
/** Words that may follow a bare number without giving it a unit: a bare number followed by anything else ("3 hours") is not read */
const NO_UNIT: ReadonlySet<string> = new Set(['of', 'in', 'on', 'by', 'for', 'to', 'at', 'from', 'as', 'and', 'or', 'but', 'the', 'a', 'an', 'is', 'was', 'will', 'were', 'be', 'are', 'with', 'than', 'then', 'so', 'that', 'which', 'it', 'its', 'this', 'next', 'last']);

const directionOf = (words: readonly string[]): Direction => {
    const up = words.some((w) => UP.has(w));
    const down = words.some((w) => DOWN.has(w));
    return up && down ? 'both' : up ? 'up' : down ? 'down' : '';
};
/** Two directions together: the same stays, none gives way, opposite is "both" (unsafe) */
const joinDirection = (a: Direction, b: Direction): Direction => (a === b || b === '' ? a : a === '' ? b : 'both');

interface Read { qty: Quantity; first: number; last: number }

/** Every amount of the tokens: number, scale, unit and currency read as one key, with the direction near it (3 words before, 2 after, within its clause) */
function readQuantities(toks: readonly Tok[], text: string): Read[] {
    const out: Read[] = [];
    toks.forEach((tk, i) => {
        if (!isNum(tk.t) || isNonAmount(toks, i, text)) return;
        const num = parseNum(tk.t);
        if (num === null) return;
        // 15% or 3 million EUR carry their unit; a bare number followed by a word may name a unit of its own
        const bareUnitless = (): boolean => { const w = toks[last + 1]; return w !== undefined && /^\p{L}+$/u.test(w.t) && !NO_UNIT.has(w.t) && !HEDGES.has(w.t) && !UP.has(w.t) && !DOWN.has(w.t) && SCALE_WORD[w.t] === undefined; };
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
        for (let k = first - 1, n = 0; k >= 0 && n < 3; k--, n++) { if (isBreak(toks[k].t) || isNum(toks[k].t)) break; near.push(toks[k].t); }
        for (let k = last + 1, n = 0; k < toks.length && n < 2; k++, n++) { if (isBreak(toks[k].t) || isNum(toks[k].t)) break; near.push(toks[k].t); }
        if (cur === '' && !pct && bareUnitless()) return;
        out.push({ qty: { key: `${amountKey(num, scale)}|${cur}|${pct ? 'pct' : ''}`, dir: directionOf(near), at: tk.start }, first, last });
    });
    return out;
}

const MONTH = /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/;
const FILLER: ReadonlySet<string> = new Set(['st', 'nd', 'rd', 'th', 'of', 'the']);

/** A number that is no amount: a year (1900 to 2099, no currency, scale or percent beside it), a day beside a month, a part of a date or a clock time */
function isNonAmount(toks: readonly Tok[], i: number, text: string): boolean {
    const tk = toks[i];
    const raw = text.toLowerCase();
    const before = raw[tk.start - 1];
    const after = raw[tk.end];
    if ((before === '/' || before === ':') && /\d/.test(raw[tk.start - 2] ?? '')) return true;
    if ((after === '/' || after === ':') && /\d/.test(raw[tk.end + 1] ?? '')) return true;
    if ((before === '-' && /\d/.test(raw[tk.start - 2] ?? '')) || (after === '-' && /\d/.test(raw[tk.end + 1] ?? ''))) return /^\d{1,4}$/.test(tk.t);
    const prev = toks[i - 1];
    const next = toks[i + 1];
    const unitBeside = (prev !== undefined && CURRENCY[prev.t] !== undefined) || (next !== undefined && (next.t === '%' || next.t === 'percent' || next.t === 'pct' || SCALE_WORD[next.t] !== undefined || CURRENCY[next.t] !== undefined));
    if (/^(?:19|20)\d\d$/.test(tk.t) && !unitBeside) return true;
    if (!/^\d{1,2}$/.test(tk.t)) return false;
    const near = (from: number, step: number): boolean => {
        for (let k = from, n = 0; k >= 0 && k < toks.length && n < 3; k += step, n++) {
            if (MONTH.test(toks[k].t)) return true;
            if (!FILLER.has(toks[k].t)) return false;
        }
        return false;
    };
    return near(i + 1, 1) || near(i - 1, -1);
}

/** How many amounts a text holds, those the reader cannot read ("12 points", "1.500") included; a year, a date or a clock time is no amount */
export function amountCountOf(text: string): number {
    const toks = tokensOf(text);
    return toks.filter((t, i) => isNum(t.t) && !isNonAmount(toks, i, text)).length;
}

/** The amounts of a line of text, in order */
export const quantitiesOf = (text: string): Quantity[] => readQuantities(tokensOf(text), text).map((r) => r.qty);

/** A figure's value read whole: one amount and its direction; null when anything beside hedges, direction words and that amount is left */
export function readValue(value: string): { key: string; dir: Direction } | null {
    const toks = tokensOf(value);
    const reads = readQuantities(toks, value);
    if (reads.length !== 1) return null;
    const used = new Set<number>();
    for (let k = reads[0].first; k <= reads[0].last; k++) used.add(k);
    const rest: string[] = [];
    for (let k = 0; k < toks.length; k++) {
        if (used.has(k)) continue;
        const t = toks[k].t;
        if (HEDGES.has(t) || isBreak(t)) continue;
        if (UP.has(t) || DOWN.has(t)) { rest.push(t); continue; }
        return null;
    }
    // The direction of the whole value, signs and words included
    return { key: reads[0].qty.key, dir: directionOf(rest) };
}

/** The direction a label carries ("Cost increase") */
export const labelDirection = (label: string): Direction => directionOf(tokensOf(label).map((t) => t.t));

/** Words that join a label's parts and name nothing of its subject ("Usage level at which to discuss capacity") */
const FUNCTION_WORDS: ReadonlySet<string> = new Set(['which', 'that', 'where', 'when', 'what', 'whom', 'whose', 'who', 'the', 'and', 'for', 'from', 'with', 'this', 'these', 'those', 'its', 'their', 'into', 'onto', 'upon']);

/**
 * The words of a figure's subject: its label up to a comparison's baseline, with hedges, directions, qualifiers, numbers and short words
 * left out, and the words that only join its parts (`FUNCTION_WORDS`). What is left is what the figure is about.
 */
export function subjectWordsOf(label: string): string[] {
    const out: string[] = [];
    for (const t of tokensOf(label).map((x) => x.t)) {
        if (BASELINE.has(t)) break;
        if (isNum(t) || !/^\p{L}{3,}$/u.test(t) || HEDGES.has(t) || UP.has(t) || DOWN.has(t) || QUALIFIERS.has(t) || FUNCTION_WORDS.has(t)) continue;
        out.push(t);
    }
    return out;
}

/**
 * Short forms said in meetings as often as the word itself: "prod" is "production", whatever ending either has. Lower case, as words are
 * compared. Only forms that mean one word in a meeting about work: "app" (also "apply") and "doc" (also "doctor") are not here.
 */
const SHORT_FORM: Readonly<Record<string, string>> = {
    prod: 'production', dev: 'development', env: 'environment', config: 'configuration', admin: 'administrator', repo: 'repository',
    info: 'information', spec: 'specification',
};
/** A word with its short form written out: "prods" is "productions", "configs" is "configurations" */
const written = (w: string): string => SHORT_FORM[w] ?? (w.endsWith('s') && SHORT_FORM[w.slice(0, -1)] !== undefined ? `${SHORT_FORM[w.slice(0, -1)]}s` : w);
const sameStem = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 4 && Math.abs(a.length - b.length) <= 3 && (a.startsWith(b) || b.startsWith(a)));
/** Whether two words are one, up to an ending of at most three letters ("book" and "booked", "price" and "prices"), a short form written out ("prod" and "production") */
export const sameWord = (a: string, b: string): boolean => sameStem(a, b) || sameStem(written(a), written(b));

/** The share of `subject` found in `words`, as "covered at least two thirds" (one word needs that word; two need both; three need two) */
export const subjectCovered = (subject: readonly string[], words: readonly string[]): boolean =>
    subject.length > 0 && subject.filter((w) => words.some((x) => sameWord(w, x))).length * 3 >= subject.length * 2;

/** The words of a text as a line of the note says them: letters only, no numbers */
export const lineWordsOf = (text: string): string[] => tokensOf(text).map((t) => t.t).filter((t) => /^\p{L}{3,}$/u.test(t));

/** Where the line holds the amounts in this order (a change reads from → to: the other way round is another change): the place of the first, or -1 */
export function holdsInOrder(line: string, keys: readonly string[]): number {
    const found = quantitiesOf(line);
    let from = 0;
    let first = -1;
    for (const k of keys) {
        const at = found.findIndex((q, i) => i >= from && q.key === k);
        if (at < 0) return -1;
        if (first < 0) first = found[at].at;
        from = at + 1;
    }
    return first;
}

/** The clause of a text around a place: between clause breaks and "and", "but", "while" */
export function clauseAt(text: string, at: number): string {
    const low = text.toLowerCase();
    const cuts = [...low.matchAll(/[,;:!?]|\.(?=\s|$)|\s(?:and|but|while|whereas)\s/g)].map((m) => ({ from: m.index ?? 0, to: (m.index ?? 0) + m[0].length }));
    const before = cuts.filter((c) => c.to <= at).pop();
    const after = cuts.find((c) => c.from >= at);
    return low.slice(before?.to ?? 0, after?.from ?? low.length);
}

export { joinDirection };

/** Whether a word is a hedge ("roughly", "about"): it says nothing of a matter */
export const isHedge = (w: string): boolean => HEDGES.has(w);
