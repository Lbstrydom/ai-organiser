/**
 * When a thing the minutes hold was said, found again in the transcript. A point or a risk is kept as a sentence of its own with no time
 * and no quote, so its time can only be found by its words: the stretch of talk that holds most of the point's rare words, and only when
 * that stretch is plainly better than every other one. Anything less clear gives no time, never a near one. Pure.
 */
import type { TranscriptLine } from './transcriptFile';

/** Talk read together as one stretch, in seconds */
const SPAN = 75;
/** A stretch this far from the best one is another place, not the same one */
const APART = 150;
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

export function talkTimes(lines: readonly TranscriptLine[]): TalkTimes {
    const talk = [...lines].filter((l) => l.text.trim() !== '').sort((a, b) => a.at - b.at).map((l) => ({ at: l.at, words: new Set(wordsOf(l.text)) }));
    const df = new Map<string, number>();
    for (const l of talk) for (const w of l.words) df.set(w, (df.get(w) ?? 0) + 1);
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
                const hit = new Map<string, number>();
                for (let j = i; j <= end; j++) for (const w of clues) if (talk[j].words.has(w) && !hit.has(w)) hit.set(w, talk[j].at);
                const times = [...hit.values()].sort((a, b) => a - b);
                if (times.length === 0) continue;
                scored.push({ start: talk[i].at, shared: hit.size, score: [...hit.keys()].reduce((n, w) => n + weight(w), 0), at: times[Math.floor((times.length - 1) / 2)] });
            }
            const best = scored.reduce<(typeof scored)[number] | null>((b, s) => (b === null || s.score > b.score ? s : b), null);
            if (!best || best.shared < need) return null;
            const other = scored.filter((s) => Math.abs(s.start - best.start) > APART).reduce((m, s) => Math.max(m, s.score), 0);
            return other * MARGIN > best.score ? null : best.at;
        },
    };
}
