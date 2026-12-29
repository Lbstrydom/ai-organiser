/**
 * The plugin's own processing mark (`processed` / `pending` / `error`). It is written to `aio-status` only: `status`
 * belongs to the person. Notes from before still carry the mark in `status`; they are read as marked until the person
 * moves them through the review window (`aiStatusMove.ts`), and nothing moves them on its own.
 */
import { isAiProcessingMark, type StatusValue } from './constants';

export const AIO_STATUS_KEY = 'aio-status';

/** The note's mark: `aio-status`, else a mark still sitting in `status`. */
export function aiMarkOf(frontmatter: Record<string, unknown> | null | undefined): StatusValue | undefined {
    for (const value of [frontmatter?.[AIO_STATUS_KEY], frontmatter?.status]) {
        if (isAiProcessingMark(value)) return value.trim() as StatusValue;
    }
    return undefined;
}

/** A quote as YAML may hold it: bare, or escaped inside a double-quoted value. */
const QUOTE = '\\\\?"';
const MARK = `(?:${QUOTE})(processed|pending|error)(?:${QUOTE})`;
const OWN = `note\\[(?:${QUOTE})${AIO_STATUS_KEY}(?:${QUOTE})\\]`;
/** First branch: a comparison that already reads both. Second: one on the shared `status` alone. */
const STATUS_FILTER = new RegExp(
    `(\\((?:note\\.)?status\\s*[!=]=\\s*${MARK} (?:\\|\\||&&) ${OWN}\\s*[!=]=\\s*(?:${QUOTE})\\2(?:${QUOTE})\\))`
    + `|(?<![\\w.-])(?:note\\.)?status(\\s*)(==|!=)(\\s*)(${QUOTE})(processed|pending|error)\\6`, 'g');

/**
 * A dashboard filter that finds old and new marks: `status == "processed"` becomes
 * `(status == "processed" || note["aio-status"] == "processed")`, and `!=` joins with `&&`. Bases reads a hyphenated
 * property name only through `note[...]`. Nothing else in the text changes, and running it twice changes nothing more.
 */
export function retargetStatusFilter(text: string): string {
    return text.replace(STATUS_FILTER, (all: string, both: string | undefined, _a: string, s1: string, op: string, s2: string, q: string, mark: string) =>
        both ? all : `(status${s1}${op}${s2}${q}${mark}${q} ${op === '==' ? '||' : '&&'} note[${q}${AIO_STATUS_KEY}${q}]${s1}${op}${s2}${q}${mark}${q})`);
}
