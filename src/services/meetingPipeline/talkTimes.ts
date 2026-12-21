/**
 * When a thing the minutes hold was said, found again in the transcript. A point or a risk is kept as a sentence of its own with no time
 * and no quote, so its time can only be found by its words: the stretch of talk that holds most of the point's rare words, and only when
 * that stretch is plainly better than every other one. Anything less clear gives no time, never a near one. Pure.
 */
import type { TranscriptLine } from './transcriptFile';

/** Talk read together as one stretch, in seconds */
const SPAN = 75;
const MIN_SHARED = 3;
/** Of the point's own rare words, the part the stretch must hold */
const MIN_PART = 0.5;
/** The best stretch must score this many times what any other place does */
const MARGIN = 1.5;
/** A word on more than this part of the lines is no clue to where something was said (and never fewer than 3 lines) */
export const COMMON_PART = 0.04;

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
