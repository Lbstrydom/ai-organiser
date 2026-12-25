/**
 * The decision file: what one device decided about meeting actions. Every device writes only its own files and reads all of them, so the
 * decisions travel with the notes, whatever sync service carries them and also when it does not carry the plugin's data. Pure.
 */
import { Result, err, ok } from '../../core/result';
import { isRecord } from '../../utils/typeGuards';
import { canonical, decodeDataNote, encodeDataNote, type Sha256 } from './dataNote';
import { decodeRevision, revisionMark, stateRank, sortRevisions, cloneLedger, capRevisions, type MeetingActionsLedger, type Revision } from './meetingActionsLedger';

/** One decision about one action; `n` is its place in the action's history */
export type DecisionRecord = Omit<Revision, 'rev' | 'n'> & { key: string; n: number };

export interface DecisionFile {
    v: 1;
    /** The 12 hex digits in the file's name */
    device: string;
    /**
     * This device knew everything that was decided before there were such files, and put that many of those decisions into its files. A reader
     * has them all only when it counts as many: files arrive one at a time. Null: this device cannot say.
     */
    base: number | null;
    records: DecisionRecord[];
}

const MARK = 'aio-decisions';
const INTRO = 'AI Organiser keeps here what you decided about the actions of your meetings, so that all your devices know it. Each device has its own file. Please don\'t edit it.';
export const UNREADABLE = 'meeting-actions-files-unreadable';

/** The form of a device id in file names and records */
export const deviceTag = (deviceId: string): string => deviceId.toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, 12).padEnd(12, '0');

const markOf = (key: string, r: Omit<Revision, 'rev'>): string => `${key}\n${revisionMark(r)}`;

export function toRecord(key: string, r: Revision): DecisionRecord {
    const { rev, n = rev, ...rest } = r;
    return { key, ...rest, n };
}

export const encodeDecisionFile = (file: DecisionFile, sha256: Sha256): Promise<string> => encodeDataNote(MARK, INTRO, file, sha256);

/** Strict: a file that is empty, cut off, garbled or of a newer form is unreadable, never "nothing was decided". */
export async function decodeDecisionFile(text: string, sha256: Sha256): Promise<Result<DecisionFile>> {
    const data = await decodeDataNote(MARK, text, sha256);
    if (!data.ok) return err(UNREADABLE);
    const raw = data.value;
    if (!isRecord(raw) || raw.v !== 1 || typeof raw.device !== 'string' || !/^[0-9a-f]{12}$/.test(raw.device) || !(raw.base === null || (typeof raw.base === 'number' && Number.isSafeInteger(raw.base) && raw.base >= 0)) || !Array.isArray(raw.records)) return err(UNREADABLE);
    const records: DecisionRecord[] = [];
    for (const one of raw.records as unknown[]) {
        if (!isRecord(one) || typeof one.key !== 'string' || one.key === '' || typeof one.n !== 'number') return err(UNREADABLE);
        const r = decodeRevision({ ...one, rev: 1 }, 1);
        if (!r || (r.n === undefined && one.n !== 1)) return err(UNREADABLE);
        records.push(toRecord(one.key, r));
    }
    return ok({ v: 1, device: raw.device, base: raw.base, records });
}

/** Two copies of one decision, in either order: the outcome that is further counts. Whether the task is done is told by `done`. */
function sameDecision(a: DecisionRecord, b: DecisionRecord, done: boolean): DecisionRecord {
    const plain = (r: DecisionRecord): DecisionRecord => { const next = { ...r, n: Math.max(a.n, b.n) }; delete next.done; return next; };
    const [x, y] = [plain(a), plain(b)];
    const rank = stateRank(x) - stateRank(y);
    const further = rank !== 0 ? (rank > 0 ? x : y) : canonical(x) >= canonical(y) ? x : y;
    const remote = further.remoteTaskId ?? a.remoteTaskId ?? b.remoteTaskId;
    return { ...further, ...(remote === undefined ? {} : { remoteTaskId: remote }), ...(done ? { done: true as const } : {}) };
}

/** The records of a file with this device's own put in; its own copy decides what is done. */
export function withRecords(file: readonly DecisionRecord[], own: readonly DecisionRecord[]): DecisionRecord[] {
    const all = new Map(file.map((r) => [markOf(r.key, r), r] as const));
    for (const r of own) {
        const mark = markOf(r.key, r);
        const there = all.get(mark);
        all.set(mark, there ? sameDecision(there, r, r.done === true) : r);
    }
    return [...all].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, r]) => r);
}

/**
 * The ledger with the decisions of every file in it. The order the files come in and how often they are read make no difference. `me` is this
 * device: for its own decisions the ledger is newer than the file. Returns the ledger itself when nothing changes.
 */
export function combine(ledger: MeetingActionsLedger, files: readonly DecisionFile[], me: string): MeetingActionsLedger {
    const incoming = new Map<string, Map<string, DecisionRecord>>();
    for (const f of files) for (const r of f.records) {
        let one = incoming.get(r.key);
        if (!one) incoming.set(r.key, one = new Map());
        const mark = markOf(r.key, r);
        const there = one.get(mark);
        one.set(mark, there ? sameDecision(there, r, there.done === true || r.done === true) : r);
    }
    let next: MeetingActionsLedger | null = null;
    for (const [key, records] of incoming) {
        const all = new Map((ledger.entries[key]?.revisions ?? []).map((r) => { const one = toRecord(key, r); return [markOf(key, one), one] as const; }));
        for (const [mark, r] of records) {
            const there = all.get(mark);
            // Done or not: the device that sent it asks Google, so another device's own word counts, and here the ledger's
            const done = there && (r.by === undefined || r.by === me) ? there.done === true : r.done === true;
            all.set(mark, there ? sameDecision(there, r, done) : r);
        }
        const revisions = capRevisions(sortRevisions([...all.values()].map(({ key: _key, ...r }) => ({ ...r, rev: 0 }))));
        if (canonical(revisions) === canonical(ledger.entries[key]?.revisions ?? [])) continue;
        next ??= cloneLedger(ledger);
        next.entries[key] = { revisions };
    }
    return next ?? ledger;
}

/** This device's own decisions and every one from before the files existed, by the year they were made in. */
export function ownRecords(ledger: MeetingActionsLedger, me: string): Map<string, DecisionRecord[]> {
    const out = new Map<string, DecisionRecord[]>();
    for (const [key, entry] of Object.entries(ledger.entries)) {
        for (const r of entry.revisions) {
            if (r.by !== undefined && r.by !== me) continue;
            const year = /^\d{4}(?=-)/.exec(r.at)?.[0] ?? '0000';
            const there = out.get(year);
            if (there) there.push(toRecord(key, r)); else out.set(year, [toRecord(key, r)]);
        }
    }
    return out;
}

/** The decisions of a device's log that carry their own place, whatever number the stored ledger has reached. Damaged lines are the replay's concern. */
export function logRecords(text: string, me: string): DecisionRecord[] {
    const out: DecisionRecord[] = [];
    for (const line of text.split('\n')) {
        try {
            const raw = JSON.parse(line) as unknown;
            if (!isRecord(raw) || typeof raw.key !== 'string' || !isRecord(raw.revision) || raw.revision.by !== me || typeof raw.revision.n !== 'number') continue;
            const r = decodeRevision({ ...raw.revision, rev: 1 }, 1);
            if (r) out.push(toRecord(raw.key, r));
        } catch { /* an unreadable line: replayLog has set its action aside */ }
    }
    return out;
}
