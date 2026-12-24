/**
 * Which inbox note is the placeholder of which meeting (pure). During a meeting the person makes a quick note, pastes pictures and types a
 * few lines; the recording and its note come later. The two are matched by time alone, from what the metadata cache and the file system
 * already know, so every computer and the phone give the same answer and no file is read.
 *
 * The strongest evidence is the time in the name of a picture or a handwritten page: a note that arrives late through a sync service has a
 * new creation time, but its files keep their names. Then the time between the note's beginning and its last change that lies in a call. A
 * note goes to the one meeting it fits best. It is only ever a suggestion; `sure` says that nothing points to another call.
 */
import { isoDay } from '../../../utils/smallHelpers';
import { sketchStart, writtenOn } from '../../sketch/sketchPage';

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

/** Calls that follow each other: a note begun this long before one is for that one, and one finished this long after a call was made in it. */
const BETWEEN_MS = 5 * MIN;

export type Evidence = 'picture' | 'page' | 'created' | 'changed' | 'returned';
export interface Placeholder {
    path: string; title: string; meetingId: string; by: Evidence;
    /** Only the day of the recording is known */
    sameDay?: true;
    /** Every time there is points to this meeting and to no other */
    sure?: true;
    /** Its files were made during two calls: whose it is, only the person can say */
    twoCalls?: true;
}

/** Names with the local time in them: pasted into Obsidian, screenshots of Windows, macOS and Android, photos of a phone. */
const STAMPED = /^(?:Pasted image |Screenshot[ _]|IMG_|(?=\d{8}_\d{6}))(\d{4})-?(\d{2})-?(\d{2})(?: at |[ _-])?(\d{1,2})[.:]?(\d{2})[.:]?(\d{2})(?!\d)(?:\s*([AP])M)?/i;
/** A real local moment, or null: the 45th minute of the 27th hour is no time. */
function moment(y: number, mo: number, d: number, h: number, mi: number, s = 0): number | null {
    const at = new Date(y, mo - 1, d, h, mi, s);
    return at.getFullYear() === y && at.getMonth() === mo - 1 && at.getDate() === d && at.getHours() === h && at.getMinutes() === mi ? at.getTime() : null;
}

/** When a picture was made or pasted, or a handwritten page begun, from its name; null for any other name. */
export function madeAt(name: string): number | null {
    const m = STAMPED.exec(name.slice(name.lastIndexOf('/') + 1));
    if (!m) return sketchStart(name);
    const h = m[7] === undefined ? +m[4] : (+m[4] % 12) + (m[7].toUpperCase() === 'P' ? 12 : 0);
    return moment(+m[1], +m[2], +m[3], h, +m[5], +m[6]);
}

/** The times a file's name tells of. A picture that was written on has two: when the picture was made, and when the writing began. */
export function timesIn(name: string): number[] {
    const copy = writtenOn(name);
    return (copy ? [madeAt(copy.original), copy.start] : [madeAt(name)]).filter((at): at is number => at !== null);
}

/** The time in the name of a note that was begun with "Start a meeting note" */
export const MEETING_NOTE = /^Meeting (\d{4})-(\d{2})-(\d{2}) (\d{2})-(\d{2})(?!\d)/;
function begunIn(basename: string): number | null {
    const m = MEETING_NOTE.exec(basename);
    return m && moment(+m[1], +m[2], +m[3], +m[4], +m[5]);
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

const RANK: Record<Evidence, number> = { returned: 0, picture: 0, page: 0, created: 1, changed: 2 };

export const isRecent = (m: Pick<RecordedMeeting, 'day'>, now: number): boolean => {
    const at = Date.parse(`${m.day}T00:00:00`);
    return Number.isFinite(at) && now - at < RECENT_DAYS * 24 * 60 * MIN;
};

interface Call { meeting: RecordedMeeting; start: number; end: number }

/** The calls whose start is known. One of unknown length ends at the latest where the next one starts. */
function callsOf(meetings: readonly RecordedMeeting[]): Call[] {
    const timed = meetings.flatMap((meeting) => (meeting.start === null ? [] : [{ meeting, start: meeting.start }]));
    return timed.map(({ meeting, start }) => {
        const next = Math.min(...timed.map((c) => c.start).filter((t) => t > start));
        return { meeting, start, end: meeting.lengthMs === null ? Math.min(start + UNKNOWN_LENGTH_MS, next) : start + meeting.lengthMs };
    });
}

const away = (c: Call, at: number): number => Math.max(0, c.start - at, at - c.end);
const reaches = (c: Call, at: number): boolean => at >= c.start - BEFORE_MS && at <= c.end + AFTER_MS;
/** The one call a moment belongs to: the one that ran, else the nearest. */
const callAt = (calls: readonly Call[], at: number): Call | undefined =>
    calls.filter((c) => reaches(c, at)).sort((a, b) => away(a, at) - away(b, at) || Math.abs(a.start - at) - Math.abs(b.start - at) || a.meeting.meetingId.localeCompare(b.meeting.meetingId))[0];
/** Whether that is beyond doubt: no other call is within a few minutes of it. */
function clearly(calls: readonly Call[], at: number): boolean {
    const near = calls.filter((c) => away(c, at) <= BETWEEN_MS).length;
    return near === 1 || (near === 0 && calls.filter((c) => reaches(c, at)).length === 1);
}

interface Times { stamps: number[]; page: boolean; /** Null: the file came later than its words, so when it was begun is not known */ begun: number | null; changed: number | null }
function timesOf(f: PlaceholderFile, calls: readonly Call[]): Times {
    const made = f.embeds.flatMap((name) => {
        const times = timesIn(name);
        // Of two times, those that lie at a call: a slide of last week written on today, or a slide of today written on in the evening
        const at = times.length > 1 ? times.filter((t) => calls.some((c) => reaches(c, t))) : times;
        return (at.length > 0 ? at : times.slice(0, 1)).map((t) => ({ at: t, page: sketchStart(name) !== null }));
    });
    const changed = f.mtime > 0 ? f.mtime : null;
    // A sync service that keeps the time of the last change makes the file after it; one that keeps no time makes it after the pictures in it
    const arrived = (changed !== null && f.ctime > changed) || made.some((m) => m.at < f.ctime - BETWEEN_MS);
    const named = begunIn(f.basename);
    return { stamps: made.map((m) => m.at), page: made.length > 0 && made.every((m) => m.page), begun: named !== null ? named : f.ctime > 0 && !arrived ? f.ctime : null, changed };
}

interface Fit { meeting: RecordedMeeting; by: Evidence; sure: boolean; twoCalls: boolean }

function timedFit(f: PlaceholderFile, calls: readonly Call[]): Fit | null {
    const { stamps, page, begun, changed } = timesOf(f, calls);
    // An older note that was only touched during a meeting is not its placeholder
    const mine = calls.filter((c) => f.ctime <= 0 || f.ctime > (changed ?? 0) || isoDay(new Date(f.ctime)) >= c.meeting.day);
    // Begun just before a call: for that call, also while the one before it still runs
    const from = begun === null ? null : mine.find((c) => begun < c.start && begun >= c.start - BETWEEN_MS)?.start ?? begun;
    const one = from !== null ? callAt(mine, from) : undefined;
    // Begun long before any call: that it was open during one says nothing
    const during = (c: Call): number => (from === null || changed === null || !one ? 0 : Math.max(0, Math.min(changed, c.end) - Math.max(from, c.start)));
    const owners = stamps.map((at) => callAt(calls, at));
    const longest = [...mine].sort((a, b) => during(b) - during(a))[0];
    const last = changed !== null ? callAt(mine, changed) : undefined;
    const ranked = calls.map((c) => ({ c, stamps: owners.filter((o) => o === c).length, during: mine.includes(c) ? during(c) : 0 })).filter((x) => x.stamps > 0)
        .sort((a, b) => b.stamps - a.stamps || b.during - a.during || a.c.start - b.c.start);
    const best = ranked[0]?.c ?? (longest && during(longest) > 0 ? longest : one ?? last);
    if (!best) return null;
    const by: Evidence = ranked.length > 0 ? page ? 'page' : 'picture' : during(best) > 0 || one === best ? 'created' : 'changed';
    // More than a few minutes in another call is time that points there
    const elsewhere = mine.some((c) => c !== best && during(c) > BETWEEN_MS);
    const clear = stamps.filter((at) => clearly(calls, at)).map((at) => callAt(calls, at));
    const byStamps = stamps.length > 0 && clear.length === stamps.length && clear.every((o) => o === best) && !elsewhere;
    const byTime = stamps.length === 0 && during(best) >= MIN && !elsewhere && last !== undefined && (last === best || (changed ?? 0) - best.end <= BETWEEN_MS);
    return { meeting: best.meeting, by, sure: byStamps || byTime, twoCalls: new Set(clear).size > 1 };
}

/** A recording whose time nobody knows: a note made, or a picture pasted, on that very day. */
function dayFit(f: PlaceholderFile, meetings: readonly RecordedMeeting[]): Fit | null {
    const { stamps, page, begun } = timesOf(f, []);
    const of = (at: number): RecordedMeeting | undefined => meetings.filter((m) => m.start === null && m.day === isoDay(new Date(at))).sort((a, b) => a.meetingId.localeCompare(b.meetingId))[0];
    const stamped = stamps.map(of).find((m) => m !== undefined);
    const made = stamped ?? (begun === null ? undefined : of(begun));
    return made ? { meeting: made, by: stamped ? page ? 'page' : 'picture' : 'created', sure: false, twoCalls: false } : null;
}

/** The meeting a file of this name was made in: the call by the first of its times that one reaches, else the only one of that day whose time nobody knows. */
export function meetingAt(name: string, meetings: readonly RecordedMeeting[], now: number): string | null {
    const recent = meetings.filter((m) => isRecent(m, now));
    const calls = callsOf(recent);
    const times = timesIn(name);
    const call = times.map((at) => callAt(calls, at)).find((c) => c !== undefined);
    if (call) return call.meeting.meetingId;
    const days = times.map((at) => isoDay(new Date(at)));
    const untimed = recent.filter((m) => m.start === null && days.includes(m.day));
    return untimed.length === 1 ? untimed[0].meetingId : null;
}

/**
 * The suggested placeholders, each with its one meeting. `files` are notes that may be one at all (`isPlainNote` below and the caller's own
 * folder rules). A note the person said belongs to no meeting is left out; one they marked is suggested when a meeting fits and is held
 * either way (`waitingForMeeting`). A meeting known by its day alone may get a note only when no meeting of known time fits it, and every
 * such meeting of the day is then as likely, so the note is given to the first; the window lets the person choose another.
 */
export function suggestPlaceholders(files: readonly PlaceholderFile[], meetings: readonly RecordedMeeting[], now: number): Placeholder[] {
    const recent = meetings.filter((m) => isRecent(m, now));
    if (recent.length === 0) return [];
    const calls = callsOf(recent);
    const out: Placeholder[] = [];
    for (const f of files) {
        if (forMeeting(f.frontmatter) === false) continue;
        const best = timedFit(f, calls) ?? dayFit(f, recent);
        if (best) out.push({
            path: f.path, title: f.basename, meetingId: best.meeting.meetingId, by: best.by,
            ...(best.meeting.start === null ? { sameDay: true as const } : {}), ...(best.sure ? { sure: true as const } : {}), ...(best.twoCalls ? { twoCalls: true as const } : {}),
        });
    }
    return out.sort((a, b) => RANK[a.by] - RANK[b.by] || a.path.localeCompare(b.path));
}

const OWNED = /^(?:aio-|capture-|plaud-id$|source$)/;
/** Notes a feature or an importer already owns are never a placeholder. `aio-later` and the person's own answer are theirs. */
export const isPlainNote = (frontmatter: Record<string, unknown> | undefined): boolean =>
    Object.keys(frontmatter ?? {}).every((k) => !OWNED.test(k) || k === FOR_MEETING_KEY || k === 'aio-later');
