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
import { mapWithConcurrency } from '../../utils/mapWithConcurrency';
import { readLive } from '../filing/liveText';
import { dayString } from '../filing/laterDate';
import { lineKey, type ActionLine } from '../meetingPipeline/meetingActions';
import { isMeetingNote } from '../meetingPipeline/meetingClaim';
import type { LineStanding } from '../meetingPipeline/meetingActionsService';
import { editMeetingNote, lastOf, membersOf, seriesIndex, seriesNoteAt, type SeriesNote } from './meetingSeries';
import { TAKEN_OFF_KEY, buildOpenListInTurns, readMeetingNote, type OpenList, type OpenRow, type ReadNote, type Standing } from './openPoints';
import { dropMeetingIndex } from './personMeetings';
import { readReport } from './reportItems';
import { weeklyRhythmOn } from './rhythmGate';

const MAX_CHARS = 1_000_000;

/** What is kept of the readings, the ones used last: a few long series, and never much memory */
const KEPT = 200;
const KEPT_CHARS = 8_000_000;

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
        let chars = 0;
        for (const r of kept.values()) chars += r.text.length;
        for (const [oldest, r] of kept) { if (kept.size <= KEPT && chars <= KEPT_CHARS) break; kept.delete(oldest); chars -= r.text.length; }
        return read;
    } catch (e) {
        logger.warn('Rhythm', 'A meeting note of a series could not be read', e);
        return null;
    }
}

/** A series can be years long: a few notes at a time */
const readNotes = (plugin: AIOrganiserPlugin, notes: readonly SeriesNote[]): Promise<Array<ReadNote | null>> => mapWithConcurrency([...notes], 8, (n) => readNote(plugin, n));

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
    // What Google Tasks last said of a task whose approval is still kept; for an older one the record remembers that it was done
    const remote = new Map(plugin.settings.sweepApprovals.flatMap((a) => a.tasks.map((t) => [t.id, t.remoteStatus] as const)));
    const ticked = new Set<string>();
    if ([...lines.values()].some((l) => l.state === 'sent')) {
        const report = await readReport(plugin);
        if (report.state === 'ok') for (const i of report.items) if (i.ticked) ticked.add(i.id);
        if (report.state === 'failed') unknown = true;
    }
    return {
        unknown,
        of: (n, l) => {
            const s = l.blockId ? lines.get(lineKey(n.meetingId, l.blockId)) : undefined;
            if (!s) return null;
            if (s.state === 'dismissed') return 'dismissed';
            const now = remote.get(s.exportId);
            // A project's first step being done is not its result being done: the person takes it off the list themselves.
            if (s.project) return now === 'deleted' ? null : 'sent';
            if (ticked.has(s.exportId) || now === 'completed' || (s.done === true && now !== 'needsAction')) return 'done';
            return now === 'deleted' ? null : 'sent';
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
        const read = await readNotes(plugin, past);
        // Without the last meeting there is no last time to speak of: said so, never an older list under its name
        if (read[0] === null) return err('last-meeting-unreadable');
        const notes = read.filter((n): n is ReadNote => n !== null);
        const standing = await standingOf(plugin, notes);
        return ok(await buildOpenListInTurns(notes, standing.of, {
            unread: past.filter((_, i) => read[i] === null).map((n) => n.title),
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

/** Take several rows off, one edit per note. Rows in a protected folder are left; what could not be written is said, the rest stays done. */
export async function takeAllOff(plugin: AIOrganiserPlugin, rows: readonly OpenRow[]): Promise<Result<void>> {
    const byNote = new Map<string, string[]>();
    for (const r of rows) {
        if (!canTakeOff(plugin, r)) continue;
        const keys = byNote.get(r.from.path) ?? [];
        byNote.set(r.from.path, keys);
        keys.push(r.key, ...r.older.map((o) => o.key));
    }
    let written = 0;
    let failure: string | null = null;
    for (const [path, keys] of byNote) {
        const r = await changeKeys(plugin, path, keys, addListItem);
        if (r.ok) written++; else failure ??= r.error;
    }
    if (written > 0) dropMeetingIndex(plugin);
    if (failure === null) return ok(undefined);
    return err(written > 0 ? 'take-off-unfinished' : failure);
}

/** Put a row back: its keys go from every note of the series that holds them. A note that cannot be read may hold one, so then nothing is written. */
export async function putBack(plugin: AIOrganiserPlugin, row: OpenRow): Promise<Result<void>> {
    const keys = [row.key, ...row.older.map((o) => o.key)];
    const at = seriesNoteAt(plugin, row.from.path);
    if (!at) return err('target-missing');
    const read = await readNotes(plugin, membersOf(seriesIndex(plugin), at));
    if (read.includes(null)) return err('series-note-unreadable');
    const holders = read.flatMap((n) => (n && keys.some((k) => n.takenOff.has(k)) ? [n.ref.path] : []));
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
