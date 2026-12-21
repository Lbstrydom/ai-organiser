/**
 * When a thing the minutes hold was said, found again in the transcript. A point or a risk is kept as a sentence of its own with no time
 * and no quote, so its time can only be found by its words: the stretch of talk that holds most of the point's rare words, and only when
 * that stretch is plainly better than every other one. Anything less clear gives no time, never a near one. Pure.
 */
import { sameWord } from './execBriefFigure';
import type { TranscriptLine } from './transcriptFile';

/** Talk read together as one stretch, in seconds */
const SPAN = 75;
const MIN_SHARED = 3;
/** Of the point's own rare words, the part the stretch must hold */
const MIN_PART = 0.5;
/** The best stretch must score this many times what any other place does */
const MARGIN = 1.5;
/** A word on more than this part of the lines is no clue to where something was said (and never fewer than 3 lines) */
const COMMON_PART = 0.04;

const wordsOf = (text: string): string[] => (text.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').match(/[\p{L}\p{N}]+(?:[.,'’-][\p{L}\p{N}]+)*/gu) ?? [])
    .map((t) => t.replace(/[’']s$/, ''))
    .filter((t) => /\p{N}/u.test(t) || t.length >= 5);

export interface TalkTimes {
    /** Seconds from the start, or null when the words are not found plainly in one place */
    at(text: string): number | null;
}

/** The first of the sorted positions that is at or after `from`, or null. */
function firstFrom(positions: readonly number[], from: number): number | null {
    let lo = 0;
    let hi = positions.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (positions[mid] < from) lo = mid + 1; else hi = mid; }
    return lo < positions.length ? positions[lo] : null;
}

export function talkTimes(lines: readonly TranscriptLine[]): TalkTimes {
    const talk = [...lines].filter((l) => l.text.trim() !== '').sort((a, b) => a.at - b.at).map((l) => ({ at: l.at, words: new Set(wordsOf(l.text)) }));
    const df = new Map<string, number>();
    for (const l of talk) for (const w of l.words) df.set(w, (df.get(w) ?? 0) + 1);
    // The lines each word stands in, in order
    const where = new Map<string, number[]>();
    talk.forEach((l, i) => { for (const w of l.words) { const at = where.get(w); if (at) at.push(i); else where.set(w, [i]); } });
    const common = Math.max(3, Math.floor(talk.length * COMMON_PART));
    const weight = (w: string): number => Math.log((talk.length + 1) / (df.get(w) ?? 1));
    return {
        at(text) {
            // Only words that are in the talk and are not everywhere: what a stretch is found by
            const clues = [...new Set(wordsOf(text))].filter((w) => { const n = df.get(w) ?? 0; return n > 0 && n <= common; });
            if (clues.length < MIN_SHARED) return null;
            const all = new Set(wordsOf(text));
            const need = Math.max(MIN_SHARED, Math.ceil(Math.min(all.size, 12) * MIN_PART));
            const scored: Array<{ start: number; score: number; shared: number; at: number }> = [];
            let end = 0;
            for (let i = 0; i < talk.length; i++) {
                if (end < i) end = i;
                while (end + 1 < talk.length && talk[end + 1].at <= talk[i].at + SPAN) end++;
                // Each clue is looked up where it first stands at or after this line: a binary search, never a rescan of the window
                const hits: number[] = [];
                let score = 0;
                for (const w of clues) {
                    const k = firstFrom(where.get(w) ?? [], i);
                    if (k !== null && k <= end) { hits.push(talk[k].at); score += weight(w); }
                }
                if (hits.length === 0) continue;
                hits.sort((x, y) => x - y);
                scored.push({ start: talk[i].at, shared: hits.length, score, at: hits[Math.floor((hits.length - 1) / 2)] });
            }
            const best = scored.reduce<(typeof scored)[number] | null>((b, s) => (b === null || s.score > b.score ? s : b), null);
            if (!best || best.shared < need) return null;
            const other = scored.filter((s) => Math.abs(s.start - best.start) > SPAN).reduce((m, s) => Math.max(m, s.score), 0);
            return other * MARGIN > best.score ? null : best.at;
        },
    };
}

// ---- whether the talk holds a line --------------------------------------------------------------------------------------------

/**
 * `talkTimes` asks WHEN something was said, so it wants the one place that plainly holds it, and a line about a matter the meeting came
 * back to five times has no time. `heldAt` asks only WHETHER the talk holds a line: some stretch of talk that holds the words of every
 * clause of it. A line the minutes put in their own words ("group-based access" for "we will run over with the groups") shares fewer of
 * the talk's words than a quote, so a clause is held by most of its words, not all of them. Pure.
 */

/** Words of no matter: they hold nothing of a line */
const FILLER: ReadonlySet<string> = new Set(('the and for with that this from will would should could which what when where who whom whose how why are was were has have '
    + 'had not but our your their its into onto about than then them they there here been being only also just more most some any all can may might '
    + 'must shall does did done get got need needs still yet very much many each other such per via over under after before until between '
    + 'given once while during within without whether either').split(' '));
/** A number said as a word is the same number written in digits */
const NUMBER_WORDS: Readonly<Record<string, string>> = {
    one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12',
    thirteen: '13', fourteen: '14', fifteen: '15', sixteen: '16', seventeen: '17', eighteen: '18', nineteen: '19', twenty: '20', thirty: '30',
    forty: '40', fifty: '50', sixty: '60', seventy: '70', eighty: '80', ninety: '90', hundred: '100',
};
/** Lower case, accents off, hyphens and slashes split ("region-linked", "60-70%"; "e-mail" stays one word), a number word as its digits */
export const plainWordsOf = (text: string): string[] => (text.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[’']s\b/g, '').replace(/\be-mail/g, 'email').match(/[\p{L}\p{N}]+/gu) ?? [])
    .map((w) => NUMBER_WORDS[w] ?? w);
/** The words a line is held by: numbers, and words of four letters or more that say something */
export const matterWordsOf = (text: string): string[] => [...new Set(plainWordsOf(text).filter((w) => /\p{N}/u.test(w) || (w.length >= 4 && !FILLER.has(w))))];

/** Where a line splits into clauses that must each be held: brackets, semicolons, a reason, a dash between words */
const CLAUSE_BREAK = /[()[\];]|\s(?:because|since)\s|\s[-–—]\s/i;
/** The clauses of one line must stand in this much talk together: one stretch, never a reason found somewhere else in the meeting */
const ONE_STRETCH_SECONDS = 180;
/** Of a clause's words, the part one stretch must hold */
const HELD_PART = 0.6;

/**
 * When the talk holds the whole line: the time of the first line of that stretch that says one of its words that is not everywhere; else
 * null. Every clause of the line (`CLAUSE_BREAK`) must be held in the same stretch of `ONE_STRETCH_SECONDS`: each of its numbers,
 * three in five of its other words (two at least, by stem), and at least one of them a word that is not everywhere in the talk. The
 * speaker of a line counts as said in it. A clause with no word to hold it by is not held, so a line with one is never held. A line held
 * only in part is not held.
 */
export function heldAt(text: string, lines: readonly TranscriptLine[]): number | null {
    const clauses = text.split(CLAUSE_BREAK).filter((c) => /[\p{L}\p{N}]/u.test(c)).map(matterWordsOf);
    if (clauses.length === 0 || clauses.some((c) => c.length === 0)) return null;
    const talk = [...lines].filter((l) => l.text.trim() !== '').sort((a, b) => a.at - b.at)
        .map((l) => ({ at: l.at, words: new Set([...plainWordsOf(l.text), ...plainWordsOf(l.speaker ?? '')]) }));
    if (talk.length === 0) return null;
    const df = new Map<string, number>();
    for (const l of talk) for (const w of l.words) df.set(w, (df.get(w) ?? 0) + 1);
    const common = Math.max(3, Math.floor(talk.length * COMMON_PART));
    let end = 0;
    for (let i = 0; i < talk.length; i++) {
        if (end < i) end = i;
        while (end + 1 < talk.length && talk[end + 1].at <= talk[i].at + ONE_STRETCH_SECONDS) end++;
        const said = new Set<string>();
        for (let k = i; k <= end; k++) for (const w of talk[k].words) said.add(w);
        const found = (w: string): string | undefined => (said.has(w) ? w : /\p{N}/u.test(w) ? undefined : [...said].find((x) => sameWord(x, w)));
        const holds = (clause: readonly string[]): boolean => {
            const hits = clause.map(found);
            if (clause.some((w, k) => /\p{N}/u.test(w) && hits[k] === undefined)) return false;
            const got = hits.filter((h): h is string => h !== undefined);
            return got.length >= Math.min(2, clause.length) && got.length >= Math.ceil(clause.length * HELD_PART) && got.some((h) => (df.get(h) ?? 0) <= common);
        };
        if (!clauses.every(holds)) continue;
        // The time of the first line of the stretch that says a word of the line that is not everywhere, not where the stretch was begun
        const own = clauses.flat();
        const telling = (words: ReadonlySet<string>): boolean => [...words].some((x) => (df.get(x) ?? 0) <= common && own.some((w) => w === x || (!/\p{N}/u.test(w) && sameWord(x, w))));
        for (let k = i; k <= end; k++) if (telling(talk[k].words)) return talk[k].at;
        return talk[i].at;
    }
    return null;
}
