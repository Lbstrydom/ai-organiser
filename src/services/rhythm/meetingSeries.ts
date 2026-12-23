/**
 * Which meeting notes belong to one recurring meeting. The person says so and the note keeps it: `aio-same-meeting: <label>` in the note's own
 * properties, so it is wherever the vault is, with or without a sync service. A label is flat (never followed to another note); a note without
 * the property has its own meeting id as its label, `none` means it belongs with no other. A series is the notes with one label.
 *
 * Joining writes the mark to every note of the series that lacks it, so none of them needs another to be found.
 *
 * Nothing here groups by itself: `suggestSeries` only finds the note to ask about. An id that two notes hold is in no series.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { assertWritable, isProtectedPath } from '../../core/protectedPaths';
import { isPeopleFile } from '../../core/peopleFiles';
import { LIST_UNWRITABLE, UNSAFE, replacePropertyChecked } from '../../utils/frontmatterBlock';
import { titleWithoutDay } from '../../utils/dateInTitle';
import { logger } from '../../utils/logger';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { readLive } from '../filing/liveText';
import { isMeetingNote, meetingIdentityOf } from '../meetingPipeline/meetingClaim';
import { ATTENDEES_KEY } from './attendeeLinks';
import { dayOfMeeting, dropMeetingIndex, onMeetingsChanged } from './personMeetings';

export const SAME_MEETING_KEY = 'aio-same-meeting';
const NONE = 'none';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** How far back a meeting may lie to be asked about */
const SUGGEST_DAYS = 100;

export interface SeriesNote {
    path: string; title: string; meetingId: string;
    day: string | null;
    /** The recorded time as the note says it, to order two meetings of one day */
    at: string;
    /** Null: in no series (`none`, a value that is no label, or an id that several notes hold) */
    label: string | null;
    /** The person has answered for this note: it is not asked about again */
    said: boolean;
    /** Several notes hold this meeting's id */
    shared: boolean;
    /** The label the note would have if no other note held its id */
    claims: string | null;
    people: readonly string[];
}

/** The label the property gives: null when it names none, undefined when the note has no such property. */
function labelOf(value: unknown): string | null | undefined {
    if (value === undefined || value === null) return undefined;
    const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return ID.test(v) ? v : null;
}

export function seriesNote(path: string, title: string, frontmatter: Record<string, unknown> | undefined): SeriesNote | null {
    const identity = frontmatter ? meetingIdentityOf(frontmatter) : null;
    if (!frontmatter || identity?.kind !== 'meeting') return null;
    const day = dayOfMeeting(frontmatter, title);
    const own = labelOf(frontmatter[SAME_MEETING_KEY]);
    const raw = frontmatter[ATTENDEES_KEY];
    const recorded = frontmatter.recorded;
    return {
        path, title, meetingId: identity.meetingId, day, at: typeof recorded === 'string' && day !== null && recorded.startsWith(day) ? recorded : day ?? '',
        label: own === undefined ? identity.meetingId : own, said: own !== undefined, shared: false, claims: own === undefined ? identity.meetingId : own,
        people: Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string').map((p) => p.trim()) : [],
    };
}

/** Notes whose id another note holds as well are in no series: which of them is the meeting cannot be told. */
export function withoutShared(notes: readonly SeriesNote[]): SeriesNote[] {
    const count = new Map<string, number>();
    for (const n of notes) count.set(n.meetingId, (count.get(n.meetingId) ?? 0) + 1);
    return notes.map((n) => ((count.get(n.meetingId) ?? 0) > 1 ? { ...n, label: null, shared: true } : n));
}

/** A note that belongs here is held twice, so it is left out: said, because a list without it is not the whole list. */
export const missesShared = (notes: readonly SeriesNote[], note: SeriesNote): boolean =>
    note.claims !== null && notes.some((n) => n.shared !== note.shared && n.claims === note.claims);

const newestFirst = (a: SeriesNote, b: SeriesNote): number => (b.day ?? '').localeCompare(a.day ?? '') || b.at.localeCompare(a.at) || a.path.localeCompare(b.path);

/** The notes of this note's series, itself included, newest first; empty when it is alone. */
export function membersOf(notes: readonly SeriesNote[], note: SeriesNote): SeriesNote[] {
    const all = note.label === null ? [] : notes.filter((n) => n.label === note.label).sort(newestFirst);
    return all.length > 1 ? all : [];
}

/** The meeting "last time" means: the newest one dated today or earlier. */
export const lastOf = (series: readonly SeriesNote[], today: string): SeriesNote | null =>
    [...series].filter((n) => n.day !== null && n.day <= today).sort(newestFirst)[0] ?? null;

/** What a note of the series shows: the list (the last meeting, one still to come, one without a date) or only the way to the last meeting. */
export const roleOf = (note: SeriesNote, last: SeriesNote | null, today: string): 'list' | 'earlier' | null =>
    last === null ? null : note.path === last.path || note.day === null || note.day > today ? 'list' : 'earlier';

/** Words a recorder or a call names a recording with: a title of only these says nothing about the meeting */
const RECORDER_WORDS = new Set(['new', 'recording', 'recordings', 'meeting', 'call', 'audio', 'voice', 'memo', 'note', 'notes', 'untitled', 'am', 'pm']);
function titleWords(n: SeriesNote): string {
    const words = titleWithoutDay(n.title, n.day).toLowerCase().normalize('NFC').replace(/[^\p{L}\p{M}]+/gu, ' ').trim();
    return words.length < 3 || words.split(' ').every((w) => RECORDER_WORDS.has(w)) ? '' : words;
}
const longWords = (title: string): string[] => [...new Set(title.split(' ').filter((w) => w.length >= 4))];
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / 86_400_000;
/** The clock time the note was recorded at, in minutes, as it is written there */
const minutesOf = (n: SeriesNote): number | null => { const m = /T(\d{2}):(\d{2})/.exec(n.at); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
/** The day of the week, 0 for Sunday */
const weekdayOf = (n: SeriesNote): number | null => (n.day === null ? null : new Date(`${n.day}T00:00:00Z`).getUTCDay());

/** Why a meeting is asked about: what the two notes have in common. */
export type SeriesReason =
    | { kind: 'same-title' }
    | { kind: 'title-words'; words: string[] }
    /** `minutes`: the clock time of the earlier meeting */
    | { kind: 'time'; weekday: number; minutes: number }
    | { kind: 'people'; names: string[] };
export interface Suggestion { note: SeriesNote; reasons: SeriesReason[] }

const TIME_APART = 15;
export function sameTime(a: SeriesNote, b: SeriesNote): boolean {
    const [x, y] = [minutesOf(a), minutesOf(b)];
    return x !== null && y !== null && weekdayOf(a) === weekdayOf(b) && Math.abs(x - y) <= TIME_APART;
}
function titleReason(note: SeriesNote, other: SeriesNote): SeriesReason | null {
    const [a, b] = [titleWords(note), titleWords(other)];
    if (a === '' || b === '') return null;
    if (a === b) return { kind: 'same-title' };
    const [x, y] = [longWords(a), longWords(b)];
    const words = x.filter((w) => y.includes(w));
    return words.length >= 2 && words.length * 2 >= Math.min(x.length, y.length) ? { kind: 'title-words', words } : null;
}
/** A person as the note names them: a link's shown name, without its folder */
const nameOf = (link: string): string => link.replace(/^\[\[|\]\]$/g, '').split('|').pop()!.split('/').pop()!.trim();
function peopleReason(note: SeriesNote, other: SeriesNote): SeriesReason | null {
    const theirs = new Set(other.people.map((p) => p.toLowerCase()));
    const shared = note.people.filter((p) => theirs.has(p.toLowerCase()));
    return shared.length > 0 && shared.length * 2 >= Math.min(note.people.length, other.people.length) ? { kind: 'people', names: shared.map(nameOf) } : null;
}

/**
 * The earlier meeting to ask about, with the reasons, or null. Only a note the person has not answered for and that stands alone is asked about.
 * A single earlier note needs the same title or two of three signals: title words, weekday and time, people. A series of two or more notes that
 * the person confirmed needs one: its usual time is a time two of its notes share. Nothing older than `SUGGEST_DAYS` is asked about.
 */
export function suggestSeries(note: SeriesNote, notes: readonly SeriesNote[]): Suggestion | null {
    // A note that carries only its own id is alone again (the others left): it may be asked about
    if ((note.said && note.label !== note.meetingId) || note.shared || note.day === null || membersOf(notes, note).length > 0) return null;
    const groups = new Map<string, SeriesNote[]>();
    for (const n of notes) {
        if (n.path === note.path || n.label === null) continue;
        const group = groups.get(n.label);
        if (group) group.push(n); else groups.set(n.label, [n]);
    }
    const found: Suggestion[] = [];
    for (const group of groups.values()) {
        const earlier = group.filter((n) => n.day !== null && n.day < (note.day as string)).sort(newestFirst);
        const newest = earlier[0];
        if (!newest || dayNumber(note.day) - dayNumber(newest.day as string) > SUGGEST_DAYS) continue;
        const known = group.length > 1;
        const titles = earlier.map((n) => titleReason(note, n));
        const atTime = earlier.filter((n) => sameTime(n, note));
        const reasons = [
            titles.find((r) => r?.kind === 'same-title') ?? titles.find((r) => r !== null) ?? null,
            atTime.length >= (known ? 2 : 1) ? { kind: 'time' as const, weekday: weekdayOf(note) as number, minutes: minutesOf(atTime[0]) as number } : null,
            earlier.map((n) => peopleReason(note, n)).find((r) => r !== null) ?? null,
        ].filter((r): r is SeriesReason => r !== null);
        if (reasons.length >= (known || reasons[0]?.kind === 'same-title' ? 1 : 2)) found.push({ note: newest, reasons });
    }
    const exact = (s: Suggestion): number => Number(s.reasons[0].kind === 'same-title');
    found.sort((a, b) => exact(b) - exact(a) || b.reasons.length - a.reasons.length || newestFirst(a.note, b.note));
    return found[0] ?? null;
}

// ---- the index -----------------------------------------------------------------------------------------------------------------------

/** `written`: the label written last and every value the cache may still show from before it. `edits`: one note at a time. `answers`: one Yes or No at a time, each planned from what the one before it wrote. */
interface State { notes: SeriesNote[] | null; written: Map<string, { value: string; before: readonly unknown[]; at: number }>; edits: Promise<unknown>; answers: Promise<unknown> }
const states = new WeakMap<object, State>();
/** An open editor saves about two seconds after a change, and the metadata cache follows: until the cache says something new, what was written here counts. */
const WRITTEN_MS = 15_000;

function stateOf(plugin: AIOrganiserPlugin): State {
    let s = states.get(plugin);
    if (s) return s;
    s = { notes: null, written: new Map(), edits: Promise.resolve(), answers: Promise.resolve() };
    const st = s;
    states.set(plugin, st);
    plugin.register(onMeetingsChanged(plugin, () => { st.notes = null; }));
    return st;
}

function inTurn<T>(plugin: AIOrganiserPlugin, line: 'edits' | 'answers', run: () => Promise<T>): Promise<T> {
    const s = stateOf(plugin);
    const next = s[line].then(run, run);
    s[line] = next.catch(() => undefined);
    return next;
}

/** Every meeting note of the vault, from the metadata cache (no note is read). */
export function seriesIndex(plugin: AIOrganiserPlugin): readonly SeriesNote[] {
    const s = stateOf(plugin);
    if (s.notes) return s.notes;
    const { vault, metadataCache } = plugin.app;
    const found: SeriesNote[] = [];
    for (const f of vault.getMarkdownFiles()) {
        if (isPeopleFile(f.path)) continue;
        const fm = metadataCache.getFileCache(f)?.frontmatter as Record<string, unknown> | undefined;
        if (fm?.['aio-meeting-id'] === undefined) continue;
        const mine = s.written.get(f.path);
        if (mine && (!mine.before.includes(fm[SAME_MEETING_KEY]) || Date.now() - mine.at > WRITTEN_MS)) s.written.delete(f.path);
        const n = seriesNote(f.path, f.basename, mine && s.written.has(f.path) ? { ...fm, [SAME_MEETING_KEY]: mine.value } : fm);
        if (n) found.push(n);
    }
    s.notes = withoutShared(found);
    return s.notes;
}

export const seriesNoteAt = (plugin: AIOrganiserPlugin, path: string): SeriesNote | null => seriesIndex(plugin).find((n) => n.path === path) ?? null;

// ---- the writes ----------------------------------------------------------------------------------------------------------------------

/**
 * The one way this feature changes a meeting note: its own property, in one edit of the note's current text. Refused in a protected folder and
 * when the note is not (or no longer) the meeting it was shown as. Edits run one after another.
 */
export function editMeetingNote(plugin: AIOrganiserPlugin, path: string, meetingId: string, change: (text: string) => Result<string>): Promise<Result<void>> {
    const run = async (): Promise<Result<void>> => {
        const file = plugin.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) return err('target-missing');
        const guard = assertWritable(plugin.settings, 'modify', file.path);
        if (!guard.ok) return err(guard.error);
        let failure: string | null = null;
        try {
            const baseline = await readLive(plugin, file);
            const done = await applyNoteEdit(plugin, {
                kind: 'composite', filePath: file.path, baseline,
                recompute: (current) => {
                    const next = isMeetingNote(current)?.meetingId === meetingId ? change(current) : err<string>('target-missing');
                    if (!next.ok) { failure = next.error; return err(next.error); }
                    return ok({ content: next.value });
                },
            }, { review: false });
            if (done.ok) return ok(undefined);
            const why = failure ?? done.error;
            return err(why === UNSAFE || why === LIST_UNWRITABLE ? 'meeting-property-unwritable' : why);
        } catch (e) {
            logger.warn('Rhythm', 'A meeting note could not be changed', e);
            return err('write-failed');
        }
    };
    return inTurn(plugin, 'edits', run);
}

export interface LabelEdit { note: SeriesNote; label: string }

/**
 * The edits that put two notes in one series: every note of both ends up with one label. The side with one note moves when there is one; when
 * a note to change is in a protected folder the other side moves, and with one on both sides nothing is written. The chosen note itself is
 * changed last, so pressing again after a failure finishes the rest. A note whose own id is the label gets the mark as well, unless it is in a
 * protected folder: it is of the series without it.
 */
export function planJoin(notes: readonly SeriesNote[], a: SeriesNote, b: SeriesNote, isProtected: (path: string) => boolean, newId: () => string): Result<LabelEdit[]> {
    if (a.shared || b.shared) return err('same-meeting-shared-id');
    if (a.path === b.path) return ok([]);
    const marked = (edits: LabelEdit[], label: string): Result<LabelEdit[]> => ok([
        ...notes.filter((n) => n.label === label && !n.said && !isProtected(n.path) && !edits.some((e) => e.note.path === n.path)).map((note) => ({ note, label })),
        ...edits,
    ]);
    if (a.label !== null && a.label === b.label) return marked([], a.label);
    const to = (targets: readonly SeriesNote[], label: string): LabelEdit[] | null => (targets.some((n) => isProtected(n.path)) ? null : targets.map((note) => ({ note, label })));
    if (a.label === null || b.label === null) {
        const label = a.label ?? b.label ?? newId();
        const edits = to([a, b].filter((n) => n.label === null), label);
        return edits ? marked(edits, label) : err('protected-path');
    }
    const side = (n: SeriesNote): SeriesNote[] => [...notes.filter((m) => m.label === n.label && m.path !== n.path).sort(newestFirst).reverse(), n];
    const [sa, sb] = [side(a), side(b)];
    const later = to(sb, a.label);
    const earlier = to(sa, b.label);
    const edits = sa.length === 1 && sb.length > 1 ? earlier ?? later : later ?? earlier;
    return edits ? marked(edits, edits[0].label) : err('protected-path');
}

async function writeLabel(plugin: AIOrganiserPlugin, note: SeriesNote, label: string): Promise<Result<void>> {
    const file = plugin.app.vault.getAbstractFileByPath(note.path);
    const was: unknown = file instanceof TFile ? (plugin.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined)?.[SAME_MEETING_KEY] : undefined;
    const done = await editMeetingNote(plugin, note.path, note.meetingId, (text) => replacePropertyChecked(text, SAME_MEETING_KEY, [`${SAME_MEETING_KEY}: ${label}`]));
    if (done.ok) {
        const { written } = stateOf(plugin);
        const last = written.get(note.path);
        written.set(note.path, { value: label, before: [was, ...(last ? [...last.before, last.value] : [])].filter((v) => v !== label), at: Date.now() });
    }
    return done;
}

/** Put two notes in one series, as the person chose. */
export const joinSeries = (plugin: AIOrganiserPlugin, earlierPath: string, laterPath: string): Promise<Result<void>> => inTurn(plugin, 'answers', () => join(plugin, earlierPath, laterPath));

async function join(plugin: AIOrganiserPlugin, earlierPath: string, laterPath: string): Promise<Result<void>> {
    const notes = seriesIndex(plugin);
    const a = notes.find((n) => n.path === earlierPath);
    const b = notes.find((n) => n.path === laterPath);
    if (!a || !b) return err('target-missing');
    const plan = planJoin(notes, a, b, (p) => isProtectedPath(plugin.settings, p), () => crypto.randomUUID());
    if (!plan.ok) return err(plan.error);
    let done = 0;
    let failure: string | null = null;
    for (const e of plan.value) {
        const r = await writeLabel(plugin, e.note, e.label);
        if (!r.ok) { failure = r.error; break; }
        done++;
    }
    if (done > 0) dropMeetingIndex(plugin);
    if (failure === null) return ok(undefined);
    return err(done > 0 ? 'same-meeting-unfinished' : failure);
}

/** This note belongs with no other, as the person said. The others keep their label. */
export const leaveSeries = (plugin: AIOrganiserPlugin, path: string): Promise<Result<void>> => inTurn(plugin, 'answers', () => leave(plugin, path));

async function leave(plugin: AIOrganiserPlugin, path: string): Promise<Result<void>> {
    const note = seriesNoteAt(plugin, path);
    if (!note) return err('target-missing');
    if (note.shared) return err('same-meeting-shared-id');
    const done = await writeLabel(plugin, note, NONE);
    if (done.ok) dropMeetingIndex(plugin);
    return done;
}
