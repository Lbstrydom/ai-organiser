/**
 * The pure half of "What's waiting for me": which rows exist for meetings and recordings, the one snapshot shape that both the page
 * and the status item draw, and how rows are drawn a page at a time. No Obsidian, no file read: the caller hands in what the
 * metadata cache and the owners already know.
 */
import type { InboxCounts } from './inboxStrip';
import { startsWithDate } from '../../utils/dateInTitle';
import type { MissingRow, NamesRow, NamesState } from '../meetingPipeline/people/meetingNamesService';
import { meetingIdentityOf } from '../meetingPipeline/meetingClaim';
import { actionsToReview } from '../meetingPipeline/reviewModel';
import { plural } from '../../utils/plural';
import type { MeetingPlaceholders } from '../meetingPipeline/join/meetingHold';
import type { Placeholder } from '../meetingPipeline/join/placeholders';
import type { ProcessGroup, ProcessGroupResult, ProcessItem } from './processProjection';

/** Rows drawn per group before "Show more". */
export const WAITING_PAGE_SIZE = 50;

export interface MeetingNote {
    path: string;
    meetingId: string;
    /** Day or timestamp text, sortable; empty when unknown */
    recorded: string;
    title: string;
    /** `aio-actions: pending` */
    actionsPending: boolean;
}

export interface MeetingItemsInput {
    notes: readonly MeetingNote[];
    /** Filing on: a meeting in an inbox folder can be filed (its main step once nothing else waits, a second button while actions wait) */
    filing?: { on: boolean; inInbox: (path: string) => boolean };
    names: readonly NamesRow[];
    /** Meetings whose speakers have no name yet, also filed or finished ones; `transcriptPath` for one whose note is gone */
    missing?: ReadonlyArray<MissingRow & { transcriptPath?: string | null }>;
    /** Meetings whose note is gone: whether one can be made from the transcript here (`making`: it is being made) */
    gone?: ReadonlyMap<string, { make: 'deleted' | 'none' | 'making' | 'elsewhere'; title: string; recorded: string; transcriptPath: string | null }>;
    /** Finished notes that still have speaker labels */
    stale?: ReadonlyArray<{ meetingId: string; title: string; recorded: string; notePath: string }>;
    text: { states: Readonly<Record<NamesState, string>>; actionsWaiting: string; sharedId: string; unnamed?: string; noNote?: string; noteDeleted?: string; noteElsewhere?: string; noteMaking?: string; noTranscript?: string; labelsLeft?: string };
}

/** A transcript's name as a meeting's title: the date once, no "(transcript)". */
export function meetingTitle(title: string): string {
    return title.replace(/\s*\(transcript\)$/i, '').replace(/^(\d{4}-\d{2}-\d{2})\s+\1/, '$1');
}

/**
 * One row per meeting or voice note. Main step by state: names first, then the actions review. A meeting that has neither is not
 * listed. Two notes that claim one id are shown as two rows, each with Open only.
 */
export function meetingItems(input: MeetingItemsInput): ProcessItem[] {
    const byId = new Map<string, MeetingNote[]>();
    for (const n of input.notes) {
        const bucket = byId.get(n.meetingId);
        if (bucket) bucket.push(n); else byId.set(n.meetingId, [n]);
    }
    const namesById = new Map(input.names.map((r) => [r.meetingId, r]));
    const missingById = new Map((input.missing ?? []).map((r) => [r.meetingId, r]));
    const staleById = new Map((input.stale ?? []).map((r) => [r.meetingId, r]));
    const ids = new Set<string>([...byId.keys(), ...namesById.keys(), ...missingById.keys(), ...staleById.keys(), ...(input.gone?.keys() ?? [])]);
    const out: Array<ProcessItem & { sort: string }> = [];
    for (const id of ids) {
        const notes = byId.get(id) ?? [];
        const row = namesById.get(id);
        if (notes.length > 1) {
            for (const n of notes) {
                out.push({ sourceId: `${id}:${n.path}`, group: 'meetings', title: n.title, detail: [startsWithDate(n.title, n.recorded) ? '' : n.recorded.slice(0, 10), input.text.sharedId].filter(Boolean).join(' · '), actions: ['open'], route: { type: 'open-note', path: n.path }, path: n.path, sort: n.recorded });
            }
            continue;
        }
        const note = notes[0];
        const unnamed = missingById.get(id);
        const gone = input.gone?.get(id);
        if (gone && !note) {
            // Its note is gone: make one from the transcript where that can be done, or take the line off the list. Never counted.
            const title = meetingTitle(gone.title);
            const says = gone.transcriptPath === null ? input.text.noTranscript
                : gone.make === 'deleted' ? input.text.noteDeleted : gone.make === 'making' ? input.text.noteMaking : gone.make === 'elsewhere' ? input.text.noteElsewhere : input.text.noNote;
            const make = gone.transcriptPath !== null && (gone.make === 'deleted' || gone.make === 'none');
            out.push({ sourceId: id, group: 'meetings', title, detail: [startsWithDate(title, gone.recorded) ? '' : gone.recorded.slice(0, 10), says].filter(Boolean).join(' · '), actions: gone.make === 'making' ? [] : [...(make ? ['makeNote' as const] : []), 'remove'], route: { type: 'no-note', meetingId: id }, ...(gone.transcriptPath !== null ? { transcript: gone.transcriptPath } : {}), uncounted: true, sort: '' });
            continue;
        }
        const stale = staleById.get(id);
        if (stale && !row && !unnamed && note?.actionsPending !== true) {
            const toFile = input.filing?.on === true && input.filing.inInbox(stale.notePath);
            const title = meetingTitle(note?.title || stale.title);
            out.push({ sourceId: id, group: 'meetings', title, detail: [startsWithDate(title, stale.recorded) ? '' : stale.recorded.slice(0, 10), input.text.labelsLeft].filter(Boolean).join(' · '), actions: toFile ? ['putNames', 'file', 'open'] : ['putNames', 'open'], route: toFile ? { type: 'file-note', path: stale.notePath } : { type: 'put-names', path: stale.notePath }, path: stale.notePath, sort: stale.recorded });
            continue;
        }
        const pending = note?.actionsPending === true;
        if (!row && !unnamed && !pending && !(input.filing?.on === true && note !== undefined && input.filing.inInbox(note.path))) continue;
        const path = note?.path ?? row?.notePath ?? unnamed?.notePath ?? undefined;
        const shownTitle = meetingTitle(note?.title || row?.title || unnamed?.title || '');
        const day = note?.recorded || row?.recorded || unnamed?.recorded || '';
        // One row, its next step only: names, then the actions review, then filing
        const toName = (row !== undefined && row.state !== 'no-transcript') || unnamed !== undefined;
        const says = toName && unnamed && input.text.unnamed ? plural(input.text.unnamed, unnamed.count) : row ? input.text.states[row.state] : '';
        const detail = [startsWithDate(shownTitle, day) ? '' : day.slice(0, 10), says, pending && !toName ? input.text.actionsWaiting : ''].filter((x) => x !== '').join(' · ');
        const open: ProcessItem['actions'] = path ? ['open'] : [];
        const fileable = input.filing?.on === true && note !== undefined && input.filing.inInbox(note.path);
        let actions: ProcessItem['actions'];
        let route: ProcessItem['route'];
        if (toName) { actions = ['name', ...open]; route = { type: 'names', meetingId: id }; }
        else if (pending && note) { actions = ['reviewActions', ...open]; route = { type: 'meeting-review', path: note.path }; }
        else if (fileable && note) { actions = ['file', ...open]; route = { type: 'file-note', path: note.path }; }
        else { actions = open; route = path ? { type: 'open-note', path } : { type: 'names', meetingId: id }; }
        out.push({ sourceId: id, group: 'meetings', title: shownTitle, ...(detail ? { detail } : {}), actions, route, ...(path ? { path } : {}), sort: day });
    }
    // To name first, then to review, then the rest; newest first within each. The title keeps equal days in a stable order.
    const step = (i: ProcessItem): number => (i.route.type === 'names' ? 0 : i.route.type === 'meeting-review' ? 1 : 2);
    out.sort((a, b) => step(a) - step(b) || b.sort.localeCompare(a.sort) || a.title.localeCompare(b.title) || (a.sourceId < b.sourceId ? -1 : 1));
    return out.map(({ sort: _sort, ...item }) => item);
}

/** A line about a note that may belong to the meeting row it stands under; its meeting's id. */
const mayBelongTo = (i: ProcessItem): string | null => (i.route.type === 'join' && i.uncounted === true ? i.route.meetingId : null);

/**
 * A meeting whose only step left is filing is a note to file, not a meeting that waits: it is listed and counted there, once, and the notes
 * that may belong to it go with it. One with pages that came later stays where it is.
 */
export function moveToFiling(groups: readonly ProcessGroupResult[]): ProcessGroupResult[] {
    const meetings = groups.find((g) => g.group === 'meetings');
    const filing = groups.find((g) => g.group === 'filing');
    if (!meetings || !filing || filing.error) return [...groups];
    const late = new Set(meetings.items.flatMap((i) => (i.sourceId.startsWith('late:') ? [i.sourceId.slice(5)] : [])));
    const ids = new Set(meetings.items.filter((i) => i.route.type === 'file-note' && !late.has(i.sourceId)).map((i) => i.sourceId));
    if (ids.size === 0) return [...groups];
    const move = meetings.items.filter((i) => ids.has(i.sourceId) || ids.has(mayBelongTo(i) ?? ''));
    const moved = new Set(move);
    const paths = new Set(move.map((i) => i.path));
    return groups.map((g) => {
        if (g.group === 'meetings') return { ...g, items: g.items.filter((i) => !moved.has(i)) };
        if (g.group === 'filing') return { ...g, items: [...move.map((i): ProcessItem => ({ ...i, group: 'filing' })), ...g.items.filter((i) => !paths.has(i.path))] };
        return g;
    });
}

/** Two or more notes that may belong to a meeting are drawn closed under it, not as rows of their own. */
export function foldNotes(items: readonly ProcessItem[]): { rows: ProcessItem[]; under: Map<string, ProcessItem[]> } {
    const listed = new Set(items.map((i) => i.sourceId));
    const byMeeting = new Map<string, ProcessItem[]>();
    for (const i of items) {
        const id = mayBelongTo(i);
        if (id === null || !listed.has(id)) continue;
        const known = byMeeting.get(id);
        if (known) known.push(i); else byMeeting.set(id, [i]);
    }
    const under = new Map([...byMeeting].filter(([, lines]) => lines.length > 1));
    const folded = new Set([...under.values()].flat());
    return { rows: items.filter((i) => !folded.has(i)), under };
}

/**
 * The notes made during a meeting, each right under its meeting. One meeting is one thing to do, so such a line is counted only when its
 * meeting has no row of its own. A note the person marked and no recording has come for stands at the end, so nothing is held unseen.
 */
export function withPlaceholders(
    items: readonly ProcessItem[], notes: MeetingPlaceholders, titles: ReadonlyMap<string, string>,
    text: { looksLike: string; cameBack: string; sameDay: string; waits: string },
): ProcessItem[] {
    if (notes.suggested.length + notes.waiting.length === 0) return [...items];
    const line = (p: Placeholder, listed: boolean): ProcessItem => ({
        sourceId: `note:${p.path}`, group: 'meetings', title: p.title, detail: (p.by === 'returned' ? text.cameBack : p.sameDay ? text.sameDay : text.looksLike).replace('{meeting}', () => titles.get(p.meetingId) ?? ''),
        actions: ['join', 'notMeeting', 'open'], route: { type: 'join', path: p.path, meetingId: p.meetingId }, path: p.path, ...(listed ? { uncounted: true } : {}),
    });
    const out: ProcessItem[] = [];
    const placed = new Set<string>();
    for (const item of items) {
        out.push(item);
        for (const p of notes.suggested) if (p.meetingId === item.sourceId) { out.push(line(p, true)); placed.add(p.path); }
    }
    for (const p of notes.suggested) if (!placed.has(p.path)) out.push(line(p, false));
    for (const w of notes.waiting) out.push({
        sourceId: `note:${w.path}`, group: 'meetings', title: w.title, detail: text.waits, actions: ['join', 'notMeeting', 'open'],
        route: { type: 'join', path: w.path, meetingId: null }, path: w.path, uncounted: true,
    });
    return out;
}

/** Pages and pictures that came after the notes of a meeting were joined: one line under the meeting they were made in. */
export function withLatePages(items: readonly ProcessItem[], late: ReadonlyMap<string, readonly string[]>, meetings: ReadonlyMap<string, { path: string; title: string }>, says: (count: number) => string): ProcessItem[] {
    const line = (id: string, count: number, listed: boolean): ProcessItem[] => {
        const m = meetings.get(id);
        return m ? [{ sourceId: `late:${id}`, group: 'meetings', title: m.title, detail: says(count), actions: ['late', 'open'], route: { type: 'late', path: m.path }, path: m.path, ...(listed ? { uncounted: true } : {}) }] : [];
    };
    const listed = new Set(items.map((i) => i.sourceId));
    return [
        ...items.flatMap((i) => { const n = late.get(i.sourceId)?.length ?? 0; return n > 0 ? [i, ...line(i.sourceId, n, true)] : [i]; }),
        ...[...late].flatMap(([id, paths]) => (listed.has(id) || paths.length === 0 ? [] : line(id, paths.length, false))),
    ];
}

export interface FileRef { path: string; basename: string; ctime: number }

/**
 * Real meeting notes from the metadata cache: the strict identity test (a well-formed id and a known note type), nothing read from
 * disk. `excluded` is the review's own path guard (protected and left-out folders), so a note the review would skip is not listed.
 */
export function collectMeetingNotes<F extends FileRef>(files: readonly F[], frontmatterOf: (f: F) => Record<string, unknown> | undefined, excluded: (path: string) => boolean): MeetingNote[] {
    const out: MeetingNote[] = [];
    for (const f of files) {
        const fm = frontmatterOf(f);
        if (!fm) continue;
        const identity = meetingIdentityOf(fm);
        if (identity === null || excluded(f.path)) continue;
        out.push({
            path: f.path,
            meetingId: identity.meetingId,
            recorded: typeof fm.recorded === 'string' && fm.recorded !== '' ? fm.recorded : new Date(f.ctime).toISOString(),
            title: f.basename,
            actionsPending: actionsToReview(fm),
        });
    }
    return out;
}

/** The single "new recordings" row, or the signed-out row that opens the setup. Nothing new and signed in: no row. */
export function recordingItems(input: { newCount: number; signedOut: boolean; text: { newRecordings: string; signedOut: string } }): ProcessItem[] {
    if (input.signedOut) return [{ sourceId: 'recordings', group: 'recordings', title: input.text.signedOut, actions: ['setup'], route: { type: 'plaud-setup' } }];
    if (input.newCount <= 0) return [];
    return [{ sourceId: 'recordings', group: 'recordings', title: plural(input.text.newRecordings, input.newCount), actions: ['choose'], route: { type: 'recordings' } }];
}

export interface WaitingSnapshot {
    /** Grows with every read; a result older than the newest published one is never shown */
    revision: number;
    groups: ProcessGroupResult[];
    /** What the status item says: every row, plus each new recording */
    count: number;
    parts: Record<ProcessGroup, number>;
    /** False when a group could not be read */
    complete: boolean;
    /** Recordings being made into notes: a muted line, never counted */
    processing: number;
    /** Captures being read right now */
    reading: number;
    signedOut: boolean;
    setAside: SetAsideLine[];
    dueAt: number | null;
    /** What is in the inbox folders, for the strip on the page; null when no inbox is set or no feature uses one */
    inbox: InboxCounts | null;
}

export interface SetAsideLine { path: string; title: string; until: string }

export interface SnapshotExtras {
    newRecordings: number; processing: number; reading: number; signedOut: boolean;
    /** Notes the person set aside until a later day (filing on only): never listed, never counted */
    setAside?: SetAsideLine[];
    /** The start of the next day a set-aside note comes back, for the day timer */
    dueAt?: number | null;
    inbox?: InboxCounts | null;
}

export function buildSnapshot(revision: number, groups: ProcessGroupResult[], extras: SnapshotExtras): WaitingSnapshot {
    const parts: Record<ProcessGroup, number> = { recordings: 0, meetings: 0, kindle: 0, captures: 0, handbacks: 0, held: 0, filing: 0, backToday: 0 };
    for (const g of groups) parts[g.group] = g.group === 'recordings' ? (extras.signedOut ? 0 : extras.newRecordings) : g.items.filter((i) => i.uncounted !== true).length;
    return {
        revision, groups, parts,
        count: Object.values(parts).reduce((a, b) => a + b, 0),
        complete: groups.every((g) => !g.error),
        processing: extras.processing, reading: extras.reading, signedOut: extras.signedOut,
        setAside: extras.setAside ?? [], dueAt: extras.dueAt ?? null, inbox: extras.inbox ?? null,
    };
}

/** The rows drawn so far and how many are still behind "Show more". */
export function sliceRows(items: readonly ProcessItem[], limit: number): { shown: ProcessItem[]; more: number } {
    return { shown: items.slice(0, limit), more: Math.max(0, items.length - limit) };
}
