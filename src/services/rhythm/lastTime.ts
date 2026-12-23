/**
 * "Open from last time": reads the last meeting of a series and the ones before it, and keeps what the person took off the list. Reading writes
 * nothing. Taking a row off writes its key to the property `aio-taken-off` of the note the row stands in, so it is off on every computer.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { isProtectedPath } from '../../core/protectedPaths';
import { addListItem, removeListItem } from '../../utils/frontmatterBlock';
import { logger } from '../../utils/logger';
import { readLive } from '../filing/liveText';
import { dayString } from '../filing/laterDate';
import { lineKey, type ActionLine } from '../meetingPipeline/meetingActions';
import { isMeetingNote } from '../meetingPipeline/meetingClaim';
import type { LineStanding } from '../meetingPipeline/meetingActionsService';
import { editMeetingNote, lastOf, membersOf, seriesIndex, seriesNoteAt, type SeriesNote } from './meetingSeries';
import { TAKEN_OFF_KEY, buildOpenList, readMeetingNote, type OpenList, type OpenRow, type ReadNote, type Standing } from './openPoints';
import { dropMeetingIndex } from './personMeetings';
import { readReport } from './reportItems';
import { weeklyRhythmOn } from './rhythmGate';

/** The notes before the last meeting that are read */
const EARLIER_READ = 10;
const MAX_CHARS = 1_000_000;

/** How many readings are kept: a few series, the ones used last */
const KEPT = 40;

/** One note's reading, kept while its text is the same */
const readings = new WeakMap<object, Map<string, { text: string; read: ReadNote }>>();

async function readNote(plugin: AIOrganiserPlugin, note: SeriesNote): Promise<ReadNote | null> {
    const file = plugin.app.vault.getAbstractFileByPath(note.path);
    if (!(file instanceof TFile) || file.stat.size > MAX_CHARS) return null;
    try {
        const text = await readLive(plugin, file);
        if (isMeetingNote(text)?.meetingId !== note.meetingId) return null;
        const kept = readings.get(plugin) ?? new Map<string, { text: string; read: ReadNote }>();
        readings.set(plugin, kept);
        const held = kept.get(note.path);
        kept.delete(note.path);
        if (held && held.text === text && held.read.ref.day === note.day && held.read.ref.title === note.title) { kept.set(note.path, held); return held.read; }
        const read = await readMeetingNote({ path: note.path, title: note.title, day: note.day ?? '' }, note.meetingId, text);
        kept.set(note.path, { text, read });
        for (const oldest of kept.keys()) { if (kept.size <= KEPT) break; kept.delete(oldest); }
        return read;
    } catch (e) {
        logger.warn('Rhythm', 'A meeting note of a series could not be read', e);
        return null;
    }
}

/** Which actions are done elsewhere or dismissed. A source that cannot be read leaves its actions on the list. */
async function standingOf(plugin: AIOrganiserPlugin, notes: readonly ReadNote[]): Promise<{ of: (n: ReadNote, l: ActionLine) => Standing | null; unknown: boolean }> {
    const service = plugin.plaudImport?.actions;
    let lines = new Map<string, LineStanding>();
    let unknown = false;
    if (service) {
        const r = await service.standings(notes.map((n) => {
            const uses = new Map<string | undefined, number>();
            for (const a of n.actions) uses.set(a.line.blockId, (uses.get(a.line.blockId) ?? 0) + 1);
            // An id on two lines says of neither which one was decided on
            return { meetingId: n.meetingId, lines: n.actions.map((a) => a.line).filter((l) => uses.get(l.blockId) === 1) };
        }));
        if (r.ok) lines = r.value; else unknown = true;
    }
    const done = new Set(plugin.settings.sweepApprovals.flatMap((a) => a.tasks.filter((t) => t.remoteStatus === 'completed').map((t) => t.id)));
    const gone = new Set(plugin.settings.sweepApprovals.flatMap((a) => a.tasks.filter((t) => t.remoteStatus === 'deleted').map((t) => t.id)));
    if ([...lines.values()].some((l) => l.state === 'sent')) {
        const report = await readReport(plugin);
        if (report.state === 'ok') for (const i of report.items) if (i.ticked) done.add(i.id);
    }
    return {
        unknown,
        of: (n, l) => {
            const s = l.blockId ? lines.get(lineKey(n.meetingId, l.blockId)) : undefined;
            if (!s) return null;
            if (s.state === 'dismissed') return 'dismissed';
            return done.has(s.exportId) ? 'done' : gone.has(s.exportId) ? null : 'sent';
        },
    };
}

/** The list of the series this note is in; `ok(null)` when it is in none, or no meeting of it has been yet. */
export async function openFromLastTime(plugin: AIOrganiserPlugin, path: string, now = Date.now()): Promise<Result<OpenList | null>> {
    if (!weeklyRhythmOn(plugin.settings)) return ok(null);
    try {
        const note = seriesNoteAt(plugin, path);
        const today = dayString(new Date(now));
        const past = note ? membersOf(seriesIndex(plugin), note).filter((n) => n.day !== null && n.day <= today) : [];
        if (past.length === 0) return ok(null);
        const wanted = past.slice(0, EARLIER_READ + 1);
        const read = await Promise.all(wanted.map((n) => readNote(plugin, n)));
        // Without the last meeting there is no last time to speak of: said so, never an older list under its name
        if (read[0] === null) return err('last-meeting-unreadable');
        const notes = read.filter((n): n is ReadNote => n !== null);
        const standing = await standingOf(plugin, notes);
        return ok(buildOpenList(notes, standing.of, {
            unread: wanted.filter((_, i) => read[i] === null).map((n) => n.title),
            ...(past.length > wanted.length ? { since: wanted[wanted.length - 1].day as string } : {}),
            decisionsUnknown: standing.unknown,
        }));
    } catch (e) {
        logger.warn('Rhythm', 'What is open from last time could not be read', e);
        return err('last-meeting-unreadable');
    }
}

/** The last meeting of the series this note is in, from the metadata cache alone; null when there is none. */
export function lastMeetingFor(plugin: AIOrganiserPlugin, path: string, today: string): SeriesNote | null {
    if (!weeklyRhythmOn(plugin.settings)) return null;
    const note = seriesNoteAt(plugin, path);
    return note ? lastOf(membersOf(seriesIndex(plugin), note), today) : null;
}

export const canTakeOff = (plugin: AIOrganiserPlugin, row: OpenRow): boolean => !isProtectedPath(plugin.settings, row.from.path);

async function changeKeys(plugin: AIOrganiserPlugin, path: string, keys: readonly string[], change: typeof addListItem): Promise<Result<void>> {
    const note = seriesNoteAt(plugin, path);
    if (!note) return err('target-missing');
    return editMeetingNote(plugin, path, note.meetingId, (text) => {
        let next = ok(text);
        for (const k of keys) { if (!next.ok) return next; next = change(next.value, TAKEN_OFF_KEY, k); }
        return next;
    });
}

/** Take a row off the list, with the older rows drawn under it: one edit of the note it stands in. */
export async function takeOff(plugin: AIOrganiserPlugin, row: OpenRow): Promise<Result<void>> {
    const done = await changeKeys(plugin, row.from.path, [row.key, ...row.older.map((o) => o.key)], addListItem);
    if (done.ok) dropMeetingIndex(plugin);
    return done;
}

/** Put a row back: its keys go from every note of the series that holds them. A note that cannot be read may hold one, so then nothing is written. */
export async function putBack(plugin: AIOrganiserPlugin, row: OpenRow): Promise<Result<void>> {
    const keys = [row.key, ...row.older.map((o) => o.key)];
    const at = seriesNoteAt(plugin, row.from.path);
    if (!at) return err('target-missing');
    const holders: string[] = [];
    for (const n of membersOf(seriesIndex(plugin), at)) {
        const held = await readNote(plugin, n);
        if (!held) return err('series-note-unreadable');
        if (keys.some((k) => held.takenOff.has(k))) holders.push(n.path);
    }
    let result: Result<void> = ok(undefined);
    let changed = false;
    for (const holder of holders) {
        result = await changeKeys(plugin, holder, keys, removeListItem);
        if (!result.ok) break;
        changed = true;
    }
    if (changed) dropMeetingIndex(plugin);
    return result;
}
