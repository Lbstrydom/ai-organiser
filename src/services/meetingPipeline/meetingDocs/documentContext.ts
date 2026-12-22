/**
 * Documents read with a meeting as context, never as content (pure). Three bounded uses, all in code: a list of names, terms and figures
 * that helps the reading spell what was said; a pointer from a line of the minutes to the slide or page the talk was about; and a check
 * of the line's figures against that slide. The minutes still come only from the talk.
 */
import type { TranscriptLine } from '../transcriptFile';
import { placeWord } from './documentBlock';
import { checksum } from './ownedBlock';
import type { Place, ReadDocument } from './documentTypes';

/** About 1,500 tokens: enough names and figures for a deck, small next to a transcript. */
export const MAX_WORDS_CHARS = 6_000;
const MAX_WORDS = 300;

export interface ContextDocument {
    /** The vault path, as the note names it */
    path: string;
    doc: ReadDocument;
    /** A picture's own file, written by the app: context for spelling only */
    own?: true;
}

const STOP = new Set(('about above after again against also among because been before being below between both could does doing during each ' +
    'from further have having here into itself just more most much must need only other over same should some such than that their them then ' +
    'there these they this those through under until very were what when where which while will with would your yours year years week weeks ' +
    'today tomorrow yesterday want like make made know think thing things going said says okay yeah right well good maybe really').split(' '));

/** The text of a place a person reads: its title and its parts, without pictures that were not read. */
const placeText = (p: Place): string => [p.title, ...p.parts.map((x) => x.text)].filter((t) => t !== '').join('\n');
const shown = (doc: ReadDocument): Place[] => doc.places.filter((p) => p.hidden !== true);

/**
 * Which documents a generation read: each one's path, its kind and a checksum of all its text. The same words in another document, or the
 * same path with other content, give another key, so a reading made with one is never reused for the other.
 */
export function documentKeys(docs: readonly ContextDocument[]): string[] {
    return docs.map((d) => `${d.path}|${d.doc.kind}|${checksum(d.doc.places.map((p) => `${p.hidden === true ? 'h' : 's'}${placeText(p)}`).join('\n\u0000'))}`);
}

// ---- the words list ---------------------------------------------------------------------------------------------------------------

const FIGURE = /(?:[$€£]\s?\d[\d,.]*(?:\s?(?:k|m|bn|million|billion))?|\d[\d,.]*\s?(?:%|percent|per cent|k€|m€|eur|usd|gbp|euros?|dollars?)|\d{1,2}\s(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:\s\d{4})?)/gi;
const NAME = /\b(?:[A-Z][\w&'’.-]*[\w&]|[A-Z]{2,})(?:[ \t]+(?:[A-Z][\w&'’.-]*[\w&]|[A-Z]{2,}|of|and|for|de|van|von)){0,3}\b/g;

/**
 * Names, product terms and figures of the documents, in the order they first appear, without repeats. A capitalised word the documents
 * also use in lower case is an ordinary word and is left out. Bounded by {@link MAX_WORDS_CHARS}.
 */
export function wordsOf(docs: readonly ContextDocument[]): string[] {
    const texts = docs.flatMap((d) => shown(d.doc).map(placeText));
    const all = texts.join('\n');
    const lower = new Set(all.match(/\b[a-z][a-z'-]+\b/g) ?? []);
    // A word in capitals inside a sentence is a name; at the start of a line or a sentence it may be any word.
    const inside = new Set([...all.matchAll(/[\p{Ll}\p{N},][ \t]+([A-Z][\w&'’.-]*[\w&])/gu)].map((m) => m[1]));
    const seen = new Set<string>();
    const out: string[] = [];
    let chars = 0;
    const take = (w: string): boolean => {
        const word = w.replace(/\s+/g, ' ').trim();
        const key = word.toLowerCase();
        if (word.length < 2 || word.length > 60 || seen.has(key)) return true;
        chars += word.length + 3;
        if (chars > MAX_WORDS_CHARS || out.length >= MAX_WORDS) return false;
        seen.add(key);
        out.push(word);
        return true;
    };
    for (const text of texts) {
        const found: Array<{ at: number; w: string }> = [];
        for (const m of text.matchAll(NAME)) {
            // A name does not end in a joining word: "Bank of" is "Bank".
            const w = m[0].replace(/(?:[ \t]+(?:of|and|for|de|van|von))+$/, '');
            const single = !/\s/.test(w);
            // One ordinary word in capitals (the start of a sentence, a title) is not a name.
            if (single && !/[A-Z]{2,}|\d|&|[a-z][A-Z]/.test(w) && (lower.has(w.toLowerCase()) || STOP.has(w.toLowerCase()) || w.length < 3 || !inside.has(w))) continue;
            found.push({ at: m.index, w });
        }
        for (const m of text.matchAll(FIGURE)) found.push({ at: m.index, w: m[0] });
        found.sort((a, b) => a.at - b.at);
        for (const f of found) if (!take(f.w)) return out;
    }
    return out;
}

// ---- pointers -----------------------------------------------------------------------------------------------------------------------

const tokens = (text: string): string[] => (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}%&'’.-]*[\p{L}\p{N}%]|\p{N}/gu) ?? [])
    .map((t) => t.replace(/[’']s$/, ''))
    .filter((t) => (/\p{N}/u.test(t) || t.length >= 4) && !STOP.has(t));

export interface Pointer {
    /** Index into the documents */
    doc: number;
    place: Place;
    /** As a reader sees it: "slide 7", or "Budget, page 4" when there is more than one document */
    label: string;
}

/** Seconds of talk around a line's time that are read with it: what led up to it, and a little after. */
const BEFORE = 90;
const AFTER = 30;
const MIN_SCORE = 3;
const MIN_SHARED = 2;
const MARGIN = 1.5;

export interface PointerIndex {
    pointer(text: string, at: number | null): Pointer | null;
}

/** Built once per meeting: each place's words, weighted by how few places share them. */
export function pointerIndex(docs: readonly ContextDocument[], lines: readonly TranscriptLine[]): PointerIndex {
    const places = docs.flatMap((d, doc) => shown(d.doc).map((place) => ({ doc, place, words: new Set(tokens(placeText(place))) })));
    const df = new Map<string, number>();
    for (const p of places) for (const w of p.words) df.set(w, (df.get(w) ?? 0) + 1);
    const weight = (w: string): number => Math.log((places.length + 1) / (df.get(w) ?? places.length + 1)) + 0.5;
    const many = docs.length > 1;
    // The talk in time order, once: each line's window is then found by halving, not by reading the whole talk again.
    const talkLines = [...lines].sort((a, b) => a.at - b.at);
    const firstAt = (t: number): number => { let lo = 0; let hi = talkLines.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (talkLines[mid].at < t) lo = mid + 1; else hi = mid; } return lo; };
    const around = (at: number): string[] => { const out: string[] = []; for (let i = firstAt(at - BEFORE); i < talkLines.length && talkLines[i].at <= at + AFTER; i++) out.push(talkLines[i].text); return out; };
    const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
    return {
        pointer(text, at) {
            if (places.length === 0) return null;
            const talk = at === null ? [] : around(at);
            const said = new Set(tokens([text, ...talk].join(' ')));
            const scored = places.map((p) => {
                const shared = [...said].filter((w) => p.words.has(w));
                return { p, shared: shared.length, score: shared.reduce((n, w) => n + weight(w), 0) };
            }).sort((a, b) => b.score - a.score);
            const [best, next] = scored;
            if (!best || best.score < MIN_SCORE || best.shared < MIN_SHARED || (next && next.score * MARGIN > best.score)) return null;
            const d = docs[best.p.doc];
            const where = `${placeWord(d.doc.kind, d.doc.unnamedSections).toLowerCase()} ${best.p.place.n}`;
            return { doc: best.p.doc, place: best.p.place, label: many ? `${nameOf(d.path)}, ${where}` : where };
        },
    };
}

// ---- the check of figures ---------------------------------------------------------------------------------------------------------

/**
 * A written number as a value: a grouping separator only in groups of three, a decimal one with one or two digits after it; with both, the
 * last is the decimal one. Anything else (`12.000` may be twelve or twelve thousand) is no value, so it is never said to differ.
 */
export function numberOf(written: string): number | null {
    const s = written.replace(/[\s\u00a0]/g, '');
    if (/^\d+$/.test(s)) return Number(s);
    const comma = s.lastIndexOf(',');
    const dot = s.lastIndexOf('.');
    if (comma >= 0 && dot >= 0) {
        const decimal = comma > dot ? ',' : '.';
        const group = decimal === ',' ? '.' : ',';
        const [whole, frac] = s.split(decimal);
        if (s.split(decimal).length !== 2 || !new RegExp(`^\\d{1,3}(?:\\${group}\\d{3})+$`).test(whole) || !/^\d+$/.test(frac)) return null;
        return Number(`${whole.split(group).join('')}.${frac}`);
    }
    const sep = comma >= 0 ? ',' : '.';
    if (new RegExp(`^\\d+\\${sep}\\d{1,2}$`).test(s)) return Number(s.replace(sep, '.'));
    // One group of three after a dot is as likely a decimal as a thousand: only two groups or more, or a comma, make it plain.
    if (sep === ',' ? /^\d{1,3}(?:,\d{3})+$/.test(s) : /^\d{1,3}(?:\.\d{3}){2,}$/.test(s)) return Number(s.split(sep).join(''));
    return null;
}

const SCALE: Readonly<Record<string, number>> = { k: 1e3, m: 1e6, bn: 1e9, million: 1e6, billion: 1e9 };
const CURRENCY: Readonly<Record<string, string>> = { '€': 'EUR', eur: 'EUR', euro: 'EUR', euros: 'EUR', '$': 'USD', usd: 'USD', dollar: 'USD', dollars: 'USD', '£': 'GBP', gbp: 'GBP' };
const MONTH = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** One kind of figure: how it is found, and the value it stands for (null: not plain enough to compare). */
const KINDS: ReadonlyArray<{ re: RegExp; value: (m: RegExpMatchArray) => string | null }> = [
    {
        re: /(\d[\d.,]*)\s?(?:%|percent\b|per cent\b)/gi,
        value: (m) => { const n = numberOf(m[1]); return n === null ? null : `${n}`; },
    },
    {
        re: /([$€£])\s?(\d[\d.,]*)(?:\s?(k|m|bn|million|billion)\b)?|\b(\d[\d.,]*)\s?(k|m|bn|million|billion)?\s?(€|eur|euros?|usd|dollars?|gbp)\b|\b(\d[\d.,]*)\s?([km])€/gi,
        value: (m) => {
            const [currency, digits, scale] = m[1] ? [m[1], m[2], m[3]] : m[6] ? [m[6], m[4], m[5]] : ['€', m[7], m[8]];
            const n = numberOf(digits ?? '');
            const code = CURRENCY[(currency ?? '').toLowerCase()];
            return n === null || code === undefined ? null : `${code} ${Math.round(n * (scale ? SCALE[scale.toLowerCase()] ?? 1 : 1) * 100) / 100}`;
        },
    },
    {
        re: /\b(\d{1,2})\s((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b|\b((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\s(\d{1,2})\b/gi,
        value: (m) => {
            const day = Number(m[1] ?? m[4]);
            const month = MONTH.indexOf((m[2] ?? m[3] ?? '').slice(0, 3).toLowerCase());
            return day < 1 || day > 31 || month < 0 ? null : `${day} ${MONTH[month]}`;
        },
    },
];
const valuesOf = (text: string, k: (typeof KINDS)[number]): Map<string, string> => {
    const out = new Map<string, string>();
    for (const m of text.matchAll(k.re)) { const v = k.value(m); if (v !== null && !out.has(v)) out.set(v, m[0].trim()); }
    return out;
};

/**
 * Where a line's figure differs from the slide it points to: a percentage, an amount or a day. Only when the slide shows exactly one figure of
 * that kind, so the difference is plain; the line is never changed. "Said 15%, slide 7 shows 50%".
 */
export function differences(text: string, pointer: Pointer): string[] {
    const page = placeText(pointer.place);
    const out: string[] = [];
    for (const k of KINDS) {
        const said = valuesOf(text, k);
        const shows = valuesOf(page, k);
        if (shows.size !== 1) continue;
        const [[value, shown]] = [...shows];
        for (const [v, words] of said) if (v !== value) out.push(`Said ${words}, ${pointer.label} shows ${shown}`);
    }
    return out;
}
