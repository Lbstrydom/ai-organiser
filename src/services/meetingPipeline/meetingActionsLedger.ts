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
    /** Its place in the action's history as the device that made it knew it: one higher than the last. Only stored when it is not `rev`. */
    n?: number;
    /** The device that decided (12 hex); absent on a decision from before there were decision files */
    by?: string;
    /** Which send of the action this is; the export id is made from it */
    send?: number;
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

const isPlace = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

export function decodeRevision(raw: unknown, expected: number): Revision | null {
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
        ...(isPlace(raw.n) && raw.n !== raw.rev ? { n: raw.n } : {}),
        ...(typeof raw.by === 'string' && /^[0-9a-f]{12}$/.test(raw.by) ? { by: raw.by } : {}),
        ...(isPlace(raw.send) ? { send: raw.send } : {}),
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

/** A revision's place in the history of its action */
export const placeOf = (r: Pick<Revision, 'rev' | 'n'>): number => r.n ?? r.rev;

/** How far an outcome is: of two copies of one decision the further one counts. */
export const stateRank = (r: Pick<Revision, 'state'>): number => (r.state === 'queued' ? 0 : r.state === 'failed' ? 1 : 2);

/** Two devices decided at the same time, not knowing of each other: a task that was made outranks the rest, a decision outranks a failure. */
const weight = (r: Pick<Revision, 'state'>): number => ({ failed: 0, dismissed: 1, 'not-mine': 1, queued: 2, sent: 3 })[r.state];

/** The one order of an action's history, whatever order its revisions arrived in; numbered 1..n again. */
export function sortRevisions(revisions: readonly Revision[]): Revision[] {
    const sorted = [...revisions].sort((a, b) => placeOf(a) - placeOf(b) || weight(a) - weight(b) || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0) || (revisionMark(a) < revisionMark(b) ? -1 : 1));
    return numbered(sorted);
}

/** `rev` is the position; the place is kept beside it where the two differ. */
function numbered(revisions: readonly Revision[]): Revision[] {
    return revisions.map((r, i) => {
        const place = placeOf(r);
        const next = { ...r, rev: i + 1, n: place };
        if (place === i + 1) delete (next as Partial<Revision>).n;
        return next;
    });
}

export const currentRevision = (l: MeetingActionsLedger, key: string): Revision | undefined => l.entries[key]?.revisions.at(-1);

/** Final = the current revision is settled AND was made for exactly this line. */
export function isFinal(rev: Revision | undefined, fingerprint: string): boolean {
    return !!rev && (rev.state === 'sent' || rev.state === 'dismissed' || rev.state === 'not-mine') && rev.fingerprint === fingerprint;
}

export type RowStatus = 'open' | 'queued' | 'failed' | 'final' | 'changed' | 'quarantined';

/** The last send found its id taken in Google Tasks, with other words or in another list; a dismissal or an Undo since does not change that. */
export const takenInGoogle = (revisions: readonly Revision[]): boolean => {
    const last = revisions.filter((r) => r.exportId).at(-1);
    return last?.state === 'failed' && last.code === 'tasks-conflict';
};

export function rowStatus(l: MeetingActionsLedger, key: string, fingerprint: string): RowStatus {
    if (l.quarantine.includes(key)) return 'quarantined';
    const rev = currentRevision(l, key);
    if (!rev) return 'open';
    if (rev.state === 'queued') return 'queued';
    if (rev.state === 'failed') {
        // A task was made for it on another device while this one decided something else: never simply open again.
        const sent = l.entries[key].revisions.filter((r) => r.state === 'sent');
        if (sent.some((r) => r.fingerprint === fingerprint)) return 'final';
        if (takenInGoogle(l.entries[key].revisions)) return 'failed';
        if (rev.fingerprint === fingerprint) return 'failed';
        return sent.length > 0 ? 'changed' : 'open';
    }
    return rev.fingerprint === fingerprint ? 'final' : 'changed';
}

/** Which decision a revision is, so a window can tell whether another was made since it read. Its outcome (`state`) is not part of it. */
export const revisionMark = (r: Pick<Revision, 'at' | 'decision' | 'fingerprint' | 'exportId'>): string => `${r.at}|${r.decision}|${r.fingerprint}|${r.exportId ?? ''}`;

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
    const place = rev.n ?? entry.revisions.reduce((max, r) => Math.max(max, placeOf(r)), 0) + 1;
    entry.revisions = capRevisions(numbered([...entry.revisions, { ...rev, rev: entry.revisions.length + 1, n: place }]));
    next.entries[key] = entry;
    next.lastSeq = Math.max(next.lastSeq, seq);
}

/**
 * At most `MAX_REVISIONS` revisions. A revision number is its position: when the cap is reached, the oldest settled ones are dropped and the rest are
 * numbered again (their place stays). One still queued awaits an outcome and a failed one can still be confirmed late, so those are kept longest,
 * and what was sent longer than what was only dismissed.
 */
export function capRevisions(from: readonly Revision[]): Revision[] {
    const revisions = [...from];
    while (revisions.length > MAX_REVISIONS) {
        const last = revisions.length - 1;
        const oldest = (is: (r: Revision) => boolean): number => revisions.findIndex((r, i) => i < last && is(r));
        // An Undo waits for no outcome, so it goes like a dismissal. The newest task made for the action stays: without it the action would be open again.
        const made = revisions.map((r) => r.state).lastIndexOf('sent');
        let drop = oldest((r) => r.state === 'dismissed' || r.state === 'not-mine' || (r.state === 'failed' && r.code === 'undone'));
        if (drop < 0) drop = revisions.findIndex((r, i) => i < made && r.state === 'sent');
        if (drop < 0) drop = oldest((r) => r.state === 'failed');
        // Past the stored ceiling even an unresolved revision goes (the oldest), so what is written can always be read back.
        if (drop < 0 && revisions.length > MAX_STORED_REVISIONS) drop = 0;
        if (drop < 0) break;
        revisions.splice(drop, 1);
    }
    return revisions.length === from.length ? revisions : numbered(revisions);
}

/**
 * The current revision again for the same action under another fingerprint (a pure relabel of its heading or words): the decision, the
 * state, the export id and the Google task id stay exactly as they were, so the action is not "changed" and is not offered again.
 * Also one still on its way to Google: its result is applied by the export id, to this revision too.
 * Null when the current revision failed or was made for something else than `from`.
 */
export function rekeyedRevision(l: MeetingActionsLedger, key: string, from: string, to: string, text: string, at: string): Omit<Revision, 'rev'> | null {
    const rev = currentRevision(l, key);
    if (!rev || l.quarantine.includes(key) || rev.fingerprint !== from || rev.state === 'failed') return null;
    const next: Partial<Revision> = { ...rev, fingerprint: to, text, at };
    delete next.rev;
    // Its place is its own: after the one it repeats
    delete next.n;
    return next as Omit<Revision, 'rev'>;
}

/** Apply an outbox outcome to the revision that owns the export id (and only it). Unknown ids change nothing. */
export function applyResultByExportId(l: MeetingActionsLedger, exportId: string, patch: { state: 'sent' | 'failed'; remoteTaskId?: string; code?: string }): MeetingActionsLedger {
    const next = cloneLedger(l);
    for (const entry of Object.values(next.entries)) {
        const same = entry.revisions.filter((r) => r.exportId === exportId);
        if (same.length === 0) continue;
        // An id can be on several revisions (a send made again, here or on another device): a made task settles all of them, a failure only the
        // newest. A settled revision is never moved by a late or repeated result.
        for (const rev of patch.state === 'sent' ? same : same.slice(-1)) {
            if (rev.state === 'sent') continue;
            rev.state = patch.state;
            if (patch.remoteTaskId) rev.remoteTaskId = patch.remoteTaskId;
            if (patch.code) rev.code = patch.code; else delete rev.code;
        }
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
 * it becomes `failed` with a code and is offered again, never silently re-sent. Returns the keys it repaired. `mine`: another device's
 * send is not judged by what this one knows.
 */
export function reconcileQueued(l: MeetingActionsLedger, knownExportIds: ReadonlySet<string>, mine: (rev: Revision) => boolean = () => true): { ledger: MeetingActionsLedger; repaired: string[] } {
    const next = cloneLedger(l);
    const repaired: string[] = [];
    for (const [key, entry] of Object.entries(next.entries)) {
        // Every queued revision, not only the newest: an older one stays addressable by its export id and can be left uncommitted too.
        let touched = false;
        for (const rev of entry.revisions) {
            if (rev.state === 'queued' && rev.exportId && !knownExportIds.has(rev.exportId) && mine(rev)) {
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
        // The place it was logged with, also when that is the number the decoder would leave out
        appendRevisionInPlace(ledger, rec.key, isPlace(rec.revision.n) ? { ...check, n: rec.revision.n } : check, rec.seq);
        replayed++;
    });
    return { ledger, quarantined, replayed };
}
