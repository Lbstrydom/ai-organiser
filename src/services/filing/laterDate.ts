/**
 * `aio-later`: the one place that knows what the property means. A note carries one calendar day, written `YYYY-MM-DD` in the computer's own
 * time zone; from the start of that day the note is due again. Anything else in the property (an unreadable date) counts as due, so a
 * note is never hidden by a typo. The writing and the removal are plain text edits of one frontmatter line, run through `applyNoteEdit`
 * by the callers, so every other byte of the note stays.
 */
import { Result, ok, err } from '../../core/result';
import { insertFrontmatterKeys, replaceFrontmatterScalar } from '../../utils/frontmatterKeys';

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

/** The note with `aio-later` set to `day`: the line replaced when there is one, added when there is none. */
export function setLaterText(text: string, day: string): Result<string> {
    const inserted = insertFrontmatterKeys(text, [[LATER_KEY, day]]);
    if (inserted.ok) return ok(inserted.value.text);
    if (inserted.error !== 'frontmatter-key-exists') return err(inserted.error);
    return replaceFrontmatterScalar(text, LATER_KEY, () => true, day);
}

/** The note without its `aio-later` property (the frontmatter only): the key line, quoted or not, and any indented or list lines that belong to it. */
export function removeLaterText(text: string): string {
    const eol = EOL(text);
    if (!text.startsWith(`---${eol}`)) return text;
    const close = text.indexOf(`${eol}---`, 3 + eol.length);
    if (close === -1) return text;
    const head = text.slice(0, close + eol.length);
    const kept: string[] = [];
    let skipping = false;
    for (const line of head.split(eol)) {
        if (/^["']?aio-later["']?\s*:/.test(line)) { skipping = true; continue; }
        if (skipping && (/^[ \t]/.test(line) || /^-(\s|$)/.test(line) || line.trim() === '')) continue;
        skipping = false;
        kept.push(line);
    }
    const out = kept.join(eol);
    return out === head ? text : out + text.slice(close + eol.length);
}
