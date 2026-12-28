/**
 * What is waiting for the person, read from the owners of that work. Read-only: nothing here writes, and the view never keeps
 * its own copy of anyone's state. One adapter per owner; an adapter that fails shows its group as "could not load" while the
 * others render. Pure except for the adapters the caller supplies.
 *
 * Groups in this version: new recordings, meetings (one row each, built in `waitingModel.ts`), captures to review, AI hand-backs, and items
 * the export is holding. (Filing, agendas and script-update holds beyond the export's own are not owned by anything yet.)
 */
import { isOpenItem } from '../aiWorkspaces/handbackJournal';
import type { Result } from '../../core/result';
import { logger } from '../../utils/logger';
import type { CaptureJournal } from '../captureInbox/captureTypes';
import { buildQueue, failedLine, type QueueRow } from '../captureInbox/captureQueueModel';
import type { HandbackRecord } from '../aiWorkspaces/handbackJournal';
import type { ApprovalRecord } from '../inboxSweep/sweepLedger';
import type { ReportItem } from '../inboxSweep/sweepReport';

export type ProcessGroup = 'recordings' | 'meetings' | 'kindle' | 'captures' | 'handbacks' | 'held' | 'filing' | 'backToday';
export const PROCESS_GROUPS: readonly ProcessGroup[] = ['recordings', 'meetings', 'kindle', 'captures', 'handbacks', 'held', 'filing', 'backToday'];

export type ProcessAction = 'review' | 'retry' | 'open' | 'name' | 'reviewActions' | 'choose' | 'setup' | 'file' | 'later' | 'done' | 'join' | 'notMeeting' | 'late' | 'import' | 'remove' | 'openTranscript' | 'makeNote' | 'putNames';

/** Where a row leads. The owner's own window opens; the view never reimplements it. */
export type ProcessRoute =
    | { type: 'command'; id: string }
    | { type: 'handback'; path: string }
    | { type: 'open-note'; path: string }
    | { type: 'names'; meetingId: string }
    /** A meeting whose note is gone */
    | { type: 'no-note'; meetingId: string }
    | { type: 'meeting-review'; path: string }
    /** A finished note that still has speaker labels although the speakers have names */
    | { type: 'put-names'; path: string }
    | { type: 'file-note'; path: string }
    | { type: 'recordings' }
    /** An inbox note and the meeting it looks like it belongs to; null: the person chooses */
    | { type: 'join'; path: string; meetingId: string | null }
    /** A meeting note with pages or pictures that came later: the window that uses them */
    | { type: 'late'; path: string }
    | { type: 'plaud-setup' }
    /** A book or notebook from the Kindle Scribe (null: the older copies that can be tidied) */
    | { type: 'scribe'; sourceId: string | null };

export interface ProcessItem {
    /** Stable across reads: the owner's own id */
    sourceId: string;
    group: ProcessGroup;
    title: string;
    detail?: string;
    /** A stable guidance code when the item is waiting on something */
    heldReason?: string;
    actions: ProcessAction[];
    route: ProcessRoute;
    /** A transcript to open by a small link under the row */
    transcript?: string;
    /** The note the row's "Open note" button opens, when it has one */
    path?: string;
    /** Listed but not counted as waiting (a note in a protected folder with a return date: the person changes it in the note itself) */
    uncounted?: boolean;
    /** A person's agenda, on the day of their next meeting (Back today): the one text, and the waiting lines it counts */
    agenda?: { text: string; waiting: ReportItem[]; /** The newest meeting up to today, drawn (never written) */ lastMet?: { day: string; title: string; path: string } };
    /** The meeting note whose "Open from last time" is drawn under this row (its day has come) */
    lastTime?: string;
}

export interface ProcessGroupResult {
    group: ProcessGroup;
    items: ProcessItem[];
    /** Set when this group's adapter failed */
    error?: string;
}

export interface ProcessAdapter {
    group: ProcessGroup;
    read(): Result<ProcessItem[]> | Promise<Result<ProcessItem[]>>;
}

/** Read every adapter; one that throws or fails is its own group's error and nothing else's. */
export async function projectProcess(adapters: readonly ProcessAdapter[]): Promise<ProcessGroupResult[]> {
    const out: ProcessGroupResult[] = [];
    for (const adapter of adapters) {
        try {
            const res = await adapter.read();
            out.push(res.ok ? { group: adapter.group, items: res.value } : { group: adapter.group, items: [], error: res.error });
        } catch (e) {
            logger.warn('Process', `The ${adapter.group} group could not be read`, e);
            out.push({ group: adapter.group, items: [], error: 'unknown' });
        }
    }
    return out;
}

// ─── The adapters' pure halves ───────────────────────────────────────────────

/** A failed capture's row says why, also when nothing was recorded about it */
function failureDetail(r: QueueRow, failedHelp: Readonly<Partial<Record<string, string>>> | undefined): { detail?: string } {
    const detail = r.state === 'failed' && failedHelp ? failedLine(r, failedHelp) : r.errorText;
    return detail ? { detail } : {};
}

/** Captures waiting for a review or failed (the capture owner's own queue model decides which). */
export function captureItems(journal: CaptureJournal, now: number, stabilityMs: number, failedHelp?: Readonly<Partial<Record<string, string>>>): ProcessItem[] {
    return buildQueue(journal, now, { stabilityMs })
        .filter((r) => !r.done && (r.reviewable || r.retriable))
        .map((r): ProcessItem => ({
            sourceId: r.id,
            group: 'captures',
            title: r.title,
            ...failureDetail(r, failedHelp),
            actions: r.retriable ? ['retry', 'open'] : ['review'],
            route: { type: 'command', id: 'review-captures' },
        }));
}

const base = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');

/** Hand-backs with something still to do: items pending or failed. A finished hand-back is not listed. */
export function handbackItems(records: Readonly<Record<string, HandbackRecord>>, exists: (path: string) => boolean): ProcessItem[] {
    const out: ProcessItem[] = [];
    for (const r of Object.values(records)) {
        const open = Object.values(r.items).filter(isOpenItem);
        const actionable = open.length;
        if (actionable === 0 || !exists(r.notePath)) continue;
        // Failure is judged on the same items that keep the hand-back open.
        const failed = open.some((i) => i.state === 'failed');
        out.push({
            sourceId: r.id,
            group: 'handbacks',
            title: base(r.notePath),
            detail: String(actionable),
            ...(failed ? { heldReason: 'handback-item-failed' } : {}),
            actions: failed ? ['retry', 'open'] : ['review', 'open'],
            route: { type: 'handback', path: r.notePath },
        });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
}

/**
 * Hand-back notes in the inbox that have not been opened in the review yet (so the journal knows nothing of them). A note the
 * journal already has a record for is the journal adapter's business, whatever its state.
 */
export function newHandbackItems(candidates: ReadonlyArray<{ path: string }>, records: Readonly<Record<string, HandbackRecord>>): ProcessItem[] {
    const known = new Set(Object.values(records).map((r) => r.notePath));
    return candidates
        .filter((c) => !known.has(c.path))
        .map((c): ProcessItem => ({
            sourceId: `new:${c.path}`,
            group: 'handbacks',
            title: base(c.path),
            detail: 'new',
            actions: ['review', 'open'],
            route: { type: 'handback', path: c.path },
        }))
        .sort((a, b) => a.title.localeCompare(b.title));
}

/** Tasks the export could not or did not send: failed, or routed with a stable reason. */
export function heldItems(approvals: readonly ApprovalRecord[]): ProcessItem[] {
    const out: ProcessItem[] = [];
    for (const record of approvals) {
        for (const t of record.tasks) {
            const stuck = (t.state === 'failed' && t.error !== 'conflict') || (t.state === 'routed' && t.error !== undefined);
            if (!stuck) continue;
            out.push({
                sourceId: t.id,
                group: 'held',
                title: t.text,
                ...(t.error ? { heldReason: t.error } : {}),
                actions: ['retry'],
                route: { type: 'command', id: 'send-tasks-to-google' },
            });
        }
    }
    return out;
}
