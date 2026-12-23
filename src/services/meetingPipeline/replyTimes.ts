/**
 * The unit of a reply's times. A recording under an hour is stamped `mm:ss`, and a model has written the times of a whole reply as
 * hours:minutes ("00:07" for minute 7), so that everything it said was looked for in the first seconds and left out. Decided once for a
 * reply, never per time: hours:minutes only when every time fits the recording read that way, and the words stand there more often.
 */
import { tryExtractJson } from '../../utils/responseParser';
import { isRecord } from '../../utils/typeGuards';
import { matterWordsOf, plainWordsOf } from './heldTalk';

type Line = { at: number; text: string };
const CLOCK = /"\[?(\d{1,2}):([0-5]\d)\]?"/g;
/** Where a reply names a time: an `at` field, or a list of times only (spans, source time codes). A title or a sentence is never one. */
const TIME_FIELD = /"at"\s*:\s*"\[?\d{1,2}:[0-5]\d\]?"|\[\s*"\[?\d{1,2}:[0-5]\d\]?"(?:\s*,\s*"\[?\d{1,2}:[0-5]\d\]?")*\s*\]/g;
/** A time in hours and minutes points to the start of its minute */
const BEFORE_S = 30;
const AFTER_S = 120;

/** The reply's entries that name a time, with the words they give for it */
function timedWords(value: unknown, out: Array<{ a: number; b: number; words: string[] }> = []): Array<{ a: number; b: number; words: string[] }> {
    if (Array.isArray(value)) value.forEach((v) => timedWords(v, out));
    if (!isRecord(value)) return out;
    const m = typeof value.at === 'string' ? /^\[?(\d{1,2}):([0-5]\d)\]?$/.exec(value.at.trim()) : null;
    const words = m ? matterWordsOf(Object.entries(value).filter(([k, v]) => k !== 'at' && typeof v === 'string').map(([, v]) => v as string).join(' ')) : [];
    if (m && words.length > 0) out.push({ a: Number(m[1]), b: Number(m[2]), words });
    Object.values(value).forEach((v) => timedWords(v, out));
    return out;
}

/** The reply with its times as `h:mm:ss` when it wrote hours:minutes; the reply itself otherwise. */
export function inTalkTime(reply: string, lines: readonly Line[]): string {
    // A reply that writes any time with the hour in front uses the other two-part times as minutes:seconds
    if (lines.length === 0 || /"\[?\d+:\d{2}:\d{2}\]?"/.test(reply)) return reply;
    const clocks = [...reply.matchAll(TIME_FIELD)].flatMap((m) => [...m[0].matchAll(CLOCK)]);
    const end = Math.max(...lines.map((l) => l.at));
    if (clocks.length === 0 || clocks.some((m) => Number(m[1]) * 3600 + Number(m[2]) * 60 > end + AFTER_S)) return reply;
    const talk = lines.map((l) => ({ at: l.at, words: new Set(plainWordsOf(l.text)) }));
    const entries = timedWords(tryExtractJson(reply));
    const borne = (seconds: (e: { a: number; b: number }) => number): number => entries.filter((e) => {
        const at = seconds(e);
        const near = talk.filter((l) => l.at >= at - BEFORE_S && l.at <= at + AFTER_S);
        const held = e.words.filter((w) => near.some((l) => l.words.has(w))).length;
        return held >= Math.min(2, e.words.length) && held * 2 >= e.words.length;
    }).length;
    if (borne((e) => e.a * 3600 + e.b * 60) <= borne((e) => e.a * 60 + e.b)) return reply;
    return reply.replace(TIME_FIELD, (field) => field.replace(CLOCK, (_all, h: string, min: string) => `"${Number(h)}:${min}:00"`));
}
