/**
 * Review meeting actions, orchestration: scan the notes, bring the ledger up to date with the outbox, record decisions (only on the
 * reviewing device), and send approved actions through the EXISTING sweep outbox (`commitReview` then `sendApproved`). No model call.
 * Nothing reaches Google Tasks unless the person ticks it and chooses Send.
 */
import { meetingTaskListOn } from '../plaudImport/plaudGate';
import { inListActions } from './meetingDocs/taskBlock';
import { meetingActionsDestination, meetingWaitingDestination, somedayDestination } from './meetingDestination';
import { somedayTask, stepTask } from './meetingChoiceTask';
import { checkStep, fileResult, type FiledProject, type ProjectPick } from './meetingProjectFiling';
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { logger } from '../../utils/logger';
import { isFeatureEnabled } from '../featureService';
import { deviceId } from '../operations/operationIndex';
import { sha256Hex } from '../attachmentDuplicateService';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { exclusionReason } from '../inboxSweep/sweepGuard';
import { meetingGuardPolicy } from './meetingPolicy';
import { noteFilingOn } from '../filing/filingGate';
import { taskNoteLink } from '../filing/noteLink';
import { commitReview, newTaskId } from '../inboxSweep/sweepCommit';
import type { ApprovedTask } from '../inboxSweep/sweepLedger';
import { actionFingerprint, actionsForWrite, lineKey, type ActionLine, type ParsedActions } from './meetingActions';
import { namedLabels, relabelText, type Renamed } from './keptActionNames';
import { ownerHeading } from './meetingNoteFormat';
import { hasMeetingClaim, isMeetingNote } from './meetingClaim';
import { weeklyRhythmOn } from '../rhythm/rhythmGate';
import { dropMeetingIndex } from '../rhythm/personMeetings';
import { MEETING_ACTIONS_KEY, appendRevision, applyResultByExportId, currentRevision, decidedSince, decodeLedger, rekeyedRevision, rowStatus, isFinal, reconcileQueued, rememberRemote, type ActionKind, type Decision, type LogRecord, type MeetingActionsLedger, type Revision } from './meetingActionsLedger';
import { MeetingActionsLedgerStore } from './meetingActionsLedgerStore';
import { buildReviewModel, meetingTaskWire, type ReviewMeeting, type ReviewModel, type ReviewRow, type ScannedMeeting } from './reviewModel';

/** What the person chose instead of sending the action as it stands. */
export type ActionChoice = { kind: 'someday' } | { kind: 'project'; project: ProjectPick; step: string };
export interface Selection { meeting: ReviewMeeting; row: ReviewRow; kind?: ActionKind; claimed?: boolean; as?: ActionChoice }
/** `refused`: rows with a choice that could not be carried out, each with why; `made`: the projects this send created. */
export interface SendOutcome { sent: number; refused?: Array<{ key: string; code: string }>; made?: Array<{ name: string; aioId: string }> }
export type Reviewer = 'this' | 'other' | 'none';
/** The actions of a meeting moved to other people, or one of them was decided on, since they were shown. */
export const ACTIONS_CHANGED = 'meeting-names-actions-changed';
/** A line's record moved on since the cards were made: it was sent or decided on meanwhile */
export const STATUS_CHANGED = 'meeting-changes-status-changed';

/** Where an action stands in the record. `sent`: a Google task was made for it, or is on its way. */
export interface LineStatus { rev: number; state: Revision['state'] | null; final: boolean; sent: boolean }
/** What the record holds of a line as it is now: dismissed for exactly this line, or handed to Google Tasks under this export id. */
export type LineStanding = { state: 'dismissed' } | { state: 'sent'; exportId: string; done?: true; project?: true };
/** A decision made through "Tell this note what changed". `line`: the line as it will be once the note is edited. */
export interface NoteDecision {
    blockId: string;
    decision: 'dismiss' | 'not-mine';
    line: Pick<ActionLine, 'text' | 'due' | 'heading' | 'ownerKind'>;
    /** Its record when the cards were made */
    expect: { rev: number; state: Revision['state'] | null };
}
/** A decision this save wrote: exactly that revision of that line */
export interface DecisionReceipt { blockId: string; rev: number; fingerprint: string }
/** An action that was dismissed, with what Undo needs to reopen it */
export interface Dismissed { sel: Selection; receipt: DecisionReceipt }
/**
 * What an affected line's record was when its card was made. `written`: on a retry, the revision this same save already wrote for it;
 * then only exactly that revision (number and fingerprint) is accepted, never another decision that happens to have the same state.
 */
export interface LineCheck { blockId: string; expect: { rev: number; state: Revision['state'] | null; sent: boolean }; written?: { rev: number; fingerprint: string } }

const dayOf = (iso: string): string => iso.slice(0, 10);

const sig = (lines: ReadonlyArray<{ heading: string; text: string; due?: string }>): string => lines.map((l) => `${l.heading}|${l.text}|${l.due ?? ''}`).join('\n');

export class MeetingActionsService {
    readonly store: MeetingActionsLedgerStore;
    private seq = 0;
    /** Decisions are made one at a time: two overlapping sends or settles must see each other's result */
    private lock: Promise<unknown> = Promise.resolve();
    /** The names speakers were confirmed under, per meeting (set by the runtime that owns the names); none until then. */
    confirmedNames: (meetingId: string) => ReadonlyArray<{ label: string; name: string }> = () => [];
    /** Per meeting: how often its actions were moved to other people. A window that was open before holds the old headings. */
    private readonly relabels = new Map<string, number>();
    private serial<T>(run: () => Promise<T>): Promise<T> {
        const next = this.lock.then(run, run);
        this.lock = next.catch(() => undefined);
        return next;
    }

    constructor(private readonly plugin: AIOrganiserPlugin) {
        const adapter = plugin.app.vault.adapter;
        this.store = new MeetingActionsLedgerStore(plugin, {
            exists: (p) => adapter.exists(p), read: (p) => adapter.read(p), append: (p, t) => adapter.append(p, t), write: (p, t) => adapter.write(p, t), mkdir: (p) => adapter.mkdir(p),
        }, () => `${plugin.manifest.dir ?? ''}/meeting-actions`, () => deviceId(plugin), () => dropMeetingIndex(plugin));
    }

    reviewer(): Reviewer {
        const id = this.plugin.settings.meetingActionsDeviceId;
        if (id === '') return 'none';
        return id === deviceId(this.plugin) ? 'this' : 'other';
    }

    async claimReviewer(): Promise<void> {
        this.plugin.settings.meetingActionsDeviceId = deviceId(this.plugin);
        await this.plugin.saveSettings();
    }

    /** Google Tasks export is on and a list is chosen: only then can anything be sent. */
    canSend(): boolean {
        const s = this.plugin.settings;
        return isFeatureEnabled(s, 'google-tasks-export') && meetingActionsDestination(s).id !== '';
    }

    private myNames(): string[] {
        const names = this.plugin.settings.meetingMyNames.filter((n) => n.trim() !== '');
        return names;
    }

    /** Every claimed note the guard allows, parsed from its bytes. */
    async scan(): Promise<ScannedMeeting[]> {
        const { vault, metadataCache } = this.plugin.app;
        const policy = meetingGuardPolicy(this.plugin);
        const found: Array<{ file: TFile; text: string; id: string | null; voice: boolean; recorded: string; status: string; relabels?: number }> = [];
        for (const file of vault.getMarkdownFiles()) {
            const fm = metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
            if (!fm || !('aio-meeting-id' in fm)) continue;
            let text: string;
            // As it is before the text is read: an action moved meanwhile makes this reading an old one.
            const relabels = typeof fm['aio-meeting-id'] === 'string' ? this.relabels.get(fm['aio-meeting-id']) : undefined;
            try { text = await vault.cachedRead(file); } catch { continue; }
            if (!hasMeetingClaim(text) || exclusionReason(file.path, text, policy) !== null) continue;
            const identity = isMeetingNote(text);
            const rec = typeof fm.recorded === 'string' ? dayOf(fm.recorded) : '';
            found.push({ file, text, id: identity?.meetingId ?? null, voice: identity?.kind === 'voice', recorded: rec || dayOf(new Date(file.stat.ctime).toISOString()), status: typeof fm['aio-actions'] === 'string' ? fm['aio-actions'] : '', ...(relabels === undefined ? {} : { relabels }) });
        }
        const count = new Map<string, number>();
        for (const f of found) if (f.id) count.set(f.id, (count.get(f.id) ?? 0) + 1);
        const lists = meetingTaskListOn(this.plugin.settings);
        // Rows to send come only from a note that says clearly which heading holds its actions. Any other is reported as blocked, with
        // the reason, and has no rows: it is never mistaken for a note without actions.
        const sendable = (f: { text: string; voice: boolean; file: TFile }): { parsed: ParsedActions; blocked?: string } => {
            const r = actionsForWrite(f.text, this.myNames(), f.voice);
            if (r.ok) return { parsed: r.value };
            logger.debug('MeetingPipeline', `The actions of ${f.file.path} are not offered (${r.error})`);
            return { parsed: { lines: [], duplicateIds: new Set() }, blocked: r.error };
        };
        return found.map((f) => ({
            notePath: f.file.path, title: f.file.basename, recorded: f.recorded,
            meetingId: f.id && count.get(f.id) === 1 ? f.id : null, voice: f.voice, ...sendable(f), actionsStatus: f.status,
            ...(f.relabels === undefined ? {} : { relabels: f.relabels }),
            ...(lists ? { inLists: inListActions(f.text) } : {}),
        }));
    }

    private meetingTasks(): ApprovedTask[] {
        return this.plugin.settings.sweepApprovals.flatMap((r) => r.tasks.filter((t) => t.source === 'meeting-action'));
    }

    /** Fold outbox outcomes into the ledger (by export id), and repair a queued revision that never reached the outbox. */
    private async syncWithOutbox(): Promise<Result<void>> {
        const tasks = this.meetingTasks();
        const byId = new Map(tasks.map((t) => [t.id, t]));
        let ledger = this.store.get();
        const before = JSON.stringify(ledger);
        for (const entry of Object.values(ledger.entries)) {
          for (const rev of entry.revisions) {
            if (rev.state !== 'queued' || !rev.exportId) continue;
            const t = byId.get(rev.exportId);
            // Google confirmed the create: sent, with its task id when the script returned one (older scripts do not).
            if (t?.state === 'exported') ledger = applyResultByExportId(ledger, rev.exportId, { state: 'sent', ...(t.remoteTaskId ? { remoteTaskId: t.remoteTaskId } : {}) });
            else if (t?.state === 'failed') ledger = applyResultByExportId(ledger, rev.exportId, { state: 'failed', code: t.error === 'conflict' ? 'tasks-conflict' : 'export-failed' });
          }
        }
        ledger = reconcileQueued(ledger, new Set(tasks.map((t) => t.id))).ledger;
        if (weeklyRhythmOn(this.plugin.settings)) ledger = rememberRemote(ledger, new Map(tasks.map((t) => [t.id, t.remoteStatus])));
        if (JSON.stringify(ledger) !== before && this.reviewer() === 'this') return this.store.save(ledger, null);
        return ok(undefined);
    }

    /**
     * Google Tasks was just asked what is done: keep it in the record, before the approvals it is known from are dropped. Only on the
     * reviewing computer and only while something reads it ("Open from last time"). Never called while the approvals are locked.
     */
    rememberDone(): Promise<Result<void>> {
        if (!weeklyRhythmOn(this.plugin.settings) || this.reviewer() !== 'this') return Promise.resolve(ok(undefined));
        return this.serial(async () => { const no = await this.cannotTell(); return no === null ? this.syncWithOutbox() : err(no); });
    }

    open(): Promise<Result<ReviewModel>> {
        return this.serial(() => this.openNow());
    }

    private async openNow(): Promise<Result<ReviewModel>> {
        if (!this.store.isLoaded()) {
            const loaded = await this.store.load();
            if (!loaded.ok) return err(loaded.error);
        }
        const synced = await this.syncWithOutbox();
        if (!synced.ok) return err(synced.error);
        this.seq = Math.max(this.seq, this.store.get().lastSeq);
        const scanned = await this.scan();
        let ledger = this.store.get();
        for (const m of scanned) if (m.meetingId !== null && m.blocked === undefined) ledger = await this.healRelabels(m.meetingId, m.parsed.lines, ledger);
        const model = await buildReviewModel(scanned, ledger, this.meetingTasks());
        await this.markReviewed(scanned, model);
        return ok(model);
    }

    /** Notes with a raised row in an open window: `reviewed` waits until the window closes, or an Undo would leave an open action in a note that says it is done. */
    private readonly held = new Map<string, number>();
    holdReviewed(notePath: string): void { this.held.set(notePath, (this.held.get(notePath) ?? 0) + 1); }
    /** The window closed: its notes may be marked now (also after a crash, the next opening of the window does it). */
    releaseReviewed(notePaths: readonly string[]): Promise<Result<ReviewModel>> {
        for (const p of notePaths) { const n = (this.held.get(p) ?? 0) - 1; if (n > 0) this.held.set(p, n); else this.held.delete(p); }
        return this.open();
    }

    /** `aio-actions: pending` becomes `reviewed` once nothing in the note waits for a decision (a plugin-owned key, value change only). */
    private async markReviewed(scanned: readonly ScannedMeeting[], model: ReviewModel): Promise<void> {
        if (this.reviewer() !== 'this') return;
        const open = new Map(model.meetings.map((m) => [m.notePath, m]));
        for (const m of scanned) {
            if (m.actionsStatus !== 'pending' || m.meetingId === null || m.parsed.lines.length === 0 || this.held.has(m.notePath)) continue;
            const shown = open.get(m.notePath);
            if (shown && (shown.pending > 0 || shown.rows.some((r) => r.state === 'queued' || r.state === 'unknown'))) continue;
            const file = this.plugin.app.vault.getAbstractFileByPath(m.notePath);
            if (!(file instanceof TFile)) continue;
            try {
                const text = await this.plugin.app.vault.read(file);
                const marked = await applyNoteEdit(this.plugin, {
                    kind: 'composite', filePath: m.notePath, baseline: text,
                    // Only the note as it was reviewed: an action added since the scan keeps it pending.
                    recompute: (current) => {
                        const now = actionsForWrite(current, this.myNames(), m.voice);
                        if (!now.ok) return err(now.error);
                        return /^aio-actions:\s*pending\s*$/m.test(current) && sig(now.value.lines) === sig(m.parsed.lines)
                            ? ok({ content: current.replace(/^aio-actions:\s*pending\s*$/m, 'aio-actions: reviewed') }) : err('plaud-process-note-changed');
                    },
                }, { review: false });
                // Best effort: the note stays pending and the next pass tries again, but a failed write is not silent.
                if (!marked.ok) logger.debug('MeetingPipeline', `Could not mark ${m.notePath} reviewed (${marked.error})`);
            } catch (e) {
                logger.debug('MeetingPipeline', `Could not mark ${m.notePath} reviewed: ${String(e)}`);
            }
        }
    }

    /** The actions of a meeting the person has decided on, whatever came of it. */
    private decidedNow(meetingId: string): Set<string> {
        const start = lineKey(meetingId, '');
        const { entries, quarantine } = this.store.get();
        const out = new Set([...Object.keys(entries), ...quarantine].filter((k) => k.startsWith(start)).map((k) => k.slice(start.length)));
        for (const t of this.meetingTasks()) if (t.meetingId === meetingId && t.blockId) out.add(t.blockId);
        return out;
    }

    /** Why the decisions cannot be relied on here, or null: the record is unreadable, or the review runs on another computer. */
    private async cannotTell(): Promise<string | null> {
        if (this.reviewer() === 'other') return 'meeting-actions-other-device';
        if (this.store.isLoaded()) return null;
        const loaded = await this.store.load();
        return loaded.ok ? null : loaded.error;
    }

    /** For a window: which actions of a meeting stay where they are. */
    decided(meetingId: string): Promise<Result<ReadonlySet<string>>> {
        return this.serial(async () => { const no = await this.cannotTell(); return no === null ? ok(this.decidedNow(meetingId)) : err(no); });
    }

    /**
     * Change the headings of a meeting's actions with nothing sent, dismissed or shown meanwhile. `edit` gets the decisions as they are
     * while the note is written, or the reason why none of its actions may move. It says whether some did: 'maybe' when the write failed
     * half-way, so that windows from before read the note again.
     */
    relabel<T>(meetingId: string, edit: (decided: Result<() => ReadonlySet<string>>) => Promise<{ moved: 'yes' | 'maybe' | 'no'; result: T }>): Promise<T> {
        return this.serial(async () => {
            const no = await this.cannotTell();
            const { moved, result } = await edit(no === null ? ok(() => this.decidedNow(meetingId)) : err(no));
            if (moved !== 'no') this.relabels.set(meetingId, (this.relabels.get(meetingId) ?? 0) + 1);
            // Nobody reviews anywhere yet: this computer does from now on, as when the review window opens for the first time.
            if (moved === 'yes' && this.reviewer() === 'none') await this.claimReviewer();
            return result;
        });
    }

    // ---- re-keying for a pure speaker relabel -----------------------------------------------------------------------------------
    // Only inside `relabel` (the lock is held): a remake that names a speaker changes the heading and the words of actions that were
    // already decided. Their record is keyed by a fingerprint of both, so it is re-keyed to the relabelled form AFTER the note is written.
    // A failure or crash in between leaves a note that is a pure relabel of its record: `healRelabels` re-keys it at the next read, so a
    // pure relabel is never "changed" and never offered again.

    /**
     * Self-heal: a decided action whose note line differs from its record only by speaker labels that were confirmed (Speaker N became
     * the name, in its heading and/or words) is the same action: its record is re-keyed to the line as it is. Covers a remake whose
     * re-key failed or never ran after the note was written, and a note relabelled by hand. Under the lock. Anything else, also a line
     * the person edited, is left to the normal "Changed since sent".
     */
    private async healRelabels(meetingId: string, lines: ReadonlyArray<Pick<ActionLine, 'blockId' | 'text' | 'due' | 'heading' | 'ownerKind'>>, from: MeetingActionsLedger = this.store.get(), readOnly = false): Promise<MeetingActionsLedger> {
        const confirmed = this.confirmedNames(meetingId);
        if (confirmed.length === 0) return from;
        const mine = this.myNames();
        // Every substitution at once, as the remake did: the newest name of each label, and each older name in turn for one label.
        const newest = new Map<string, string>();
        for (const c of confirmed) { const one = namedLabels([c]); if (one.size > 0) newest.set(c.label.trim(), one.get(c.label.trim())!); }
        const maps = [newest, ...confirmed.flatMap((c) => { const one = namedLabels([c]); return one.size > 0 && newest.get(c.label.trim()) !== one.get(c.label.trim()) ? [new Map([...newest, ...one])] : []; })];
        let ledger = from;
        const logs: LogRecord[] = [];
        const seqBefore = this.seq;
        this.seq = Math.max(this.seq, ledger.lastSeq);
        for (const line of lines) {
            if (!line.blockId) continue;
            const key = lineKey(meetingId, line.blockId);
            const rev = currentRevision(ledger, key);
            if (!rev) continue;
            const now = await actionFingerprint(line, rev.kind, rev.claimed === true);
            if (now === rev.fingerprint) continue;
            let same = false;
            for (const named of maps) {
                if (relabelText(rev.text, named) !== line.text) continue;
                const before = new Set([line.heading, ...[...named].filter(([, name]) => ownerHeading(name, mine) === line.heading).map(([label]) => label)]);
                for (const heading of before) {
                    if (await actionFingerprint({ ...line, text: rev.text, heading }, rev.kind, rev.claimed === true) === rev.fingerprint) { same = true; break; }
                }
                if (same) break;
            }
            if (!same) continue;
            const revision = rekeyedRevision(ledger, key, rev.fingerprint, now, line.text, new Date().toISOString());
            if (!revision) continue;
            const log: LogRecord = { seq: ++this.seq, key, revision };
            ledger = appendRevision(ledger, key, revision, log.seq);
            logs.push(log);
        }
        if (readOnly) { this.seq = seqBefore; return ledger; }
        // The healed record is what this read goes by, saved or not; saving it is only so the next read has nothing to do.
        if (logs.length > 0 && this.reviewer() === 'this') {
            const saved = await this.store.save(ledger, logs).catch((e: unknown) => err<MeetingActionsLedger>(e instanceof Error ? e.message : 'save-failed'));
            if (!saved.ok) logger.warn('MeetingActions', `A relabelled action could not be re-keyed now (${saved.error}); it is read as unchanged and tried again later`);
        }
        return ledger;
    }

    /** Decided actions of a meeting whose current revision is settled, and so could be re-keyed. */
    rekeyCandidates(meetingId: string): Set<string> {
        const start = lineKey(meetingId, '');
        const ledger = this.store.get();
        const quarantined = new Set(ledger.quarantine);
        return new Set(Object.keys(ledger.entries).filter((k) => k.startsWith(start) && !quarantined.has(k) && rekeyedRevision(ledger, k, currentRevision(ledger, k)?.fingerprint ?? '', 'x', '', '') !== null).map((k) => k.slice(start.length)));
    }

    /** The actions whose stored fingerprint is exactly the one made from the line as it was, so only the label differs. */
    async rekeyVerified(meetingId: string, items: readonly Renamed[]): Promise<Set<string>> {
        const ledger = this.store.get();
        const out = new Set<string>();
        for (const it of items) {
            const rev = currentRevision(ledger, lineKey(meetingId, it.blockId));
            if (rev && await actionFingerprint(it.before, rev.kind, rev.claimed === true) === rev.fingerprint) out.add(it.blockId);
        }
        return out;
    }

    /** Re-key every item, in one save, or none of them (the first that does not check stops it). */
    async rekeyNow(meetingId: string, items: readonly Renamed[]): Promise<Result<void>> {
        try { return await this.rekeyUnsafe(meetingId, items); } catch (e) { return err(e instanceof Error ? e.message : 'rekey-failed'); }
    }

    private async rekeyUnsafe(meetingId: string, items: readonly Renamed[]): Promise<Result<void>> {
        if (items.length === 0) return ok(undefined);
        let ledger = this.store.get();
        const logs: LogRecord[] = [];
        this.seq = Math.max(this.seq, ledger.lastSeq);
        for (const it of items) {
            const key = lineKey(meetingId, it.blockId);
            const rev = currentRevision(ledger, key);
            if (!rev) return err(STATUS_CHANGED);
            const [from, to] = [it.before, it.after];
            const [oldPrint, newPrint] = [await actionFingerprint(from, rev.kind, rev.claimed === true), await actionFingerprint(to, rev.kind, rev.claimed === true)];
            const revision = rekeyedRevision(ledger, key, oldPrint, newPrint, to.text, new Date().toISOString());
            if (!revision) return err(STATUS_CHANGED);
            const log: LogRecord = { seq: ++this.seq, key, revision };
            ledger = appendRevision(ledger, key, revision, log.seq);
            logs.push(log);
        }
        const saved = await this.store.save(ledger, logs);
        return saved.ok ? ok(undefined) : err(saved.error);
    }

    /**
     * Where each action of a meeting stands in the record, for "Tell this note what changed": its latest revision, whether a Google task
     * was made for it (sent, or on its way), and whether the line as it is now has a final decision.
     */
    lineStatuses(meetingId: string, lines: readonly ActionLine[]): Promise<Result<Map<string, LineStatus>>> {
        return this.serial(async () => {
            const no = await this.cannotTell();
            return no !== null ? err(no) : ok(await this.statusesNow(meetingId, lines));
        });
    }

    /**
     * For a list that is only shown: the lines the person dismissed and the ones handed to Google Tasks, by line key. Saves nothing. On a
     * computer that is not the reviewing one the record is read as it was synced; an old copy only leaves more on the list.
     */
    standings(meetings: ReadonlyArray<{ meetingId: string; lines: readonly ActionLine[] }>): Promise<Result<Map<string, LineStanding>>> {
        return this.serial(async () => {
            let ledger: MeetingActionsLedger;
            if (this.reviewer() === 'this') {
                const no = await this.cannotTell();
                if (no !== null) return err(no);
                ledger = this.store.get();
            } else {
                try {
                    const data = (await this.plugin.loadData()) as Record<string, unknown> | null;
                    const read = decodeLedger(data?.[MEETING_ACTIONS_KEY]);
                    if (read.status !== 'ok') return err('meeting-actions-ledger-corrupt');
                    ledger = read.ledger;
                } catch { return err('meeting-actions-ledger-corrupt'); }
            }
            const out = new Map<string, LineStanding>();
            for (const m of meetings) {
                ledger = await this.healRelabels(m.meetingId, m.lines, ledger, true);
                for (const line of m.lines) {
                    if (!line.blockId) continue;
                    const key = lineKey(m.meetingId, line.blockId);
                    const rev = currentRevision(ledger, key);
                    if (!rev || ledger.quarantine.includes(key)) continue;
                    // Decided for the line as it was: an edited one is open again, on its way to Google Tasks or not
                    if (rev.fingerprint !== await actionFingerprint(line, rev.kind, rev.claimed === true)) continue;
                    if (rev.state === 'dismissed') out.set(key, { state: 'dismissed' });
                    else if (rev.exportId && (rev.state === 'sent' || rev.state === 'queued')) out.set(key, { state: 'sent', exportId: rev.exportId, ...(rev.done ? { done: true as const } : {}), ...(rev.project ? { project: true as const } : {}) });
                }
            }
            return ok(out);
        });
    }

    /** One pass over the outbox per call (a Set of this meeting's block ids), kept local so the next call sees the outbox as it is then. */
    private async statusesNow(meetingId: string, lines: ReadonlyArray<Pick<ActionLine, 'blockId' | 'text' | 'due' | 'heading' | 'ownerKind'>>): Promise<Map<string, LineStatus>> {
        const ledger = await this.healRelabels(meetingId, lines);
        const outbox = new Set(this.meetingTasks().flatMap((t) => (t.meetingId === meetingId && t.blockId ? [t.blockId] : [])));
        const out = new Map<string, LineStatus>();
        for (const line of lines) {
            if (!line.blockId) continue;
            const key = lineKey(meetingId, line.blockId);
            const rev = currentRevision(ledger, key);
            const fingerprint = await actionFingerprint(line, rev?.kind ?? 'next_action', rev?.claimed === true);
            const revisions = ledger.entries[key]?.revisions ?? [];
            out.set(line.blockId, {
                rev: rev?.rev ?? 0, state: rev?.state ?? null, final: isFinal(rev, fingerprint) || ledger.quarantine.includes(key),
                sent: revisions.some((r) => r.state === 'sent' || r.state === 'queued') || outbox.has(line.blockId),
            });
        }
        return out;
    }

    /**
     * The one critical section of "Tell this note what changed", under the same lock as every send and decision: every affected line's
     * record is first checked against what its card was made from (`checks`; on a retry, a line this save already decided must carry
     * exactly the revision it wrote), and only then `body` runs, with `decide` for the dismiss / not-mine decisions, which reports the
     * revisions it wrote. A send cannot slip in between the check and the note
     * edit `body` makes. Any line that moved on: STATUS_CHANGED, and `body` does not run.
     */
    withCheckedLines<T>(meetingId: string, checks: readonly LineCheck[], body: (decide: (items: readonly NoteDecision[]) => Promise<Result<DecisionReceipt[]>>) => Promise<Result<T>>): Promise<Result<T>> {
        return this.serial(async () => {
            const no = await this.cannotTell();
            if (no !== null) return err(no);
            const ledger = this.store.get();
            const outbox = new Set(this.meetingTasks().flatMap((t) => (t.meetingId === meetingId && t.blockId ? [t.blockId] : [])));
            for (const c of checks) {
                const key = lineKey(meetingId, c.blockId);
                const rev = currentRevision(ledger, key);
                const sent = (ledger.entries[key]?.revisions ?? []).some((r) => r.state === 'sent' || r.state === 'queued') || outbox.has(c.blockId);
                if (ledger.quarantine.includes(key) || sent !== c.expect.sent) return err(STATUS_CHANGED);
                const as = c.written
                    ? rev !== undefined && rev.rev === c.written.rev && rev.fingerprint === c.written.fingerprint
                    : (rev?.rev ?? 0) === c.expect.rev && (rev?.state ?? null) === c.expect.state;
                if (!as) return err(STATUS_CHANGED);
            }
            return body((items) => this.decideNow(meetingId, items));
        });
    }

    /**
     * Record dismiss / not mine for lines changed through "Tell this note what changed", under the same lock as every decision. Each binds
     * the line as it will be once the note is edited. Nothing is written when any line's record moved on since `expect` was read (it was
     * sent meanwhile, say): STATUS_CHANGED. The same decision for the same line again is nothing to do, so a retry is safe.
     */
    decideFromNote(meetingId: string, items: readonly NoteDecision[]): Promise<Result<void>> {
        return this.serial(async () => {
            const no = await this.cannotTell();
            if (no !== null) return err(no);
            const r = await this.decideNow(meetingId, items);
            return r.ok ? ok(undefined) : err(r.error);
        });
    }

    /** Writes the decisions; reports exactly the revisions written (none for a decision already there). */
    private async decideNow(meetingId: string, items: readonly NoteDecision[]): Promise<Result<DecisionReceipt[]>> {
        let ledger = this.store.get();
        const logs: LogRecord[] = [];
        const todo: Array<{ key: string; blockId: string; revision: Omit<Revision, 'rev'> }> = [];
        for (const item of items) {
            const key = lineKey(meetingId, item.blockId);
            const rev = currentRevision(ledger, key);
            const kind: ActionKind = rev?.kind ?? 'next_action';
            const claimed = rev?.claimed === true;
            const fingerprint = await actionFingerprint(item.line, kind, claimed);
            const state = item.decision === 'dismiss' ? 'dismissed' : 'not-mine';
            if (rev && rev.decision === item.decision && rev.state === state && rev.fingerprint === fingerprint) continue;
            if ((rev?.rev ?? 0) !== item.expect.rev || (rev?.state ?? null) !== item.expect.state || ledger.quarantine.includes(key)) return err(STATUS_CHANGED);
            todo.push({ key, blockId: item.blockId, revision: { fingerprint, text: item.line.text, decision: item.decision, state, kind, at: new Date().toISOString(), ...(claimed ? { claimed: true as const } : {}) } });
        }
        if (todo.length === 0) return ok([]);
        if (this.reviewer() === 'none') await this.claimReviewer();
        this.seq = Math.max(this.seq, ledger.lastSeq);
        const receipts: DecisionReceipt[] = [];
        for (const t of todo) {
            const log: LogRecord = { seq: ++this.seq, key: t.key, revision: t.revision };
            ledger = appendRevision(ledger, t.key, t.revision, log.seq);
            logs.push(log);
            receipts.push({ blockId: t.blockId, rev: currentRevision(ledger, t.key)!.rev, fingerprint: t.revision.fingerprint });
        }
        const saved = await this.store.save(ledger, logs);
        return saved.ok ? ok(receipts) : err(saved.error);
    }

    private outdated(selected: readonly Selection[]): boolean {
        return selected.some(({ meeting }) => meeting.meetingId !== null && (meeting.relabels ?? 0) !== (this.relabels.get(meeting.meetingId) ?? 0));
    }

    private async record(sel: Selection, decision: Decision, state: Revision['state'], patch: Partial<Revision> = {}): Promise<{ ledger: MeetingActionsLedger; log: LogRecord } | null> {
        const { row, meeting } = sel;
        if (!meeting.meetingId || row.key === '') return null;
        const kind: ActionKind = sel.kind ?? currentRevision(this.store.get(), row.key)?.kind ?? 'next_action';
        const claimed = sel.claimed === true || currentRevision(this.store.get(), row.key)?.claimed === true;
        const fingerprint = await actionFingerprint(row.line, kind, claimed);
        const revision: Omit<Revision, 'rev'> = { fingerprint, text: row.line.text, decision, state, kind, at: new Date().toISOString(), ...(claimed ? { claimed: true as const } : {}), ...patch };
        return { ledger: this.store.get(), log: { seq: ++this.seq, key: row.key, revision } };
    }

    /** Dismiss, or mark as not mine: a final decision for the line as it is now. */
    settle(selected: readonly Selection[], decision: 'dismiss' | 'not-mine'): Promise<Result<void>> {
        return this.serial(() => this.settleNow(selected, decision));
    }

    private async settleNow(selected: readonly Selection[], decision: 'dismiss' | 'not-mine'): Promise<Result<void>> {
        if (this.reviewer() !== 'this') return err('meeting-actions-other-device');
        if (this.outdated(selected)) return err(ACTIONS_CHANGED);
        let ledger = this.store.get();
        // Decided in another window since this one read: nothing of this press is written
        if (selected.some(({ row }) => decidedSince(ledger, row.key, row.seen))) return err(STATUS_CHANGED);
        const logs: LogRecord[] = [];
        for (const sel of selected) {
            const made = await this.record(sel, decision, decision === 'dismiss' ? 'dismissed' : 'not-mine');
            if (!made) continue;
            ledger = appendRevision(ledger, made.log.key, made.log.revision, made.log.seq);
            logs.push(made.log);
        }
        return logs.length === 0 ? ok(undefined) : this.store.save(ledger, logs);
    }


    /**
     * Raise an action on a person's agenda: the same final "dismiss" as `settle`, for one row, and the receipt of the revision it wrote, which
     * `undoRaise` needs. The topic is written BEFORE this is called, so a failure here leaves the matter on the agenda and the action open.
     */
    async dismissForRaise(sel: Selection): Promise<Result<DecisionReceipt>> {
        const done = await this.dismissAll([sel]);
        return done.ok ? ok(done.value[0].receipt) : done;
    }

    /** "Nothing to track here" for one note: every action of its meeting that waits for the person, dismissed in one write. Hold the note's mark first while Undo is offered. */
    async clearMeeting(notePath: string): Promise<Result<Dismissed[]>> {
        const model = await this.open();
        if (!model.ok) return err(model.error);
        const m = model.value.meetings.find((x) => x.notePath === notePath);
        const open = m ? m.rows.filter((r) => r.state === 'open' && r.ownerKind !== 'other') : [];
        if (!m || open.length === 0) return err(STATUS_CHANGED);
        return this.dismissAll(open.map((row) => ({ meeting: m, row })));
    }

    /** Dismiss these actions in one write, with the receipt of each, so {@link undoDismissed} can reopen them together. */
    dismissAll(selected: readonly Selection[]): Promise<Result<Dismissed[]>> {
        return this.serial(async () => {
            if (this.reviewer() !== 'this') return err('meeting-actions-other-device');
            if (this.outdated(selected)) return err(ACTIONS_CHANGED);
            let ledger = this.store.get();
            const logs: LogRecord[] = [];
            const done: Dismissed[] = [];
            for (const sel of selected) {
                // Only an action that is still open: one sent or decided on since the window read it keeps that decision, and nothing is written.
                if (rowStatus(ledger, sel.row.key, sel.row.fingerprint) !== 'open') return err(STATUS_CHANGED);
                const made = await this.record(sel, 'dismiss', 'dismissed');
                if (!made || !sel.row.line.blockId) return err(STATUS_CHANGED);
                ledger = appendRevision(ledger, made.log.key, made.log.revision, made.log.seq);
                logs.push(made.log);
                done.push({ sel, receipt: { blockId: sel.row.line.blockId, rev: currentRevision(ledger, made.log.key)!.rev, fingerprint: made.log.revision.fingerprint } });
            }
            if (done.length === 0) return err(STATUS_CHANGED);
            const saved = await this.store.save(ledger, logs);
            return saved.ok ? ok(done) : err(saved.error);
        });
    }

    /**
     * Reopen actions that `dismissAll` or `dismissForRaise` dismissed, all of them or none. The record only grows (an older version of the plugin treats an unknown value as
     * damage), so Undo adds one more entry in the existing shape: state `failed`, code `undone`, a fingerprint that matches no line. The row then
     * reads as open again, nothing reads it as a failed send (it has no export id), and the speaker-rename protection of the action is kept.
     * Only when the latest entry of each is the one that was made then, with the same two refusals as `settle`.
     */
    undoDismissed(dismissed: readonly Dismissed[]): Promise<Result<void>> {
        return this.serial(async () => {
            if (this.reviewer() !== 'this') return err('meeting-actions-other-device');
            if (this.outdated(dismissed.map((d) => d.sel))) return err(ACTIONS_CHANGED);
            let ledger = this.store.get();
            this.seq = Math.max(this.seq, ledger.lastSeq);
            const logs: LogRecord[] = [];
            for (const { sel, receipt } of dismissed) {
                const key = sel.row.key;
                const rev = currentRevision(ledger, key);
                if (key === '' || !rev || ledger.quarantine.includes(key) || rev.rev !== receipt.rev || rev.fingerprint !== receipt.fingerprint || rev.state !== 'dismissed') return err(STATUS_CHANGED);
                const log: LogRecord = {
                    seq: ++this.seq, key,
                    revision: { fingerprint: `undone:${rev.fingerprint}`, text: rev.text, decision: 'dismiss', state: 'failed', kind: rev.kind, code: 'undone', at: new Date().toISOString(), ...(rev.claimed ? { claimed: true as const } : {}) },
                };
                ledger = appendRevision(ledger, key, log.revision, log.seq);
                logs.push(log);
            }
            return this.store.save(ledger, logs);
        });
    }

    undoRaise(sel: Selection, receipt: DecisionReceipt): Promise<Result<void>> {
        return this.undoDismissed([{ sel, receipt }]);
    }

    /** One export in flight per action; a line already sent is not sent again unless it changed since. */
    private async alreadySent(ledger: MeetingActionsLedger, sel: Selection): Promise<boolean> {
        const latest = currentRevision(ledger, sel.row.key);
        if (!latest) return false;
        if (latest.state === 'queued') return true;
        return latest.state === 'sent' && latest.fingerprint === await actionFingerprint(sel.row.line, sel.kind ?? 'next_action', sel.claimed === true || latest.claimed === true);
    }

    /** Send the selected actions: ledger first (queued, with export ids), then the outbox commit, then the send. */
    send(selected: readonly Selection[], today = new Date().toISOString().slice(0, 10)): Promise<Result<SendOutcome>> {
        return this.serial(() => this.sendNow(selected, today));
    }

    private async sendNow(selected: readonly Selection[], today: string): Promise<Result<SendOutcome>> {
        if (this.reviewer() !== 'this') return err('meeting-actions-other-device');
        if (!this.canSend()) return err('meeting-actions-needs-tasks');
        if (this.outdated(selected)) return err(ACTIONS_CHANGED);
        const s = this.plugin.settings;
        const mainList = meetingActionsDestination(s).id;
        const waitList = meetingWaitingDestination(s).id;
        let ledger = this.store.get();
        const logs: LogRecord[] = [];
        const tasks: Array<Omit<ApprovedTask, 'state'>> = [];
        const refused: Array<{ key: string; code: string }> = [];
        const made = new Map<string, FiledProject>();
        // An action on its way or sent as it stands is passed over below; any other decision made since this window read refuses the press,
        // before anything is written.
        for (const sel of selected) {
            if (decidedSince(ledger, sel.row.key, sel.row.seen) && !await this.alreadySent(ledger, sel)) return err(STATUS_CHANGED);
        }
        for (const sel of selected) {
            const { row, meeting } = sel;
            if (!meeting.meetingId || !row.line.blockId || row.key === '') continue;
            const kind: ActionKind = sel.kind ?? 'next_action';
            // A stale window or a double submit must not queue a second export
            if (await this.alreadySent(ledger, sel)) continue;
            const choice = sel.as;
            // The window offers a choice only while this is on and only on the person's own or unowned action; a caller that skips that is refused.
            if (choice && (!s.meetingActionChoices || kind !== 'next_action' || row.ownerKind === 'other')) { refused.push({ key: row.key, code: 'meeting-choices-off' }); continue; }
            const someday = choice?.kind === 'someday' ? somedayDestination(s) : null;
            if (choice?.kind === 'someday' && !someday) { refused.push({ key: row.key, code: 'someday-list-missing' }); continue; }
            const exportId = newTaskId();
            const entry = await this.record({ ...sel, kind }, 'send', 'queued', { exportId, ...(choice?.kind === 'project' ? { project: true as const } : {}) });
            if (!entry) continue;
            // The result is written first: a stop after it leaves the action open with its result in the project, never in neither place.
            let step = '';
            let project: FiledProject | null = null;
            if (choice?.kind === 'project') {
                const checked = checkStep(choice.step);
                const filed = checked.ok ? await fileResult(this.plugin, choice.project, { words: row.line.text, due: row.line.due, meetingPath: meeting.notePath, blockId: row.line.blockId }, made) : checked;
                if (!checked.ok || !filed.ok) { refused.push({ key: row.key, code: filed.ok ? 'meeting-step-invalid' : filed.error }); continue; }
                step = checked.value;
                project = filed.value;
            }
            ledger = appendRevision(ledger, entry.log.key, entry.log.revision, entry.log.seq);
            logs.push(entry.log);
            const linked = { linkOn: s.meetingActionsNoteLink, filingOn: noteFilingOn(s), vaultName: this.plugin.app.vault.getName() };
            const link = taskNoteLink(project ? { ...linked, meetingId: project.aioId, path: project.path } : { ...linked, meetingId: meeting.meetingId, path: meeting.notePath });
            const wire = meetingTaskWire({ text: project ? step : row.line.text, owner: row.line.heading, kind, title: meeting.title, recorded: meeting.recorded, at: row.line.at, due: project || someday ? undefined : row.line.due, noteLink: link, today, why: row.line.why });
            const listId = someday ? someday.id : kind === 'waiting_for' ? waitList : mainList;
            const chosen = someday ? somedayTask(wire.title, meeting.notePath, wire) : project ? stepTask({ step, words: row.line.text, project, wire }) : { text: wire.title, kind, sourcePath: meeting.notePath, wire };
            tasks.push({
                // Key order is kept as it always was for an ordinary send
                id: exportId, text: chosen.text, context: '', sourcePath: chosen.sourcePath, sourceHash: await sha256Hex(new TextEncoder().encode(`${chosen.sourcePath}\n${row.line.text}`).buffer),
                keys: [`meeting-action:${exportId}`], routingMode: 'routed', kind: chosen.kind, destination: { type: 'list', listId }, target: { listId }, wire: chosen.wire,
                ...(chosen.projectId ? { projectId: chosen.projectId } : {}),
                ...(wire.due ? { due: wire.due } : {}), needsDateAtApproval: false, source: 'meeting-action', meetingId: meeting.meetingId, blockId: row.line.blockId,
            });
        }
        const news = [...made.entries()].map(([, p]) => ({ name: p.name, aioId: p.aioId }));
        const extra = { ...(refused.length > 0 ? { refused } : {}), ...(news.length > 0 ? { made: news } : {}) };
        if (tasks.length === 0) return ok({ sent: 0, ...extra });
        // The queued revisions are durable BEFORE the commit: a crash between the two is repaired on the next open, never re-sent.
        const saved = await this.store.save(ledger, logs);
        if (!saved.ok) return err(saved.error);
        const notes = [...new Set(tasks.map((t) => t.sourcePath))];
        const dispositions = await Promise.all(notes.map(async (path) => ({ sourcePath: path, sourceHash: await sha256Hex(new TextEncoder().encode(path).buffer), markSwept: false })));
        const out = await commitReview(this.plugin, { tasks, dispositions });
        if (out.error && out.stoppedAt === 'persist') {
            logger.warn('MeetingPipeline', `The send could not be committed: ${out.error}`);
            return err(out.error);
        }
        return ok({ sent: tasks.length, ...extra });
    }

    /** Stamp a fresh `^aio-` id on a line that has none (insertion only, through the reviewed write seam). */
    async giveId(notePath: string, lineText: string): Promise<Result<void>> {
        if (this.reviewer() !== 'this') return err('meeting-actions-other-device');
        const file = this.plugin.app.vault.getAbstractFileByPath(notePath);
        if (!(file instanceof TFile)) return err('plaud-process-note-changed');
        const text = await this.plugin.app.vault.read(file);
        const id = Array.from({ length: 6 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
        const edited = await applyNoteEdit(this.plugin, {
            kind: 'composite', filePath: notePath, baseline: text,
            recompute: (current) => {
                const parsed = actionsForWrite(current, this.myNames(), false);
                if (!parsed.ok) return err(parsed.error);
                const hit = parsed.value.lines.find((l) => l.text === lineText && !l.blockId);
                if (!hit) return err('plaud-process-note-changed');
                const lines = current.split('\n');
                const at = hit.line - 1;
                lines[at] = `${lines[at].replace(/\s+$/, '')} ^aio-${id}`;
                return ok({ content: lines.join('\n') });
            },
            // The person just pressed "Give it an id" on this very line, and what is added is an invisible id at its end: a wall of diff
            // for that would be noise. The protected-folder and changed-since-read guards still apply.
        }, { review: false });
        return edited.ok ? ok(undefined) : err(edited.error);
    }

    /** Bring the ledger up to date after the outbox sent (called by the window once `sendApproved` finished). */
    afterSend(): Promise<void> {
        return this.serial(() => this.afterSendNow());
    }

    private async afterSendNow(): Promise<void> {
        const synced = await this.syncWithOutbox();
        if (!synced.ok) logger.warn('MeetingPipeline', `The actions record could not be updated after the send (${synced.error})`);
    }
}
