/**
 * Where each action line of one meeting note stands, for the note to show (pure). The rules are the review window's own
 * (`buildReviewModel`); a finished decision has no row there, so it is read from the record.
 */
import { currentRevision, type MeetingActionsLedger, type Revision } from './meetingActionsLedger';
import { actionFingerprint, lineKey } from './meetingActions';
import { buildReviewModel, isPendingState, type ScannedMeeting } from './reviewModel';
import type { ApprovedTask } from '../inboxSweep/sweepLedger';

export type MarkState = 'elsewhere' | 'sent' | 'waiting' | 'dismissed' | 'not-mine' | 'queued' | 'failed' | 'unknown' | 'changed' | 'quarantined';

export interface NoteMarks {
    /** By block id; `line` is the whole line of the note as the mark was worked out for */
    lines: ReadonlyMap<string, { line: string; state: MarkState }>;
    /** Nothing here waits for the person's answer */
    reviewed: boolean;
}

/**
 * `certain`: every decision is known on this device. Without that only what was finished is said (sent, dismissed, not mine), never what
 * may have moved on elsewhere.
 */
export async function noteMarks(text: string, m: ScannedMeeting, ledger: MeetingActionsLedger, tasks: readonly ApprovedTask[], elsewhere: (rev: Revision) => boolean, certain: boolean): Promise<NoteMarks> {
    const meeting = (await buildReviewModel([m], ledger, tasks, elsewhere, !certain)).meetings[0];
    const lines = new Map<string, { line: string; state: MarkState }>();
    const written = text.split(/\r?\n/);
    if (!meeting || meeting.meetingId === null || meeting.blocked !== undefined) return { lines, reviewed: meeting?.done === true };
    const rows = new Map(meeting.rows.flatMap((r) => (r.line.blockId ? [[r.line.blockId, r] as const] : [])));
    for (const line of m.parsed.lines) {
        const id = line.blockId;
        if (!id || m.parsed.duplicateIds.has(id)) continue;
        const key = lineKey(meeting.meetingId, id);
        const rev = currentRevision(ledger, key);
        if (!rev) continue;
        const went = rev.kind === 'waiting_for' ? 'waiting' : 'sent';
        const row = rows.get(id);
        let state: MarkState | null = null;
        if (!row) {
            // No row: the decision is final for the line as it is
            if (rev.fingerprint === await actionFingerprint(line, rev.kind, rev.claimed === true)) state = rev.state === 'sent' ? went : rev.state === 'dismissed' || rev.state === 'not-mine' ? rev.state : null;
        } else if (certain) {
            if (row.code === 'meeting-actions-sending-elsewhere') state = 'elsewhere';
            else if (row.state === 'sent') state = went;
            else if (row.state === 'queued' || row.state === 'failed' || row.state === 'unknown' || row.state === 'quarantined') state = row.state;
            // Only what was handed to Google Tasks can have changed since it was sent
            else if (row.state === 'changed' && ledger.entries[key].revisions.some((r) => r.state === 'sent' || r.state === 'queued')) state = 'changed';
        }
        const raw = written.find((w) => w.trimEnd().endsWith(`^${id}`));
        if (state && raw !== undefined) lines.set(id, { line: raw, state });
    }
    const reviewed = meeting.done === true || (certain && !meeting.unchosen && !meeting.rows.some((r) => isPendingState(r.state)));
    return { lines, reviewed };
}
