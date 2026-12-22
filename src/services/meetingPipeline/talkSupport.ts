/**
 * Whether the talk supports a sentence a model wrote about it (pure): its time is a line of the talk, its numbers were said near it, and
 * enough of its words. A test against invention, not proof of the reasoning; the prompt carries the rest.
 */
import { sameWord } from './execBriefFigure';
import { matterWordsOf, plainWordsOf } from './heldTalk';
import { secondsOf } from './meetingFunctions';
import { formatClock, type TranscriptLine } from './transcriptFile';

/** A time that is no line of the talk moves to the nearest line this close, else the item goes */
const NEAREST_SECONDS = 60;
/** A number, and a word, counts as said this close to the item's time */
export const NEAR_SECONDS = 300;
/** Of a sentence's words of substance, the part the talk near it must hold */
const SAID_PART = 0.4;

const isNumber = (w: string): boolean => /^\d/.test(w);
/** Speech drops the scale ("158" for 158 million) and the century ("28" for 2028): the ways a number may have been said */
const saidAs = (n: string): string[] => {
    const v = Number(n);
    return [n, ...[1e3, 1e6, 1e9].filter((k) => v >= k).map((k) => String(Math.round((v / k) * 1e6) / 1e6)), ...(/^20[2-4]\d$/.test(n) ? [n.slice(2)] : [])];
};
/** Words that tell the talk is about a time, so a year worked out from it counts as said */
const TIME_WORD = /\b(?:this year|next year|last year|year end|quarter|q[1-4]|january|february|april|june|july|august|september|october|november|december|month|(?:in|by|of|from|until) (?:march|may)|(?:march|may) \d)\b/i;

/** A day, or words that put something in time: without one, a date a model worked out stands on nothing */
const DAY_WORD = /\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\b(?:today|tonight|tomorrow|week|weeks|month|quarter|year|q[1-4]|easter|christmas|summer|spring|autumn|winter|january|february|march|april|june|july|august|september|october|november|december)\b|\b(?:end of|by the|before|until|deadline)\b|\b\d{1,2}(?:st|nd|rd|th)\b|\b\d{1,2}[./]\d{1,2}\b|\b(?:in|on|by|of) may\b|\bmay \d/i;
export const hasTimeWord = (words: string): boolean => DAY_WORD.test(words);

export interface Span { from: number; to: number }

export interface Talk {
    /** The time as a line of the talk gives it ("12:34"), or null when no line is within a minute of it */
    place(at: unknown): string | null;
    /** Every number of `text` was said near `at` (or inside `span`); a year about the meeting's own counts when the talk there speaks of time */
    numbersSaid(text: string, at: string, span?: Span, seconds?: number): boolean;
    /** Enough words of `text` are in the talk near `at`, or in `item`, the line it belongs to */
    wordsSaid(text: string, at: string, item?: string, seconds?: number): boolean;
    /** The words stand, as they are, in the talk within two minutes of `at` (four words or more) */
    quoted(quote: string, at: string): boolean;
    /** The words within a minute of `at` hold one of `words` */
    saidAt(words: readonly string[], at: string): boolean;
    /** The talk's own words of one stretch, raw */
    around(at: string, seconds: number): string;
}

export function talkOf(lines: readonly TranscriptLine[], meetingYear?: number): Talk {
    const talk = [...lines].sort((a, b) => a.at - b.at);
    const words = talk.map((l) => new Set([...plainWordsOf(l.text), ...plainWordsOf(l.speaker ?? '')]));
    const within = (from: number, to: number): number[] => talk.flatMap((l, i) => (l.at >= from && l.at <= to ? [i] : []));
    const near = (at: string, seconds: number): number[] => { const s = secondsOf(at) ?? 0; return within(s - seconds, s + seconds); };
    const around = (at: string, seconds: number): string => near(at, seconds).map((i) => talk[i].text).join(' ');
    const holds = (idx: readonly number[], w: string): boolean => idx.some((i) => words[i].has(w) || (!isNumber(w) && [...words[i]].some((x) => sameWord(x, w))));
    return {
        place(at) {
            const s = typeof at === 'string' ? secondsOf(at.trim().replace(/^\[|\]$/g, '')) : null;
            if (s === null) return null;
            let best: number | null = null;
            for (const l of talk) if (Math.abs(l.at - s) <= NEAREST_SECONDS && (best === null || Math.abs(l.at - s) < Math.abs(best - s))) best = l.at;
            return best === null ? null : formatClock(best);
        },
        numbersSaid(text, at, span, seconds = NEAR_SECONDS) {
            const idx = [...near(at, seconds), ...(span ? within(span.from, span.to) : [])];
            return plainWordsOf(text).filter(isNumber).every((n) => saidAs(n).some((f) => holds(idx, f))
                || (meetingYear !== undefined && /^\d{4}$/.test(n) && Math.abs(Number(n) - meetingYear) <= 1 && TIME_WORD.test(around(at, NEAR_SECONDS))));
        },
        wordsSaid(text, at, item, seconds = NEAR_SECONDS) {
            const own = matterWordsOf(text).filter((w) => !isNumber(w));
            if (own.length === 0) return true;
            const idx = near(at, seconds);
            const inItem = item === undefined ? [] : plainWordsOf(item);
            return own.filter((w) => holds(idx, w) || inItem.some((x) => sameWord(x, w))).length >= own.length * SAID_PART;
        },
        saidAt(wanted, at) {
            const idx = near(at, NEAREST_SECONDS);
            return wanted.some((w) => holds(idx, w));
        },
        quoted(quote, at) {
            const said = plainWordsOf(quote);
            return said.length >= 4 && ` ${plainWordsOf(around(at, 120)).join(' ')} `.includes(` ${said.join(' ')} `);
        },
        around,
    };
}
