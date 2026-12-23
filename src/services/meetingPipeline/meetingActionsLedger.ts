import { isRecord } from '../../utils/typeGuards';
/**
 * The decisions the person has made about meeting actions (pure). One entry per action identity (`<meetingId>#<blockId>`); each entry is
 * an append-only list of revisions, the last being current. A revision is FINAL (sent, dismissed, not mine) only for the exact
 * fingerprint it was made for, so editing a line after a decision shows "Changed since sent" instead of silently re-sending or hiding it.
 */
export const MEETING_ACTIONS_KEY = 'meeting-actions';
export const MAX_REVISIONS = 20;
/** What a stored entry may hold: the cap, plus the revisions that still await an outbox outcome. The decoder and the writer share this ceiling. */
export const MAX_STORED_REVISIONS = 200;

export type Decision = 'send' | 'dismiss' | 'not-mine';
export type RevState = 'queued' | 'sent' | 'failed' | 'dismissed' | 'not-mine';
export type ActionKind = 'next_action' | 'waiting_for';

export interface Revision {
    rev: number;
    fingerprint: string;
    text: string;
    decision: Decision;
    state: RevState;
    kind: ActionKind;
    /** The outbox task id this revision sent; results are applied by it, never to "the current revision" */
    exportId?: string;
    remoteTaskId?: string;
    /** Taken from Unassigned by the person */
    claimed?: true;
    code?: string;
    /** Google Tasks reported the sent task as completed. An older plugin drops the field and reads the rest; then the action shows as sent again. */
    done?: true;
    /** The action was sent as a project's first step: that step being done does not make the result done. */
    project?: true;
    at: string;
}

export interface LedgerEntry { revisions: Revision[] }

export interface MeetingActionsLedger {
    v: 1;
    /** Highest log sequence number this ledger includes */
    lastSeq: number;
    entries: Record<string, LedgerEntry>;
    /** Action keys whose history could not be established: never offered until the person decides */
    quarantine: string[];
}

export const emptyLedger = (): MeetingActionsLedger => ({ v: 1, lastSeq: 0, entries: {}, quarantine: [] });
export const cloneLedger = (l: MeetingActionsLedger): MeetingActionsLedger => JSON.parse(JSON.stringify(l)) as MeetingActionsLedger;

const STATES: readonly string[] = ['queued', 'sent', 'failed', 'dismissed', 'not-mine'];
const DECISIONS: readonly string[] = ['send', 'dismiss', 'not-mine'];

function decodeRevision(raw: unknown, expected: number): Revision | null {
    if (!isRecord(raw)) return null;
    if (raw.rev !== expected || typeof raw.fingerprint !== 'string' || raw.fingerprint === '' || typeof raw.text !== 'string' || typeof raw.at !== 'string') return null;
    if (!DECISIONS.includes(raw.decision as string) || !STATES.includes(raw.state as string)) return null;
    if (raw.kind !== 'next_action' && raw.kind !== 'waiting_for') return null;
    for (const k of ['exportId', 'remoteTaskId', 'code']) if (raw[k] !== undefined && typeof raw[k] !== 'string') return null;
    // A queued revision awaits an outbox outcome by its export id; without one it could never be reconciled.
    if (raw.state === 'queued' && (typeof raw.exportId !== 'string' || raw.exportId === '')) return null;
    return {
        rev: raw.rev, fingerprint: raw.fingerprint, text: raw.text, decision: raw.decision as Decision, state: raw.state as RevState, kind: raw.kind, at: raw.at,
        ...(typeof raw.exportId === 'string' ? { exportId: raw.exportId } : {}),
        ...(typeof raw.remoteTaskId === 'string' ? { remoteTaskId: raw.remoteTaskId } : {}),
        ...(raw.claimed === true ? { claimed: true as const } : {}),
        ...(typeof raw.code === 'string' ? { code: raw.code } : {}),
        ...(raw.done === true ? { done: true as const } : {}),
        ...(raw.project === true ? { project: true as const } : {}),
    };
}

export type DecodedLedger = { status: 'ok'; ledger: MeetingActionsLedger } | { status: 'corrupt'; reason: string };

/** Absent is empty; anything present that is not exactly the shape is corrupt (never silently emptied). */
export function decodeLedger(raw: unknown): DecodedLedger {
    if (raw === undefined || raw === null) return { status: 'ok', ledger: emptyLedger() };
    if (!isRecord(raw) || raw.v !== 1 || !isRecord(raw.entries) || typeof raw.lastSeq !== 'number' || !Number.isInteger(raw.lastSeq) || raw.lastSeq < 0) return { status: 'corrupt', reason: 'the actions record has an unknown shape' };
    if (!Array.isArray(raw.quarantine) || !raw.quarantine.every((q) => typeof q === 'string')) return { status: 'corrupt', reason: 'the quarantine list is unreadable' };
    const entries: Record<string, LedgerEntry> = {};
    for (const [key, e] of Object.entries(raw.entries)) {
        if (!isRecord(e) || !Array.isArray(e.revisions) || e.revisions.length === 0 || e.revisions.length > MAX_STORED_REVISIONS) return { status: 'corrupt', reason: `entry ${key.slice(0, 20)} is unreadable` };
        const revisions: Revision[] = [];
        for (let i = 0; i < e.revisions.length; i++) {
            const r = decodeRevision(e.revisions[i], i + 1);
            if (!r) return { status: 'corrupt', reason: `entry ${key.slice(0, 20)} revision ${i + 1} is unreadable` };
            revisions.push(r);
        }
        entries[key] = { revisions };
    }
    return { status: 'ok', ledger: { v: 1, lastSeq: raw.lastSeq, entries, quarantine: [...raw.quarantine] } };
}

export const currentRevision = (l: MeetingActionsLedger, key: string): Revision | undefined => l.entries[key]?.revisions.at(-1);

/** Final = the current revision is settled AND was made for exactly this line. */
export function isFinal(rev: Revision | undefined, fingerprint: string): boolean {
    return !!rev && (rev.state === 'sent' || rev.state === 'dismissed' || rev.state === 'not-mine') && rev.fingerprint === fingerprint;
}

export type RowStatus = 'open' | 'queued' | 'failed' | 'final' | 'changed' | 'quarantined';

export function rowStatus(l: MeetingActionsLedger, key: string, fingerprint: string): RowStatus {
    if (l.quarantine.includes(key)) return 'quarantined';
    const rev = currentRevision(l, key);
    if (!rev) return 'open';
    if (rev.state === 'queued') return 'queued';
    if (rev.state === 'failed') return rev.fingerprint === fingerprint ? 'failed' : 'open';
    return rev.fingerprint === fingerprint ? 'final' : 'changed';
}

/** Which decision a revision is, so a window can tell whether another was made since it read. Its outcome (`state`) is not part of it. */
export const revisionMark = (r: Revision): string => `${r.at}|${r.decision}|${r.fingerprint}|${r.exportId ?? ''}`;

/** True when a decision was made that the row, as read, did not know of: by the record's own order, never by the clock. A row that saw a
 *  decision this record does not hold (a re-key not saved) is not behind. */
export function decidedSince(l: MeetingActionsLedger, key: string, seen: string | undefined): boolean {
    const rev = currentRevision(l, key);
    if (!rev || revisionMark(rev) === seen) return false;
    // A full history may have dropped the one that was seen: then it counts as behind, and the window reads again
    const { revisions } = l.entries[key];
    return seen === undefined || revisions.length >= MAX_REVISIONS || revisions.some((r) => revisionMark(r) === seen);
}

/** The ledger with one more revision for the key (history kept, capped at 20 by dropping the oldest settled ones). */
export function appendRevision(l: MeetingActionsLedger, key: string, rev: Omit<Revision, 'rev'>, seq: number): MeetingActionsLedger {
    const next = cloneLedger(l);
    appendRevisionInPlace(next, key, rev, seq);
    return next;
}

/** The same change applied to a ledger the caller owns (a replay of many records must not copy the whole ledger for each). */
function appendRevisionInPlace(next: MeetingActionsLedger, key: string, rev: Omit<Revision, 'rev'>, seq: number): void {
    const entry = next.entries[key] ?? { revisions: [] };
    const number = (entry.revisions.at(-1)?.rev ?? 0) + 1;
    entry.revisions.push({ ...rev, rev: number });
    // Revision numbers stay 1..n for the decoder: when the cap is reached, the oldest are dropped and the rest renumbered.
    // Drop the oldest SETTLED revision first: one still queued or failed awaits an outbox outcome and must stay addressable.
    while (entry.revisions.length > MAX_REVISIONS) {
        // Only a queued revision awaits an outcome, and a failed one can still be confirmed late, so those are kept longest: drop the oldest
        // terminal one, else the oldest failed one, else keep everything (a queued history is bounded by one export in flight per action).
        const last = entry.revisions.length - 1;
        let drop = entry.revisions.findIndex((r, i) => i < last && r.state !== 'queued' && r.state !== 'failed');
        if (drop < 0) drop = entry.revisions.findIndex((r, i) => i < last && r.state === 'failed');
        // Past the stored ceiling even an unresolved revision goes (the oldest), so what is written can always be read back.
        if (drop < 0 && entry.revisions.length > MAX_STORED_REVISIONS) drop = 0;
        if (drop < 0) break;
        entry.revisions.splice(drop, 1);
    }
    entry.revisions.forEach((r, i) => { r.rev = i + 1; });
    next.entries[key] = entry;
    next.lastSeq = Math.max(next.lastSeq, seq);
}

/**
 * The current revision again for the same action under another fingerprint (a pure relabel of its heading or words): the decision, the
 * state, the export id and the Google task id stay exactly as they were, so the action is not "changed" and is not offered again.
 * Null unless the current revision is settled (sent, dismissed, not mine) and made for `from`.
 */
export function rekeyedRevision(l: MeetingActionsLedger, key: string, from: string, to: string, text: string, at: string): Omit<Revision, 'rev'> | null {
    const rev = currentRevision(l, key);
    if (!rev || l.quarantine.includes(key) || rev.fingerprint !== from || (rev.state !== 'sent' && rev.state !== 'dismissed' && rev.state !== 'not-mine')) return null;
    const next: Partial<Revision> = { ...rev, fingerprint: to, text, at };
    delete next.rev;
    return next as Omit<Revision, 'rev'>;
}

/** Apply an outbox outcome to the revision that owns the export id (and only it). Unknown ids change nothing. */
export function applyResultByExportId(l: MeetingActionsLedger, exportId: string, patch: { state: 'sent' | 'failed'; remoteTaskId?: string; code?: string }): MeetingActionsLedger {
    const next = cloneLedger(l);
    for (const entry of Object.values(next.entries)) {
        const rev = entry.revisions.find((r) => r.exportId === exportId);
        if (!rev) continue;
        // A settled revision is never moved by a late or repeated result.
        if (rev.state === 'sent') return next;
        rev.state = patch.state;
        if (patch.remoteTaskId) rev.remoteTaskId = patch.remoteTaskId;
        if (patch.code) rev.code = patch.code; else delete rev.code;
        return next;
    }
    return next;
}

/**
 * Remember what Google Tasks said of the sent tasks (`status` by export id): completed is kept, also after the approval is no longer there, and
 * open again clears it. Deleted or unknown changes nothing: people clear tasks that are done.
 */
export function rememberRemote(l: MeetingActionsLedger, status: ReadonlyMap<string, string | undefined>): MeetingActionsLedger {
    const next = cloneLedger(l);
    for (const entry of Object.values(next.entries)) for (const rev of entry.revisions) {
        if (rev.state !== 'sent' || !rev.exportId || rev.project) continue;
        const now = status.get(rev.exportId);
        if (now === 'completed') rev.done = true;
        else if (now === 'needsAction') delete rev.done;
    }
    return next;
}

/**
 * A `queued` revision whose export id has no approval record was never committed (a crash between the ledger save and the commit):
 * it becomes `failed` with a code and is offered again, never silently re-sent. Returns the keys it repaired.
 */
export function reconcileQueued(l: MeetingActionsLedger, knownExportIds: ReadonlySet<string>): { ledger: MeetingActionsLedger; repaired: string[] } {
    const next = cloneLedger(l);
    const repaired: string[] = [];
    for (const [key, entry] of Object.entries(next.entries)) {
        // Every queued revision, not only the newest: an older one stays addressable by its export id and can be left uncommitted too.
        let touched = false;
        for (const rev of entry.revisions) {
            if (rev.state === 'queued' && rev.exportId && !knownExportIds.has(rev.exportId)) {
                rev.state = 'failed';
                rev.code = 'meeting-actions-not-committed';
                touched = true;
            }
        }
        if (touched) repaired.push(key);
    }
    return { ledger: next, repaired };
}

// ---- the append-only decisions log ----------------------------------------------------------------------------------------------

export interface LogRecord { seq: number; key: string; revision: Omit<Revision, 'rev'> }

export const serialiseLogRecord = (r: LogRecord): string => `${JSON.stringify(r)}\n`;

/**
 * Rebuild from a base ledger plus the log lines after its `lastSeq`. A torn final line (never acknowledged) is ignored; an unreadable
 * line anywhere else quarantines every action key it could still name, so nothing is offered again on a guess.
 */
export function replayLog(base: MeetingActionsLedger, text: string): { ledger: MeetingActionsLedger; quarantined: string[]; replayed: number } {
    const ledger = cloneLedger(base);
    const quarantined: string[] = [];
    const lines = text.split('\n');
    let replayed = 0;
    // Only an unterminated final fragment can be a torn append; a newline-terminated record is complete, so a damaged one is a loss.
    const endsClean = text.endsWith('\n');
    lines.forEach((line, i) => {
        if (line.trim() === '') return;
        let rec: LogRecord | null = null;
        try {
            const parsed = JSON.parse(line) as unknown;
            if (isRecord(parsed) && typeof parsed.seq === 'number' && typeof parsed.key === 'string' && isRecord(parsed.revision)) rec = parsed as unknown as LogRecord;
        } catch { rec = null; }
        if (!rec) {
            if (i === lines.length - 1 && !endsClean) return;
            const key = /"key":"([^"]+)"/.exec(line)?.[1];
            if (key && !ledger.quarantine.includes(key)) { ledger.quarantine.push(key); quarantined.push(key); }
            return;
        }
        if (!Number.isSafeInteger(rec.seq) || rec.seq < 0) { if (!ledger.quarantine.includes(rec.key)) { ledger.quarantine.push(rec.key); quarantined.push(rec.key); } return; }
        if (rec.seq <= ledger.lastSeq) return;
        const check = decodeRevision({ ...rec.revision, rev: (ledger.entries[rec.key]?.revisions.at(-1)?.rev ?? 0) + 1 }, (ledger.entries[rec.key]?.revisions.at(-1)?.rev ?? 0) + 1);
        if (!check) { if (!ledger.quarantine.includes(rec.key)) { ledger.quarantine.push(rec.key); quarantined.push(rec.key); } return; }
        appendRevisionInPlace(ledger, rec.key, rec.revision, rec.seq);
        replayed++;
    });
    return { ledger, quarantined, replayed };
}
