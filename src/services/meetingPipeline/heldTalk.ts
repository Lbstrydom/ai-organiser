/**
 * Whether the talk holds a line (pure). `talkTimes` asks WHEN something was said, so it wants the one place that plainly holds it, and a
 * line about a matter the meeting came back to five times has no time. `heldAt` asks only WHETHER the talk holds a line: some stretch of
 * talk that holds every clause of it. A line the minutes put in their own words ("group-based access" for "we will run over with the
 * groups") shares fewer of the talk's words than a quote, so a clause is held by most of its words, not all of them; its numbers, all.
 *
 * The words here are read as they are meant: a number said in words is that number ("twenty-five" is 25, "two thousand" is 2000, "sixty or
 * seventy" is 60 and 70), a decimal is one number ("1.5"), and "don't" holds "not".
 */
import { sameWord } from './execBriefFigure';
import { COMMON_PART } from './talkTimes';
import type { TranscriptLine } from './transcriptFile';

/** Words of no matter: they hold nothing of a line */
const FILLER: ReadonlySet<string> = new Set(('the and for with that this from will would should could which what when where who whom whose how why are was were has have '
    + 'had not but our your their its into onto about than then them they there here been being only also just more most some any all can may might '
    + 'must shall does did done get got need needs still yet very much many each other such per via over under after before until between '
    + 'given once while during within without whether either').split(' '));

const UNITS: Readonly<Record<string, number>> = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
    fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Readonly<Record<string, number>> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES: Readonly<Record<string, number>> = { thousand: 1e3, million: 1e6, billion: 1e9 };
const isNumberWord = (w: string): boolean => w in UNITS || w in TENS || w === 'hundred' || w in SCALES;

/**
 * Number words read as the number they make together, everything else as it was. Only a sequence that is one number joins: "twenty five"
 * and "twenty-five" are 25, "one hundred and five" is 105, "two thousand" is 2000; "ten fifteen" and "one two" are two numbers each, so a
 * range said in words stays a range.
 */
function joinNumbers(tokens: readonly string[]): string[] {
    const out: string[] = [];
    for (let i = 0; i < tokens.length;) {
        if (!isNumberWord(tokens[i])) { out.push(tokens[i]); i++; continue; }
        let total = 0;
        let current = 0;
        let last: 'unit' | 'ten' | 'hundred' | 'scale' | null = null;
        let j = i;
        // A scale word alone ("million") is a word, not a number: only after a number word does it multiply
        for (; j < tokens.length; j++) {
            const w = tokens[j];
            if (w === 'and' && (last === 'hundred' || last === 'scale') && j + 1 < tokens.length && (tokens[j + 1] in UNITS || tokens[j + 1] in TENS)) continue;
            if (w in TENS && (last === null || last === 'hundred' || last === 'scale')) { current += TENS[w]; last = 'ten'; continue; }
            if (w in UNITS && (last === null || last === 'hundred' || last === 'scale' || (last === 'ten' && UNITS[w] < 10))) { current += UNITS[w]; last = 'unit'; continue; }
            if (w === 'hundred' && last !== 'hundred') { current = (current === 0 ? 1 : current) * 100; last = 'hundred'; continue; }
            if (w in SCALES && last !== null && last !== 'scale') { total += (current === 0 ? 1 : current) * SCALES[w]; current = 0; last = 'scale'; continue; }
            break;
        }
        // Nothing joined (a scale word alone): the word as it was
        if (j === i) { out.push(tokens[i]); i++; continue; }
        out.push(String(total + current));
        i = j;
    }
    return out;
}

/**
 * The words of a text as they are compared: lower case, accents off, a possessive "'s" off, "e-mail" one word, "n't" as "not", hyphens and
 * slashes split ("region-linked", "60-70%" is 60 and 70), a decimal one token, a thousands comma dropped, and number words as digits
 * (`joinNumbers`). "%" stands as a token of its own, so a reader can see a number's unit.
 */
function tokensOf(text: string): string[] {
    const plain = text.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '')
        .replace(/[’']s\b/g, '').replace(/\be-mail/g, 'email').replace(/n[’']t\b/g, ' not').replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
    return joinNumbers(plain.match(/\d+(?:\.\d+)?|\p{L}+|%/gu) ?? []);
}

/** The words of a text as they are compared (`tokensOf`), without signs */
export const plainWordsOf = (text: string): string[] => tokensOf(text).filter((t) => t !== '%');
const isNumber = (w: string): boolean => /^\d/.test(w);
/** The words a line is held by: numbers, and words of four letters or more that say something */
export const matterWordsOf = (text: string): string[] => [...new Set(plainWordsOf(text).filter((w) => isNumber(w) || (w.length >= 4 && !FILLER.has(w))))];

/** A unit right after a number, as one name: "%" and "percent" are one, "ms" and "milliseconds" are one */
const UNIT_OF: Readonly<Record<string, string>> = {
    '%': '%', percent: '%', per: '', ms: 'ms', millisecond: 'ms', milliseconds: 'ms', s: 's', sec: 's', secs: 's', second: 's', seconds: 's',
    min: 'min', mins: 'min', minute: 'min', minutes: 'min', h: 'h', hr: 'h', hrs: 'h', hour: 'h', hours: 'h', day: 'day', days: 'day',
    week: 'week', weeks: 'week', month: 'month', months: 'month', year: 'year', years: 'year', kw: 'kw', mw: 'mw', gw: 'gw', kwh: 'kwh', mwh: 'mwh',
    eur: 'eur', euro: 'eur', euros: 'eur', usd: 'usd', dollar: 'usd', dollars: 'usd', gb: 'gb', mb: 'mb', tb: 'tb',
};
/** The numbers of a text, each with the unit that follows it ('' when none) */
export function numbersWithUnits(text: string): Array<{ n: string; unit: string }> {
    const t = tokensOf(text);
    return t.flatMap((w, i) => (isNumber(w) ? [{ n: w, unit: UNIT_OF[t[i + 1] ?? ''] ?? '' }] : []));
}
/** Two units may name the same amount: the same, or one of them none, except that a percentage is never a plain number */
export const unitsAgree = (a: string, b: string): boolean => a === b || ((a === '' || b === '') && a !== '%' && b !== '%');

/** Words that turn what a line says around */
const NEGATION: ReadonlySet<string> = new Set(['not', 'no', 'never', 'without', 'nor', 'cannot', 'neither']);
/** How close a negation must stand to a word to be about it */
const NEGATION_REACH = 3;

/** Where a line splits into clauses that must each be held: brackets, semicolons, a reason, a dash between words */
const CLAUSE_BREAK = /[()[\];]|\s(?:because|since)\s|\s[-–—]\s/i;
/** The clauses of one line must stand in this much talk together: one stretch, never a reason found somewhere else in the meeting */
const ONE_STRETCH_SECONDS = 180;
/** Of a clause's words (numbers apart), the part one stretch must hold */
const HELD_PART = 0.6;

interface Clause { numbers: string[]; words: string[]; negated: boolean }


/**
 * When the talk holds the whole line: the time of the first line of that stretch that says one of its words that is not everywhere; else
 * null. Every clause of the line (`CLAUSE_BREAK`) must be held in the same stretch of `ONE_STRETCH_SECONDS`, each by two tests apart:
 * every one of its numbers, and three in five of its other words (two at least, by stem), one of them a word that is not everywhere in
 * the talk. A clause of numbers only is held by its numbers. The speaker of a line counts as said in it. A clause that says the opposite of
 * the talk is not held: a negation just before the clause's words in a line of the stretch, and none in the clause. (A negated clause is
 * not asked to find its negation: the talk often says it another way, "we keep that apart".) A clause with
 * nothing to hold it by is not held, so a line with one is never held; a line held only in part is not held.
 *
 * One pass over the talk: the stretch slides on, and the words in it are counted as lines come in and go out.
 */
export function heldAt(text: string, lines: readonly TranscriptLine[]): number | null {
    const clauses: Clause[] = text.split(CLAUSE_BREAK).filter((c) => /[\p{L}\p{N}]/u.test(c)).map((c) => {
        const ws = matterWordsOf(c);
        return { numbers: ws.filter(isNumber), words: ws.filter((w) => !isNumber(w)), negated: plainWordsOf(c).some((w) => NEGATION.has(w)) };
    });
    if (clauses.length === 0 || clauses.some((c) => c.numbers.length === 0 && c.words.length === 0)) return null;
    const talk = [...lines].filter((l) => l.text.trim() !== '').sort((a, b) => a.at - b.at).map((l) => {
        const seq = [...plainWordsOf(l.text), ...plainWordsOf(l.speaker ?? '')];
        return { at: l.at, seq, words: new Set(seq) };
    });
    if (talk.length === 0) return null;
    const df = new Map<string, number>();
    for (const l of talk) for (const w of l.words) df.set(w, (df.get(w) ?? 0) + 1);
    const common = Math.max(3, Math.floor(talk.length * COMMON_PART));
    const inStretch = new Map<string, number>();
    const add = (k: number, by: 1 | -1): void => { for (const w of talk[k].words) { const n = (inStretch.get(w) ?? 0) + by; if (n > 0) inStretch.set(w, n); else inStretch.delete(w); } };
    let end = -1;
    for (let i = 0; i < talk.length; i++) {
        if (i > 0) add(i - 1, -1);
        if (end < i - 1) end = i - 1;
        while (end + 1 < talk.length && talk[end + 1].at <= talk[i].at + ONE_STRETCH_SECONDS) add(++end, 1);
        const found = (w: string): string | undefined => (inStretch.has(w) ? w : isNumber(w) ? undefined : [...inStretch.keys()].find((x) => sameWord(x, w)));
        const holds = (c: Clause): boolean => {
            if (c.numbers.some((n) => !inStretch.has(n))) return false;
            const got = c.words.map(found).filter((h): h is string => h !== undefined);
            if (c.words.length > 0 && (got.length < Math.min(2, c.words.length) || got.length < Math.ceil(c.words.length * HELD_PART) || !got.some((h) => (df.get(h) ?? 0) <= common))) return false;
            // The talk says it the other way round: a negation near the clause's own words in a line of the stretch, and none in the clause
            const hits = new Set([...got, ...c.numbers]);
            let negatedThere = false;
            for (let k = i; k <= end && !negatedThere; k++) {
                const seq = talk[k].seq;
                // A line that opens with "no" answers what was said before it; it does not turn its own words around
                negatedThere = seq.some((w, at) => NEGATION.has(w) && !(at === 0 && w === 'no') && seq.slice(at + 1, at + 1 + NEGATION_REACH).some((x) => hits.has(x)));
            }
            return c.negated || !negatedThere;
        };
        if (!clauses.every(holds)) continue;
        // The time of the first line of the stretch that says a word of the line that is not everywhere, not where the stretch was begun
        const own = clauses.flatMap((c) => [...c.numbers, ...c.words]);
        const telling = (words: ReadonlySet<string>): boolean => [...words].some((x) => (df.get(x) ?? 0) <= common && own.some((w) => w === x || (!isNumber(w) && sameWord(x, w))));
        for (let k = i; k <= end; k++) if (telling(talk[k].words)) return talk[k].at;
        return talk[i].at;
    }
    return null;
}
