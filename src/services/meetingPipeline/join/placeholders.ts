/**
 * Which inbox note is the placeholder of which meeting (pure). During a meeting the person makes a quick note, pastes pictures and types a
 * few lines; the recording and its note come later. The two are matched by time alone, from what the metadata cache and the file system
 * already know, so every computer and the phone give the same answer and no file is read.
 *
 * The strongest evidence is the time in the name of a pasted picture: a note that arrives late through a sync service has a new creation
 * time, but its pictures keep their names. A note goes to the one meeting it fits best. It is only ever a suggestion.
 */
import { isoDay } from '../../../utils/smallHelpers';

/** The person's own answer in the note: `true` it waits for its meeting, `false` it belongs to none. */
export const FOR_MEETING_KEY = 'aio-for-meeting';

const MIN = 60_000;
/** Pictures and notes made a little before the recording was started still belong to it. */
export const BEFORE_MS = 10 * MIN;
/** "Shortly after": the person finishes the note once the meeting is over. */
export const AFTER_MS = 60 * MIN;
/** The length taken for a recording whose length is not known here. */
export const UNKNOWN_LENGTH_MS = 120 * MIN;
/** Only recent meetings ask for a note. */
export const RECENT_DAYS = 14;

export interface PlaceholderFile {
    path: string;
    basename: string;
    ctime: number;
    mtime: number;
    frontmatter: Record<string, unknown> | undefined;
    /** Names of the files embedded in the note */
    embeds: readonly string[];
}

export interface RecordedMeeting {
    meetingId: string;
    /** Local day, YYYY-MM-DD */
    day: string;
    /** When the recording started; null when only its day is known */
    start: number | null;
    /** Its length; null when not known */
    lengthMs: number | null;
}

export type Evidence = 'picture' | 'created' | 'changed';
export interface Placeholder { path: string; title: string; meetingId: string; by: Evidence; /** Only the day of the recording is known */ sameDay?: true }

const PASTED = /^Pasted image (\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\b/i;
/** A real local moment, or null: the 45th minute of the 27th hour is no time. */
function moment(y: number, mo: number, d: number, h: number, mi: number, s = 0): number | null {
    const at = new Date(y, mo - 1, d, h, mi, s);
    return at.getFullYear() === y && at.getMonth() === mo - 1 && at.getDate() === d && at.getHours() === h && at.getMinutes() === mi ? at.getTime() : null;
}

/** When Obsidian says a picture was pasted, from its name; null for any other name. */
export function pastedAt(name: string): number | null {
    const m = PASTED.exec(name.slice(name.lastIndexOf('/') + 1));
    return m ? moment(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]) : null;
}

/** The start of a recording from a title or file name that begins with its day and time: "2026-12-22 10-00 Planning", "2026-12-21 08:35:07", "2026-12-21 Recording 08-35". */
export function startIn(name: string, day: string): number | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T_]+(?:Recording )?(\d{2})[-:.](\d{2})(?!\d)/.exec(name.slice(name.lastIndexOf('/') + 1));
    return m && `${m[1]}-${m[2]}-${m[3]}` === day ? moment(+m[1], +m[2], +m[3], +m[4], +m[5]) : null;
}

/** Null: no answer in the note. A value that is neither is no answer. */
export function forMeeting(frontmatter: Record<string, unknown> | undefined): boolean | null {
    const v = frontmatter?.[FOR_MEETING_KEY];
    const said = typeof v === 'string' ? v.trim().toLowerCase() : v;
    return said === true || said === 'true' ? true : said === false || said === 'false' ? false : null;
}

const RANK: Record<Evidence, number> = { picture: 0, created: 1, changed: 2 };
interface Fit { meeting: RecordedMeeting; by: Evidence; /** From the recording: 0 while it ran */ away: number; toStart: number }

export const isRecent = (m: Pick<RecordedMeeting, 'day'>, now: number): boolean => {
    const at = Date.parse(`${m.day}T00:00:00`);
    return Number.isFinite(at) && now - at < RECENT_DAYS * 24 * 60 * MIN;
};

/** The moments that speak for a note, strongest kind first. */
function moments(f: PlaceholderFile): Array<{ by: Evidence; at: number }> {
    const pictures = f.embeds.map(pastedAt).filter((t): t is number => t !== null);
    return [...pictures.map((at) => ({ by: 'picture' as const, at })), ...(f.ctime > 0 ? [{ by: 'created' as const, at: f.ctime }] : []), ...(f.mtime > 0 ? [{ by: 'changed' as const, at: f.mtime }] : [])];
}

function timedFits(f: PlaceholderFile, meetings: readonly RecordedMeeting[]): Fit[] {
    const out: Fit[] = [];
    for (const meeting of meetings) {
        if (meeting.start === null) continue;
        const { start } = meeting;
        const end = start + (meeting.lengthMs ?? UNKNOWN_LENGTH_MS);
        for (const { by, at } of moments(f)) {
            if (at < start - BEFORE_MS || at > end + AFTER_MS) continue;
            // An older note that was only touched during the meeting is not its placeholder.
            if (by === 'changed' && isoDay(new Date(f.ctime > 0 ? f.ctime : at)) < meeting.day) continue;
            out.push({ meeting, by, away: Math.max(0, start - at, at - end), toStart: Math.abs(at - start) });
        }
    }
    return out;
}

/** A recording whose time nobody knows: a note made, or a picture pasted, on that very day. */
const dayFits = (f: PlaceholderFile, meetings: readonly RecordedMeeting[]): Fit[] => meetings
    .filter((m) => m.start === null)
    .flatMap((meeting) => moments(f).filter((x) => x.by !== 'changed' && isoDay(new Date(x.at)) === meeting.day).map(({ by }) => ({ meeting, by, away: 0, toStart: 0 })));

/**
 * The suggested placeholders, each with its one meeting. `files` are notes that may be one at all (`isPlainNote` below and the caller's own
 * folder rules). A note the person said belongs to no meeting is left out; one they marked is suggested when a meeting fits and is held
 * either way (`waitingForMeeting`). A meeting known by its day alone may get a note only when no meeting of known time fits it, and every
 * such meeting of the day is then as likely, so the note is given to the first; the window lets the person choose another.
 */
export function suggestPlaceholders(files: readonly PlaceholderFile[], meetings: readonly RecordedMeeting[], now: number): Placeholder[] {
    const recent = meetings.filter((m) => isRecent(m, now));
    if (recent.length === 0) return [];
    const out: Placeholder[] = [];
    for (const f of files) {
        if (forMeeting(f.frontmatter) === false) continue;
        const timed = timedFits(f, recent);
        const fits = timed.length > 0 ? timed : dayFits(f, recent);
        fits.sort((a, b) => RANK[a.by] - RANK[b.by] || a.away - b.away || a.toStart - b.toStart || a.meeting.meetingId.localeCompare(b.meeting.meetingId));
        const best = fits[0];
        if (best) out.push({ path: f.path, title: f.basename, meetingId: best.meeting.meetingId, by: best.by, ...(best.meeting.start === null ? { sameDay: true as const } : {}) });
    }
    return out.sort((a, b) => RANK[a.by] - RANK[b.by] || a.path.localeCompare(b.path));
}

const OWNED = /^(?:aio-|capture-|plaud-id$|source$)/;
/** Notes a feature or an importer already owns are never a placeholder. `aio-later` and the person's own answer are theirs. */
export const isPlainNote = (frontmatter: Record<string, unknown> | undefined): boolean =>
    Object.keys(frontmatter ?? {}).every((k) => !OWNED.test(k) || k === FOR_MEETING_KEY || k === 'aio-later');
