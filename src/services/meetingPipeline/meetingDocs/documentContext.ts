/**
 * Documents read with a meeting as context, never as content (pure). Three bounded uses, all in code: a list of names, terms and figures
 * that helps the reading spell what was said; a pointer from a line of the minutes to the slide or page the talk was about; and a check
 * of the line's figures against that slide. The minutes still come only from the talk.
 */
import type { TranscriptLine } from '../transcriptFile';
import { placeWord } from './documentBlock';
import type { Place, ReadDocument } from './documentTypes';

/** About 1,500 tokens: enough names and figures for a deck, small next to a transcript. */
export const MAX_WORDS_CHARS = 6_000;
const MAX_WORDS = 300;

export interface ContextDocument {
    /** The vault path, as the note names it */
    path: string;
    doc: ReadDocument;
}

const STOP = new Set(('about above after again against also among because been before being below between both could does doing during each ' +
    'from further have having here into itself just more most much must need only other over same should some such than that their them then ' +
    'there these they this those through under until very were what when where which while will with would your yours year years week weeks ' +
    'today tomorrow yesterday want like make made know think thing things going said says okay yeah right well good maybe really').split(' '));

/** The text of a place a person reads: its title and its parts, without pictures that were not read. */
const placeText = (p: Place): string => [p.title, ...p.parts.map((x) => x.text)].filter((t) => t !== '').join('\n');
const shown = (doc: ReadDocument): Place[] => doc.places.filter((p) => p.hidden !== true);

// ---- the words list ---------------------------------------------------------------------------------------------------------------

const FIGURE = /(?:[$€£]\s?\d[\d,.]*(?:\s?(?:k|m|bn|million|billion))?|\d[\d,.]*\s?(?:%|percent|per cent|k€|m€|eur|usd|gbp|euros?|dollars?)|\d{1,2}\s(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:\s\d{4})?)/gi;
const NAME = /\b(?:[A-Z][\w&'’.-]*[\w&]|[A-Z]{2,})(?:[ \t]+(?:[A-Z][\w&'’.-]*[\w&]|[A-Z]{2,}|of|and|for|de|van|von)){0,3}(?<![ \t](?:of|and|for|de|van|von))\b/g;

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
            const w = m[0];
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
    const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
    return {
        pointer(text, at) {
            if (places.length === 0) return null;
            const talk = at === null ? [] : lines.filter((l) => l.at >= at - BEFORE && l.at <= at + AFTER).map((l) => l.text);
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

const KINDS: ReadonlyArray<{ re: RegExp; norm: (s: string) => string }> = [
    { re: /\d+(?:[.,]\d+)?\s?(?:%|percent|per cent)/gi, norm: (s) => `${s.replace(/\s?(?:percent|per cent)/i, '%').replace(/\s/g, '').replace(',', '.')}` },
    {
        re: /[$€£]\s?\d[\d,.]*(?:\s?(?:k|m|bn|million|billion))?\b|\b\d[\d,.]*\s?(?:k€|m€|eur|usd|gbp|euros?|dollars?)\b/gi,
        norm: (s) => s.toLowerCase().replace(/\s/g, '').replace(/million/, 'm').replace(/billion/, 'bn').replace(/euros?|eur/, '€').replace(/dollars?|usd/, '$').replace(/gbp/, '£'),
    },
    {
        re: /\b\d{1,2}\s(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s\d{1,2}\b/gi,
        norm: (s) => {
            const day = /\d{1,2}/.exec(s)?.[0] ?? '';
            const month = /[a-z]{3}/i.exec(s)?.[0]?.toLowerCase() ?? '';
            return `${Number(day)} ${month}`;
        },
    },
];
const valuesOf = (text: string, k: (typeof KINDS)[number]): Map<string, string> => {
    const out = new Map<string, string>();
    for (const m of text.matchAll(k.re)) { const n = k.norm(m[0]); if (!out.has(n)) out.set(n, m[0].trim()); }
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
        const [[norm, shown]] = [...shows];
        for (const [n, words] of said) if (n !== norm) out.push(`Said ${words}, ${pointer.label} shows ${shown}`);
    }
    return out;
}
