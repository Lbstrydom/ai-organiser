/**
 * `aio-later`: the one place that knows what the property means. A note carries one calendar day, written `YYYY-MM-DD` in the computer's own
 * time zone; from the start of that day the note is due again. Anything else in the property (an unreadable date) counts as due, so a
 * note is never hidden by a typo. The writing and the removal are plain text edits of one frontmatter line, run through `applyNoteEdit`
 * by the callers, so every other byte of the note stays.
 */
import { Result, ok, err } from '../../core/result';
import { insertFrontmatterKeys, readFrontmatterRecord, replaceFrontmatterScalar } from '../../utils/frontmatterKeys';

export const LATER_KEY = 'aio-later';

export interface Day { year: number; month: number; day: number }

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The day an `aio-later` value was written as, whatever read it: Obsidian's cache gives the text, a YAML reader gives a Date for an unquoted
 * `2026-12-25` (midnight UTC, so its UTC fields are the written day). Null when the value is not a real day.
 */
export function writtenDay(value: unknown): string | null {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
    return typeof value === 'string' && parseLaterDay(value) !== null ? value : null;
}

export function parseLaterDay(value: unknown): Day | null {
    if (value instanceof Date) { const w = writtenDay(value); return w ? parseLaterDay(w) : null; }
    if (typeof value !== 'string') return null;
    const m = DAY.exec(value);
    if (!m) return null;
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const check = new Date(year, month - 1, day);
    return check.getFullYear() === year && check.getMonth() === month - 1 && check.getDate() === day ? { year, month, day } : null;
}

const startOf = (d: Day): number => new Date(d.year, d.month - 1, d.day).getTime();

const pad = (n: number): string => String(n).padStart(2, '0');
export const dayString = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** True for a note that is set aside right now: a readable day after today. Today and unreadable values are due. */
export function isSetAside(value: unknown, now: number): boolean {
    const d = parseLaterDay(value);
    return d !== null && startOf(d) > now;
}

/** The moment the earliest future day starts, or null when nothing is set aside. */
export function nextDueAt(values: readonly unknown[], now: number): number | null {
    let next: number | null = null;
    for (const v of values) {
        const d = parseLaterDay(v);
        if (!d) continue;
        const at = startOf(d);
        if (at > now && (next === null || at < next)) next = at;
    }
    return next;
}

/** Tomorrow, and next week: the coming Monday (a whole week ahead when today is Monday). */
export function laterChoices(now: number): { tomorrow: string; nextWeek: string } {
    const today = new Date(now);
    const base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const tomorrow = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1);
    const untilMonday = ((8 - base.getDay()) % 7) || 7;
    const monday = new Date(base.getFullYear(), base.getMonth(), base.getDate() + untilMonday);
    return { tomorrow: dayString(tomorrow), nextWeek: dayString(monday) };
}

/** A picked date: a real calendar day after today. */
export function validateLaterDay(value: string, now: number): Result<string> {
    const d = parseLaterDay(value);
    return d !== null && startOf(d) > now ? ok(value) : err('later-date-invalid');
}

const EOL = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

/** The frontmatter block of a note: its lines (without the delimiters) and the text after the closing delimiter line. Null when there is none. */
function splitFrontmatter(text: string): { eol: string; lines: string[]; after: string } | null {
    const eol = EOL(text);
    if (!text.startsWith(`---${eol}`)) return null;
    const lines: string[] = [];
    let pos = 3 + eol.length;
    for (;;) {
        const end = text.indexOf(eol, pos);
        const line = text.slice(pos, end === -1 ? text.length : end);
        if (line === '---') return { eol, lines, after: end === -1 ? '' : text.slice(end) };
        if (end === -1) return null;
        lines.push(line);
        pos = end + eol.length;
    }
}

/** The properties of a note as a comparable string, without `aio-later`; null when the frontmatter cannot be read. */
function propertiesWithout(text: string): string | null {
    const split = splitFrontmatter(text);
    if (!split || split.lines.length === 0) return '{}';
    const rec = readFrontmatterRecord(text);
    if (!rec) return null;
    const { [LATER_KEY]: _later, ...rest } = rec;
    void _later;
    return JSON.stringify(rest);
}

/** The text after the frontmatter (the whole note when it has none). */
const bodyOf = (text: string): string => { const s = splitFrontmatter(text); return s ? (s.after.startsWith(s.eol) ? s.after.slice(s.eol.length) : s.after) : text; };

/**
 * The note with `aio-later` set to `day`: the line replaced when there is one, added when there is none. Refused (nothing to write) when the
 * result does not read back as the same properties plus the date, or its body is not the same.
 */
export function setLaterText(text: string, day: string): Result<string> {
    const inserted = insertFrontmatterKeys(text, [[LATER_KEY, day]]);
    let next: Result<string>;
    if (inserted.ok) next = ok(inserted.value.text);
    else if (inserted.error !== 'frontmatter-key-exists') return err(inserted.error);
    else {
        next = replaceFrontmatterScalar(text, LATER_KEY, () => true, day);
        if (!next.ok) {
            // A date Obsidian wrote unquoted is not a text scalar to the YAML reader: take the property off and add it again.
            const removed = removeLaterChecked(text);
            const again = removed.ok ? insertFrontmatterKeys(removed.value, [[LATER_KEY, day]]) : null;
            if (!again?.ok) return err('later-write-unsafe');
            next = ok(again.value.text);
        }
    }
    if (!next.ok) return next;
    const before = propertiesWithout(text);
    const after = propertiesWithout(next.value);
    const rec = readFrontmatterRecord(next.value);
    if (before === null || after === null || before !== after || bodyOf(text) !== bodyOf(next.value) || writtenDay(rec?.[LATER_KEY]) !== day) return err('later-write-unsafe');
    return next;
}

/**
 * The note without its `aio-later` property (the frontmatter only): the key line, quoted or not, and the indented, list or blank lines that
 * belong to its value. A frontmatter left with no property at all goes too, so a note that only had the date is given back as it was.
 */
export function removeLaterText(text: string): string {
    const split = splitFrontmatter(text);
    if (!split) return text;
    const { eol, lines, after } = split;
    const kept: string[] = [];
    let skipping = false;
    let blanks: string[] = [];
    for (const line of lines) {
        if (/^["']?aio-later["']?\s*:/.test(line)) { skipping = true; blanks = []; continue; }
        if (skipping) {
            if (line.trim() === '') { blanks.push(line); continue; }
            if (/^[ \t]/.test(line) || /^-(\s|$)/.test(line)) { blanks = []; continue; }
            skipping = false;
        }
        kept.push(...blanks, line);
        blanks = [];
    }
    kept.push(...blanks);
    if (kept.length === lines.length) return text;
    if (kept.every((l) => l.trim() === '')) return after.startsWith(eol) ? after.slice(eol.length) : after;
    return `---${eol}${kept.join(eol)}${eol}---${after}`;
}

/** `removeLaterText`, refused when the result does not read back as the same properties minus the date and the same body. */
export function removeLaterChecked(text: string): Result<string> {
    if (!splitFrontmatter(text)) return ok(text);
    const next = removeLaterText(text);
    if (next === text) return propertiesWithout(text) === null ? err('later-write-unsafe') : ok(text);
    const before = propertiesWithout(text);
    const gone = splitFrontmatter(next) === null;
    const after = propertiesWithout(next);
    if (before === null || after === null) return err('later-write-unsafe');
    if (!gone && (before !== after || bodyOf(text) !== bodyOf(next))) return err('later-write-unsafe');
    if (gone && before !== '{}') return err('later-write-unsafe');
    return ok(next);
}
