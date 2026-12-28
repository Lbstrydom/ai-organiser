/**
 * What the Review meeting actions window shows (pure): rows per meeting from the notes' bytes, the decisions ledger and the outbox.
 * Nothing here reads a vault or sends anything, so every state is testable.
 */
import type { ApprovedTask } from '../inboxSweep/sweepLedger';
import { looseTimeOf } from '../minutes/looseTime';
import { inListKey, type InList } from './meetingDocs/taskBlock';
import { actionFingerprint, lineKey, type ActionLine, type OwnerKind, type ParsedActions } from './meetingActions';
import { currentRevision, revisionMark, rowStatus, takenInGoogle, type ActionKind, type MeetingActionsLedger, type Revision } from './meetingActionsLedger';

export interface ScannedMeeting {
    notePath: string;
    title: string;
    /** YYYY-MM-DD the recording was made, or '' */
    recorded: string;
    /** Null when the id is missing, malformed or shared: the meeting is then shown as "needs id" with no sendable rows */
    meetingId: string | null;
    voice: boolean;
    parsed: ParsedActions;
    /** Why the note's actions could not be read for sending (a guidance code); its `parsed` is then empty and nothing is sendable */
    blocked?: string;
    /** The note's `aio-actions` value: pending or reviewed */
    actionsStatus?: string;
    /** How often its actions were moved to other people while the plugin runs */
    relabels?: number;
    /** Its actions that were found on a shared task list, by block id; only with that setting on */
    inLists?: ReadonlyMap<string, InList>;
}

export type RowState =
    | 'open' | 'done' | 'needs-id' | 'queued' | 'sent' | 'failed' | 'unknown' | 'changed' | 'quarantined' | 'other-person';

export interface ReviewRow {
    key: string;
    line: ActionLine;
    fingerprint: string;
    state: RowState;
    /** Effective owner: an unassigned line the person claimed counts as mine */
    ownerKind: OwnerKind;
    selectable: boolean;
    code?: string;
    /** The decision on record when the row was read (`revisionMark`); absent when there was none */
    seen?: string;
    /** Changed since a decision that sent nothing */
    unsent?: true;
    /** Information for the person and nothing else: no tick, state or send may depend on it */
    inList?: Pick<InList, 'tool' | 'task'>;
}

export interface ReviewMeeting {
    notePath: string;
    title: string;
    recorded: string;
    meetingId: string | null;
    rows: ReviewRow[];
    /** Rows the person still has to decide */
    pending: number;
    /** Nothing here waits for an answer: listed under Done */
    done?: true;
    /** Only other people are named and nothing was chosen yet: "Nothing to track here" marks the note, dismissing nothing */
    unchosen?: true;
    needsId: boolean;
    /** Why none of its actions can be offered (a guidance code), shown in place of its rows */
    blocked?: string;
    /** As it was when this was read: a decision made on an older reading is refused */
    relabels?: number;
}

export interface ReviewModel { meetings: ReviewMeeting[]; pending: number }

const claimedIn = (l: MeetingActionsLedger, key: string): boolean => currentRevision(l, key)?.claimed === true;

/** A row in one of these states waits for the person's answer. A meeting with one (or with a queued row) is to review: `standing`. */
export const isPendingState = (s: RowState): boolean => s === 'open' || s === 'failed' || s === 'changed' || s === 'needs-id' || s === 'quarantined' || s === 'unknown';

/** An action line that is not ticked and not another person's waits for the person's decision; another person's is only tracked on request. */
export const waitsForDecision = (line: { ticked: boolean; ownerKind: string }): boolean => !line.ticked && line.ownerKind !== 'other';

/**
 * Is this meeting's review still waiting, asked of the note's properties alone: the one answer for every surface that reads no note body (the
 * waiting page, its counter, the menu). The review keeps the mark equal to its own "to review or done" ({@link ReviewMeeting.done}).
 */
export const actionsToReview = (frontmatter: Record<string, unknown>): boolean => frontmatter['aio-actions'] === 'pending';

/**
 * A meeting is to review or done, one rule. To review while a row waits for an answer (or is on its way and not yet known to have arrived),
 * while its actions could not be read, or, with only other people named, until the person has chosen something (the note's `reviewed`).
 * `trustReviewed`: where not every decision is known here, an action nothing is recorded for does not reopen a `reviewed` note.
 */
function standing(m: ScannedMeeting, rows: readonly ReviewRow[], ledger: MeetingActionsLedger, trustReviewed: boolean): Pick<ReviewMeeting, 'done' | 'unchosen'> {
    const DONE = { done: true } as const;
    const reviewed = m.actionsStatus === 'reviewed';
    if (m.blocked !== undefined) return reviewed ? DONE : {};
    const waiting = rows.filter((r) => isPendingState(r.state) || r.state === 'queued');
    if (waiting.length > 0) return reviewed && trustReviewed && waiting.every((r) => r.state === 'open' && r.seen === undefined) ? DONE : {};
    const chose = (blockId: string | undefined): boolean => {
        const rev = m.meetingId !== null && blockId ? currentRevision(ledger, lineKey(m.meetingId, blockId)) : undefined;
        return rev !== undefined && rev.code !== 'undone';
    };
    const unchosen = m.actionsStatus === 'pending' && rows.some((r) => r.state === 'other-person') && m.parsed.lines.every((l) => l.ownerKind === 'other' && !chose(l.blockId));
    return unchosen ? { unchosen: true } : DONE;
}

/** Whose the actions still open in one meeting are, for its heading */
export function openByOwner(rows: readonly ReviewRow[]): Record<OwnerKind, number> {
    const out: Record<OwnerKind, number> = { mine: 0, other: 0, unassigned: 0 };
    for (const r of rows) if (isPendingState(r.state) || r.state === 'queued' || r.state === 'other-person') out[r.ownerKind]++;
    return out;
}

/** One meeting's rows as the window shows them: the person's own first, then those nobody was named for, then other people's. Note order within each. */
export function groupRows(rows: readonly ReviewRow[]): Array<{ owner: OwnerKind; rows: ReviewRow[] }> {
    return (['mine', 'unassigned', 'other'] as const).map((owner) => ({ owner, rows: rows.filter((r) => r.ownerKind === owner) })).filter((g) => g.rows.length > 0);
}

/** The send state of a queued/failed revision from the outbox task that carries its export id. */
function outboxState(task: ApprovedTask | undefined): { state: 'queued' | 'sent' | 'failed' | 'unknown'; code?: string } {
    if (!task) return { state: 'queued' };
    if (task.state === 'exported') return task.remoteTaskId ? { state: 'sent' } : { state: 'unknown' };
    if (task.state === 'failed') return { state: 'failed', code: task.error ?? 'export-failed' };
    if (task.attemptedAt !== undefined) return { state: 'unknown' };
    return { state: 'queued' };
}

export async function buildReviewModel(meetings: readonly ScannedMeeting[], ledger: MeetingActionsLedger, tasks: readonly ApprovedTask[], elsewhere: (rev: Revision) => boolean = () => false, trustReviewed = false): Promise<ReviewModel> {
    const byExport = new Map(tasks.map((t) => [t.id, t]));
    const out: ReviewMeeting[] = [];
    for (const m of meetings) {
        if (m.blocked !== undefined) {
            out.push({ notePath: m.notePath, title: m.title, recorded: m.recorded, meetingId: m.meetingId, rows: [], pending: 0, needsId: false, blocked: m.blocked, ...standing(m, [], ledger, trustReviewed) });
            continue;
        }
        const rows: ReviewRow[] = [];
        for (const line of m.parsed.lines) {
            if (m.meetingId === null || !line.blockId || m.parsed.duplicateIds.has(line.blockId)) {
                rows.push({ key: '', line, fingerprint: '', state: 'needs-id', ownerKind: line.ownerKind, selectable: false });
                continue;
            }
            const key = lineKey(m.meetingId, line.blockId);
            const claimed = claimedIn(ledger, key);
            const ownerKind: OwnerKind = line.ownerKind === 'unassigned' && claimed ? 'mine' : line.ownerKind;
            const kind: ActionKind = currentRevision(ledger, key)?.kind ?? 'next_action';
            const fingerprint = await actionFingerprint(line, kind, claimed);
            const status = rowStatus(ledger, key, fingerprint);
            const listed = m.inLists?.get(line.blockId);
            const base = { key, line, fingerprint, ownerKind, ...(listed && listed.sum === inListKey(line.text) ? { inList: { tool: listed.tool, task: listed.task } } : {}) };
            if (status === 'final') continue;
            const decision = currentRevision(ledger, key);
            if (decision) Object.assign(base, { seen: revisionMark(decision) });
            if (status === 'quarantined') { rows.push({ ...base, state: 'quarantined', selectable: false }); continue; }
            if (status === 'changed') { const sent = ledger.entries[key].revisions.some((r) => r.state === 'sent' || r.state === 'queued'); rows.push({ ...base, state: 'changed', selectable: false, ...(sent ? {} : { unsent: true as const }) }); continue; }
            if (status === 'queued' || status === 'failed') {
                const rev = currentRevision(ledger, key);
                const task = rev?.exportId ? byExport.get(rev.exportId) : undefined;
                const o = status === 'failed' ? { state: 'failed' as const, code: takenInGoogle(ledger.entries[key].revisions) ? 'tasks-conflict' : rev?.code }
                    // Another device was sending it and its approval is not here: it can be sent from this one too, the id is the same
                    : !task && rev && elsewhere(rev) ? { state: 'failed' as const, code: 'meeting-actions-sending-elsewhere' } : outboxState(task);
                rows.push({ ...base, state: o.state, selectable: o.state === 'failed' && o.code !== 'tasks-conflict', ...(o.code ? { code: o.code } : {}) });
                continue;
            }
            // open: a ticked line with no decision is done (completion is a review state, not a send)
            if (line.ticked) { rows.push({ ...base, state: 'done', selectable: false }); continue; }
            if (!waitsForDecision(line)) { rows.push({ ...base, state: 'other-person', selectable: false }); continue; }
            rows.push({ ...base, state: 'open', selectable: true });
        }
        const pending = rows.filter((r) => isPendingState(r.state)).length;
        // A meeting whose actions are all decided has no rows left and is still listed, under Done
        if (m.parsed.lines.length === 0) continue;
        out.push({ notePath: m.notePath, title: m.title, recorded: m.recorded, meetingId: m.meetingId, rows, pending, ...standing(m, rows, ledger, trustReviewed), needsId: m.meetingId === null || rows.some((r) => r.state === 'needs-id'), ...(m.relabels ? { relabels: m.relabels } : {}) });
    }
    out.sort((a, b) => b.recorded.localeCompare(a.recorded) || a.title.localeCompare(b.title));
    return { meetings: out, pending: out.reduce((n, m) => n + m.pending, 0) };
}

/** The exact payload sent to Google for one meeting action, frozen at approval. */
export function meetingTaskWire(input: { text: string; owner: string; kind: ActionKind; title: string; recorded: string; at?: string; due?: string; noteLink: string | null; today: string; why?: string }): { title: string; notes: string; due?: string } {
    const clean = (s: string, n: number): string => s.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
    const title = input.kind === 'waiting_for' ? `Waiting for ${clean(input.owner, 60)}: ${clean(input.text, 220)} (since ${input.today})` : clean(input.text, 300);
    // A time that is no day stays words, in the notes: the date field is only ever a day
    const day = input.due && /^\d{4}-\d{2}-\d{2}$/.test(input.due) ? input.due : '';
    const when = day ? '' : looseTimeOf(input.text);
    const notes = [`From meeting: ${clean(input.title, 120)}${input.recorded ? ` (${input.recorded})` : ''}`, when ? `When: ${when}` : '', input.why ? `Why: ${clean(input.why, 300)}` : '', input.at ? `At ${input.at} in the recording` : '', input.noteLink ?? ''].filter(Boolean).join('\n');
    return { title, notes, ...(day ? { due: day } : {}) };
}
