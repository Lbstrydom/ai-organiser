/**
 * Committing a reviewed sweep: the durable approval record (outbox) and its four ordered steps.
 *
 *   1. persist the record (approved tasks and the source dispositions) in plugin data;
 *   2. write this run's section into the report note (skipped when there are zero approved tasks);
 *   3. mark the items `reported`, and mark swept the sources whose disposition says so;
 *   4. export only `reported` items to Google Tasks (a separate, optional step).
 *
 * Every step is repeatable. After a crash `repairApprovals` reads the report note, compares the
 * task ids actually present with the record, and finishes whatever is missing; a section that is
 * partial, has extras or is malformed is a conflict that stops, names the note and writes nothing.
 * Source notes are never modified.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { PLUGIN_SECRET_IDS } from '../../core/secretIds';
import { assertWritable } from '../../core/protectedPaths';
import { isFeatureEnabled } from '../featureService';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { validateScriptUrl } from '../appsScriptClient';
import { logger } from '../../utils/logger';
import { dropMeetingIndex } from '../rhythm/personMeetings';
import { buildSnapshot } from './noteSnapshot';
import { guardSnapshot, policyRevisionOf, type SweepPolicy } from './sweepGuard';
import {
    applyDispositions,
    markReported,
    newApproval,
    pendingApprovals,
    pruneApprovals,
    type ApprovalRecord,
    type ApprovedTask,
    type Disposition,
} from './sweepLedger';
import { addItemKeys, dropAlreadyReported, recordReportedItems, removeItemKeys } from './sweepItemIdentity';
import { appendSection, reconcileReport, renderSection, tickDone, validateReportPath, RUN_ID_PATTERN } from './sweepReport';
import { exportApproved, approvedBeyondConfigured, pingTasksScript, type ExportSummary, type SourceCheck } from './tasksExportService';
import { configuredListIds } from './tasksScriptSelect';
import { resolveTasksLists, type ExportContext } from './tasksRouting';
import { refreshTaskStatus, type RefreshOutcome } from './tasksStatusService';
import { recordExportOperation } from './sweepOperations';
import { heldMirrorPaths, isCaptureActive, isHeldMirrorLoaded } from '../captureInbox/heldMirror';
import { withHeldPaths } from '../captureInbox/capturePolicy';
import { captureSetupConfirmed } from '../captureInbox/captureConfig';
import { heldForMeeting } from '../meetingPipeline/join/meetingHold';
import { FIXED } from '../../core/fixedValues';

/**
 * Approval mutations run one at a time. A rollback after a failed save restores a snapshot, which is
 * only safe if no other commit slipped in between; serialising removes that window.
 */
let exclusive: Promise<unknown> = Promise.resolve();
export function runExclusive<T>(job: () => Promise<T>): Promise<T> {
    const run = exclusive.then(job, job);
    exclusive = run.catch(() => undefined);
    return run;
}

export function sweepPolicy(plugin: AIOrganiserPlugin): SweepPolicy {
    const s = plugin.settings;
    return {
        excludedFolders: s.sweepExcludedFolders,
        excludedTags: s.sweepExcludedTags,
        excludedProperties: s.sweepExcludedProperties,
        excludedTerms: s.sweepExcludedTerms,
        protectedFolders: s.protectedFolders,
        maxNoteChars: FIXED.sweepHoldChars,
    };
}

/**
 * The policy the SWEEP runs under: the base policy, plus every note the capture inbox still holds (not yet
 * accepted), so the sweep waits for Accept instead of reading a raw note whose text is about to change.
 * Fails closed: if the capture feature is on and set up but its journal has not loaded, the whole inbox is held out.
 * With the capture feature off, or on but not yet set up (`captureSetupConfirmed`), this is exactly `sweepPolicy`.
 */
export function sweepRunPolicy(plugin: AIOrganiserPlugin): SweepPolicy {
    return withCaptureHold(plugin, sweepPolicy(plugin));
}

/**
 * The capture hold applied to any base policy: the saved one for a run, or a setup wizard's draft for its preview, so the
 * preview and the run keep out the same held notes. `inbox` is the folders held out while the journal is still loading.
 */
export function withCaptureHold(plugin: AIOrganiserPlugin, base: SweepPolicy, inbox: readonly string[] = plugin.settings.sweepInboxFolders): SweepPolicy {
    // A note that waits for its meeting is held whether or not the capture inbox is used.
    return withCaptures(plugin, withHeldPaths(base, [...heldForMeeting(plugin)]), inbox);
}

function withCaptures(plugin: AIOrganiserPlugin, base: SweepPolicy, inbox: readonly string[]): SweepPolicy {
    if (!isCaptureActive() || !captureSetupConfirmed(plugin.settings)) return base;
    if (!isHeldMirrorLoaded()) return { ...base, excludedFolders: [...base.excludedFolders, ...inbox] };
    return withHeldPaths(base, heldMirrorPaths());
}

export function newRunId(): string {
    return `run-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function newTaskId(): string {
    return `aio-${crypto.randomUUID()}`;
}

async function save(plugin: AIOrganiserPlugin): Promise<Result<void>> {
    try {
        await plugin.saveSettings();
        return ok(undefined);
    } catch (e) {
        logger.error('Sweep', 'Could not save sweep data', e);
        return err('write-failed');
    }
}

function replaceRecord(plugin: AIOrganiserPlugin, record: ApprovalRecord): void {
    const list = plugin.settings.sweepApprovals;
    const i = list.findIndex((r) => r.runId === record.runId);
    if (i === -1) list.push(record);
    else list[i] = record;
}

/**
 * Save a record durably. The live settings only keep the new state when the save succeeded; on
 * failure they are put back, so recovery decisions (which read the live settings) never rest on a
 * checkpoint that was not written.
 */
/**
 * What an export changes in a record is the state of its tasks. Merge only that into the record as it is
 * NOW, so a rename or another commit that touched the same record during the network calls is kept.
 */
export function mergeExportStates(current: ApprovalRecord | undefined, incoming: ApprovalRecord): ApprovalRecord {
    if (!current) return incoming;
    return {
        ...current,
        tasks: current.tasks.map((t) => {
            const next = incoming.tasks.find((x) => x.id === t.id);
            // Only an export outcome moves a task, and only a task that is waiting to be exported (or is being
            // retried): one the live record already has as exported stays exported, and one the export did not
            // reach keeps the state it has now.
            // A routed task that was tried and stays routed also carries news: its frozen target, payload and last error.
            const outcome = next && (next.state === 'exported' || next.state === 'failed' || (next.routingMode === 'routed' && next.state === 'routed' && (next.target !== undefined || next.error !== undefined)));
            // A terminal conflict is never reopened by a later write: only a task still waiting to be exported moves.
            const waiting = t.state === 'reported' || t.state === 'routed' || (t.state === 'failed' && t.error !== 'conflict');
            if (!next || !outcome || !waiting) return t;
            // Frozen target and payload, and the last read status, come from the export (they are decided there).
            return { ...t, state: next.state, error: next.error, ...(next.target ? { target: next.target } : {}), ...(next.wire ? { wire: next.wire } : {}), ...(next.source === 'meeting-action' ? { ...(next.remoteTaskId ? { remoteTaskId: next.remoteTaskId } : {}), ...(next.attemptedAt !== undefined ? { attemptedAt: next.attemptedAt } : {}) } : {}) };
        }),
    };
}

async function saveRecord(plugin: AIOrganiserPlugin, record: ApprovalRecord): Promise<Result<void>> {
    const live = plugin.settings.sweepApprovals;
    const before = [...live];
    const earlier = live.find((r) => r.runId === record.runId);
    replaceRecord(plugin, record);
    const saved = await save(plugin);
    if (saved.ok) return saved;
    // A note renamed during the save has put a list with the new paths here: that one stays, only without
    // what was never saved: this record is as it was before, or gone when it is new.
    if (plugin.settings.sweepApprovals === live) plugin.settings.sweepApprovals = before;
    else plugin.settings.sweepApprovals = plugin.settings.sweepApprovals.flatMap((r) => {
        if (r.runId !== record.runId) return [r];
        if (!earlier) return [];
        // The rename is kept: only the progress marks of the step that was not saved go back.
        const paths = new Map(r.tasks.map((t) => [t.id, t.sourcePath]));
        return [{ ...earlier, dispositions: r.dispositions, reportPath: r.reportPath, tasks: earlier.tasks.map((t) => ({ ...t, sourcePath: paths.get(t.id) ?? t.sourcePath })) }];
    });
    return saved;
}

// ─── Report note ────────────────────────────────────────────────────────────

async function writeSection(plugin: AIOrganiserPlugin, record: ApprovalRecord): Promise<Result<void>> {
    const path = validateReportPath(record.reportPath, plugin.settings.protectedFolders);
    if (!path.ok) return err(path.error);
    const section = renderSection(record.runId, record.createdAt, record.tasks.map((t) => ({ id: t.id, text: t.text, context: t.context, sourcePath: t.sourcePath, contexts: t.contexts })));
    if (!section.ok) return err(section.error);
    const vault = plugin.app.vault;
    const existing = vault.getAbstractFileByPath(path.value);
    try {
        if (!existing) {
            if (!assertWritable(plugin.settings.protectedFolders, 'create', path.value).ok) return err('protected-path');
            const slash = path.value.lastIndexOf('/');
            if (slash > 0 && !vault.getAbstractFileByPath(path.value.slice(0, slash))) await vault.createFolder(path.value.slice(0, slash));
            await vault.create(path.value, `# Inbox sweep report\n\n${section.value}\n`);
            return ok(undefined);
        }
        if (!(existing instanceof TFile)) return err('sweep-report-invalid');
        const baseline = await vault.read(existing);
        const res = await applyNoteEdit(plugin, {
            kind: 'composite',
            filePath: path.value,
            baseline,
            recompute: (latest) => {
                const next = appendSection(latest, record.runId, section.value);
                return next.ok ? ok({ content: next.value }) : err('sweep-report-conflict');
            },
        }, { review: false });
        return res.ok ? ok(undefined) : err(res.error);
    } catch (e) {
        logger.error('Sweep', 'Could not write the sweep report', e);
        return err('write-failed');
    }
}

// ─── The four steps ─────────────────────────────────────────────────────────

export interface CommitInput {
    tasks: ReadonlyArray<Omit<ApprovedTask, 'state'>>;
    dispositions: readonly Disposition[];
}

export interface CommitOutcome {
    record: ApprovalRecord;
    /** Approved tasks left out because the same item was already added from that note (or repeated in the batch) */
    duplicates?: number;
    /** Set when a step stopped; the record is saved and a later run can finish it */
    stoppedAt?: 'persist' | 'report' | 'ledger';
    error?: string;
}

/** Steps 1 to 3 for a freshly reviewed run. */
export function commitReview(plugin: AIOrganiserPlugin, input: CommitInput): Promise<CommitOutcome> {
    return runExclusive(() => commitReviewGuarded(plugin, input));
}

async function commitReviewGuarded(plugin: AIOrganiserPlugin, input: CommitInput): Promise<CommitOutcome> {
    try {
        return await commitReviewUnsafe(plugin, input);
    } catch (e) {
        logger.error('Sweep', 'Commit failed', e);
        const record = newApproval({ runId: newRunId(), now: new Date().toISOString(), reportPath: plugin.settings.sweepReportPath, tasks: input.tasks, dispositions: input.dispositions });
        return { record, stoppedAt: 'persist', error: 'write-failed' };
    }
}

async function commitReviewUnsafe(plugin: AIOrganiserPlugin, rawInput: CommitInput): Promise<CommitOutcome> {
    // An item already added from its note is never added twice: not to the report, not to the export.
    const { kept, dropped } = dropAlreadyReported(rawInput.tasks, plugin.settings.sweepReportedItems, plugin.settings.sweepApprovals);
    const input: CommitInput = { ...rawInput, tasks: kept };
    const out = await commitFiltered(plugin, input);
    return dropped > 0 ? { ...out, duplicates: dropped } : out;
}

async function commitFiltered(plugin: AIOrganiserPlugin, input: CommitInput): Promise<CommitOutcome> {
    const path = validateReportPath(plugin.settings.sweepReportPath, plugin.settings.protectedFolders);
    const runId = newRunId();
    let record = newApproval({
        runId,
        now: new Date().toISOString(),
        reportPath: path.ok ? path.value : plugin.settings.sweepReportPath,
        listId: isFeatureEnabled(plugin.settings, 'google-tasks-export') ? plugin.settings.tasksListId || undefined : undefined,
        tasks: input.tasks,
        dispositions: input.dispositions,
    });
    if (!RUN_ID_PATTERN.test(runId)) return { record, stoppedAt: 'persist', error: 'invalid-run-id' };
    if (!path.ok && input.tasks.length > 0) return { record, stoppedAt: 'persist', error: path.error };

    // 1. persist before anything else: edited proposals cannot be regenerated
    const saved = await saveRecord(plugin, record);
    if (!saved.ok) return { record, stoppedAt: 'persist', error: saved.error };
    return finishLocked(plugin, record);
}

/** The same as `finishRecord`, for callers that already hold the exclusive lock. */
const finishLocked = (plugin: AIOrganiserPlugin, record: ApprovalRecord): Promise<CommitOutcome> => finishUnsafe(plugin, record);

/** Steps 2 and 3, repeatable. Used by the first commit and by recovery. Never throws. */
export function finishRecord(plugin: AIOrganiserPlugin, start: ApprovalRecord): Promise<CommitOutcome> {
    return runExclusive(() => finishUnsafe(plugin, start));
}

async function finishUnsafe(plugin: AIOrganiserPlugin, start: ApprovalRecord): Promise<CommitOutcome> {
    let record = start;
    // The step awaits (the note write, the saves): a rename in that window remaps the stored record, so each step
    // works from the stored record as it is NOW, not from the copy this call started with.
    const live = (r: ApprovalRecord): ApprovalRecord => plugin.settings.sweepApprovals.find((x) => x.runId === r.runId) ?? r;
    let stage: 'report' | 'ledger' = 'report';
    try {
        if (!record.reportDone) {
            const existing = plugin.app.vault.getAbstractFileByPath(record.reportPath);
            let state: 'done' | 'redo' | 'conflict' = 'redo';
            if (existing instanceof TFile) {
                state = reconcileReport(await plugin.app.vault.read(existing), record.runId, record.tasks.map((t) => t.id));
            }
            if (state === 'conflict') return { record, stoppedAt: 'report', error: 'sweep-report-conflict' };
            if (state === 'redo') {
                const written = await writeSection(plugin, record);
                if (!written.ok) return { record, stoppedAt: 'report', error: written.error };
            }
            const next = markReported(live(record));
            const saved = await saveRecord(plugin, next);
            if (!saved.ok) return { record, stoppedAt: 'report', error: saved.error };
            record = next;
        }
        if (!record.ledgerDone) {
            stage = 'ledger';
            record = live(record);
            const next = { ...record, ledgerDone: true };
            const ledgerBefore = plugin.settings.sweepLedger;
            const itemsBefore = plugin.settings.sweepReportedItems;
            const ledgerApplied = applyDispositions(ledgerBefore, record, new Date().toISOString());
            plugin.settings.sweepLedger = ledgerApplied;
            const itemsApplied = recordReportedItems(itemsBefore, record);
            plugin.settings.sweepReportedItems = itemsApplied;
            const saved = await saveRecord(plugin, next);
            if (!saved.ok) {
                // A rename that remapped a map while the save was pending owns the live value: do not overwrite it.
                if (plugin.settings.sweepLedger === ledgerApplied) plugin.settings.sweepLedger = ledgerBefore;
                // A rename that remapped the map while the save was pending owns the live value: do not overwrite it.
                if (plugin.settings.sweepReportedItems === itemsApplied) plugin.settings.sweepReportedItems = itemsBefore;
                return { record, stoppedAt: 'ledger', error: saved.error };
            }
            record = next;
        }
        return { record };
    } catch (e) {
        logger.error('Sweep', 'Could not finish the approval record', e);
        return { record, stoppedAt: stage, error: 'write-failed' };
    }
}

/** After a crash or an offline moment: finish every unfinished record. Returns the first problem found. */
export function repairApprovals(plugin: AIOrganiserPlugin): Promise<{ repaired: number; error?: string; path?: string }> {
    return runExclusive(() => repairUnsafe(plugin));
}

async function repairUnsafe(plugin: AIOrganiserPlugin): Promise<{ repaired: number; error?: string; path?: string }> {
    let repaired = 0;
    try {
        for (const record of [...plugin.settings.sweepApprovals]) {
            if (record.reportDone && record.ledgerDone) continue;
            const out = await finishLocked(plugin, record);
            if (out.error) return { repaired, error: out.error, path: record.reportPath };
            repaired++;
        }
    } catch (e) {
        logger.error('Sweep', 'Repair failed', e);
        return { repaired, error: 'write-failed' };
    }
    return { repaired };
}

// ─── Step 4: Google Tasks ───────────────────────────────────────────────────

/** Re-run the guard on a task's CURRENT source note. */
export async function checkSource(plugin: AIOrganiserPlugin, sourcePath: string, sourceHash: string, snapshotSend = false): Promise<SourceCheck> {
    const file = plugin.app.vault.getAbstractFileByPath(sourcePath);
    if (!(file instanceof TFile)) return 'missing';
    let text: string;
    try {
        text = await plugin.app.vault.read(file);
    } catch {
        return 'missing';
    }
    // A task that sends its approval snapshot never sends the note, so its length is no reason to hold it; every other keep-out rule stands.
    const policy = snapshotSend ? { ...sweepPolicy(plugin), maxNoteChars: Number.MAX_SAFE_INTEGER } : sweepPolicy(plugin);
    const revision = await policyRevisionOf(policy);
    const snap = await buildSnapshot(file.path, text, revision);
    if (!guardSnapshot(snap, policy, revision).allowed) return 'excluded';
    // A meeting task sends the snapshot taken at approval: ticking another line of the note must not block it, so only the note's
    // existence and the guard are checked. Every other task keeps the whole-note hash comparison.
    if (snapshotSend) return 'ok';
    return snap.contentHash === sourceHash ? 'ok' : 'changed';
}

/** The keep-out rules on a text as it is about to stand at a path, the length aside (the note's text is not sent). */
export async function checkKeptIn(plugin: AIOrganiserPlugin, path: string, text: string): Promise<boolean> {
    const policy = { ...sweepPolicy(plugin), maxNoteChars: Number.MAX_SAFE_INTEGER };
    const revision = await policyRevisionOf(policy);
    return guardSnapshot(await buildSnapshot(path, text, revision), policy, revision).allowed;
}

/** A task's source, checked. A project's first step comes from the project note and also holds words of its meeting: both must pass. */
export async function checkTask(plugin: AIOrganiserPlugin, task: ApprovedTask): Promise<SourceCheck> {
    const own = await checkSource(plugin, task.sourcePath, task.sourceHash, task.source === 'meeting-action');
    if (own !== 'ok' || task.source !== 'meeting-action' || !task.projectId) return own;
    const notes = plugin.app.vault.getMarkdownFiles().filter((f) => plugin.app.metadataCache.getFileCache(f)?.frontmatter?.['aio-meeting-id'] === task.meetingId);
    return notes.length === 1 ? checkSource(plugin, notes[0].path, '', true) : 'missing';
}

/** Does this export need the routing path? Not for a plain one-list setup with legacy tasks (that path is unchanged). */
export function needsRouting(plugin: AIOrganiserPlugin, open: readonly ApprovalRecord[]): boolean {
    const s = plugin.settings;
    const { main, others } = resolveTasksLists(s);
    if (others.length > 0 || main?.needsDate) return true;
    return open.some((r) => r.tasks.some((t) => t.routingMode === 'routed'));
}

/** Merge what a status read learned (and nothing else) into the live record. */
export function mergeStatusFields(current: ApprovalRecord | undefined, incoming: ApprovalRecord): ApprovalRecord {
    if (!current) return incoming;
    return {
        ...current,
        tasks: current.tasks.map((t) => {
            const next = incoming.tasks.find((x) => x.id === t.id);
            if (!next || t.state !== 'exported' || next.checkedAt === undefined || (t.checkedAt !== undefined && next.checkedAt <= t.checkedAt)) return t;
            return { ...t, remoteStatus: next.remoteStatus, checkedAt: next.checkedAt };
        }),
    };
}

/**
 * Read the completion of every exported task (read-only). Needs the read-back switch and a script that reports the `status`
 * capability: without it, only this is unavailable (export keeps working), with guidance.
 */
export async function refreshStatuses(plugin: AIOrganiserPlugin, signal?: AbortSignal): Promise<Result<{ checked: number; failed: number; ticked: number }>> {
    const s = plugin.settings;
    if (!isFeatureEnabled(s, 'google-tasks-export')) return err('tasks-not-ready');
    if (!s.tasksReadBack) return err('tasks-readback-off');
    if (s.tasksListId === '') return err('tasks-no-list');
    const url = validateScriptUrl(s.tasksScriptUrl);
    if (!url.ok) return err(url.error);
    let secret: string | null = null;
    try { secret = await plugin.secretStorageService.getSecret(PLUGIN_SECRET_IDS.GOOGLE_TASKS); } catch { secret = null; }
    if (!secret) return err('tasks-no-secret');
    const ping = await pingTasksScript({ url: url.value, secret, signal });
    if (!ping.ok) return err(ping.error);
    if (ping.value.capabilities?.includes('status') !== true) return err('script-capability-missing');
    let checked = 0;
    let failed = 0;
    let failure: string | null = null;
    for (const rec of [...s.sweepApprovals]) {
        const out: Result<RefreshOutcome> = await refreshTaskStatus(rec, {
            url: url.value, secret, signal, mainListId: s.tasksListId, now: () => Date.now(),
            // A record that no longer exists (pruned or removed while the request was out) is not written back.
            persist: (r) => runExclusive(async () => {
                const live = plugin.settings.sweepApprovals.find((x) => x.runId === r.runId);
                return live ? saveRecord(plugin, mergeStatusFields(live, r)) : ok(undefined);
            }),
        });
        if (!out.ok) { failure = out.error; break; }
        checked += out.value.batch.items.filter((i) => i.outcome === 'ok' || i.outcome === 'not-found').length;
        failed += out.value.batch.errors.length;
    }
    // Done in Google: tick the report line, once. A failure here never fails the read (the observation is already saved).
    const ticked = failure === null ? await runExclusive(() => tickDoneInReports(plugin)) : 0;
    // Also after a check that stopped half-way: what it learned is saved
    const kept = await plugin.plaudImport?.actions?.rememberDone();
    if (kept && !kept.ok) logger.warn('Sweep', `What is done could not be kept in the actions record (${kept.error})`);
    dropMeetingIndex(plugin);
    return failure === null ? ok({ checked, failed, ticked }) : err(failure);
}

/**
 * Tick the report line of every exported task Google says is completed and whose line was never ticked by this check. Each task is
 * ticked at most once (`reportTicked`), so a line the person unticks stays unticked. The report is written through the note-edit seam,
 * only in a valid, unprotected report path. Returns how many lines were ticked now. Caller holds the approval lock.
 */
async function tickDoneInReports(plugin: AIOrganiserPlugin): Promise<number> {
    const byReport = new Map<string, Set<string>>();
    for (const r of plugin.settings.sweepApprovals) {
        for (const t of r.tasks) {
            if (t.remoteStatus !== 'completed' || t.reportTicked) continue;
            const ids = byReport.get(r.reportPath) ?? new Set<string>();
            ids.add(t.id);
            byReport.set(r.reportPath, ids);
        }
    }
    let ticked = 0;
    for (const [reportPath, ids] of byReport) {
        try {
            const path = validateReportPath(reportPath, plugin.settings.protectedFolders);
            if (!path.ok) continue;
            const file = plugin.app.vault.getAbstractFileByPath(path.value);
            if (!(file instanceof TFile)) continue;
            const baseline = await plugin.app.vault.read(file);
            let found: string[] = [];
            let now = 0;
            const res = await applyNoteEdit(plugin, {
                kind: 'composite',
                filePath: path.value,
                baseline,
                recompute: (latest) => {
                    const next = tickDone(latest, ids);
                    found = next.found;
                    now = next.ticked;
                    return ok({ content: next.text });
                },
            }, { review: false });
            if (!res.ok) continue;
            ticked += now;
            // A line that was found (ticked now, or ticked by hand already) is done with; a line not in the note is left to a later read.
            const done = new Set(found);
            const before = plugin.settings.sweepApprovals;
            const marked = before.map((r) => (r.tasks.some((t) => done.has(t.id))
                ? { ...r, tasks: r.tasks.map((t) => (done.has(t.id) ? { ...t, reportTicked: true as const } : t)) }
                : r));
            plugin.settings.sweepApprovals = marked;
            const saved = await save(plugin);
            if (!saved.ok && plugin.settings.sweepApprovals === marked) plugin.settings.sweepApprovals = before;
        } catch (e) {
            logger.error('Sweep', 'Could not tick done tasks in the report', e);
        }
    }
    return ticked;
}

export async function sendApproved(plugin: AIOrganiserPlugin, signal?: AbortSignal): Promise<Result<ExportSummary>> {
    const s = plugin.settings;
    if (!isFeatureEnabled(s, 'google-tasks-export')) return err('tasks-not-ready');
    if (s.tasksListId === '') return err('tasks-no-list');
    const url = validateScriptUrl(s.tasksScriptUrl);
    if (!url.ok) return err(url.error);
    let secret: string | null = null;
    try {
        secret = await plugin.secretStorageService.getSecret(PLUGIN_SECRET_IDS.GOOGLE_TASKS);
    } catch {
        secret = null;
    }
    if (!secret) return err('tasks-no-secret');

    const repaired = await repairApprovals(plugin);
    if (repaired.error) return err(repaired.error);
    const open = pendingApprovals(s.sweepApprovals, true);
    const total: ExportSummary = { exported: 0, failed: 0, blocked: [], pending: 0 };
    // Routing is used only when something needs it (a routed task, another list, a list that needs a date); otherwise the export is
    // exactly what it always was, with no extra request.
    let routing: ExportContext | undefined;
    if (needsRouting(plugin, open) || s.tasksAutoLists) {
        const ping = await pingTasksScript({ url: url.value, secret, signal });
        if (!ping.ok) return err(ping.error);
        // Read only. An export never sets the lists: a task for an unapproved list stays held until a person approves it.
        if (s.tasksAutoLists) {
            const extra = approvedBeyondConfigured(ping.value, configuredListIds(s));
            if (extra.length > 0) total.extraApproved = extra;
        }
        routing = {
            tasksListId: s.tasksListId,
            tasksLists: s.tasksLists,
            approvedListIds: ping.value.approvedListIds ?? (ping.value.approvedListId ? [ping.value.approvedListId] : []),
            scriptHasMultiList: ping.value.capabilities?.includes('multi-list') === true,
        };
    }
    const noteLink = s.tasksIncludeNoteLink ? (path: string): string => `obsidian://open?vault=${encodeURIComponent(plugin.app.vault.getName())}&file=${encodeURIComponent(path)}` : undefined;
    for (const rec of open) {
        await recordExportOperation(plugin, rec);
        const out = await exportApproved(rec, {
            url: url.value,
            secret,
            signal,
            listId: s.tasksListId,
            routing,
            noteLink,
            checkSource: (task) => checkTask(plugin, task),
            persist: (r) => runExclusive(() => saveRecord(plugin, mergeExportStates(plugin.settings.sweepApprovals.find((x) => x.runId === r.runId), r))),
        });
        total.exported += out.summary.exported;
        total.failed += out.summary.failed;
        total.pending += out.summary.pending;
        total.blocked.push(...out.summary.blocked);
        if (out.summary.held) total.held = [...(total.held ?? []), ...out.summary.held];
        await recordExportOperation(plugin, plugin.settings.sweepApprovals.find((x) => x.runId === rec.runId) ?? out.record);
        if (out.summary.error) { total.error = out.summary.error; break; }
    }
    const finalSave = await runExclusive(async () => {
        const beforePrune = s.sweepApprovals;
        const pruned = pruneApprovals(s.sweepApprovals);
        s.sweepApprovals = pruned;
        const saved = await save(plugin);
        if (!saved.ok && s.sweepApprovals === pruned) s.sweepApprovals = beforePrune;
        return saved;
    });
    if (!finalSave.ok) return err(finalSave.error);
    return ok(total);
}

/**
 * Who relies on the keys a raise put under a note, while its Undo can still be asked for (in this session only: a raise whose window closed is
 * final and its keys are the sweep's own). Two raises of items with one identity share a key; it goes with the LAST of them to be undone.
 */
interface RaiseClaim { path: string; keys: string[] }
const raiseClaims = new WeakMap<object, Map<string, RaiseClaim>>();
/** The keys a raise really inserted (not known before), as `path|key`: the baseline reports are never taken back */
const raiseInserted = new WeakMap<object, Set<string>>();
const claimsOf = (plugin: object): Map<string, RaiseClaim> => { let m = raiseClaims.get(plugin); if (!m) { m = new Map(); raiseClaims.set(plugin, m); } return m; };
const insertedOf = (plugin: object): Set<string> => { let m = raiseInserted.get(plugin); if (!m) { m = new Set(); raiseInserted.set(plugin, m); } return m; };
const insertedKey = (path: string, key: string): string => `${path}\u0000${key}`;

/**
 * An item raised on a person's agenda: remember its keys under the note, in the sweep's own queue, changing only the keys it adds. Returns the keys
 * that were new (what Undo may take back). The live value is put back when the save fails, unless another change replaced it meanwhile.
 * `raiseId`: the raise this is for; every key it asks for is claimed by it, new or not.
 */
export function addRaisedItemKeys(plugin: AIOrganiserPlugin, path: string, keys: readonly string[], raiseId?: string): Promise<Result<string[]>> {
    return runExclusive(async () => {
        const before = plugin.settings.sweepReportedItems;
        const { items, added } = addItemKeys(before, path, keys);
        const claim = (): void => {
            if (raiseId === undefined) return;
            claimsOf(plugin).set(raiseId, { path, keys: [...new Set(keys)].filter((k) => k !== '') });
            for (const k of added) insertedOf(plugin).add(insertedKey(path, k));
        };
        if (added.length === 0) { claim(); return ok(added); }
        plugin.settings.sweepReportedItems = items;
        const saved = await save(plugin);
        if (!saved.ok) {
            if (plugin.settings.sweepReportedItems === items) plugin.settings.sweepReportedItems = before;
            return err(saved.error);
        }
        claim();
        return ok(added);
    });
}

/**
 * Undo of the above: remove from the note's current list the keys this raise put there and no other raise still relies on. `sweep-keys-moved` and
 * nothing changed when they are not under this path. Without a `raiseId` it removes exactly `keys`, as before; a `raiseId` with no claim is a no-op.
 */
export function removeRaisedItemKeys(plugin: AIOrganiserPlugin, path: string, keys: readonly string[], raiseId?: string): Promise<Result<void>> {
    return runExclusive(async () => {
        const claims = claimsOf(plugin);
        const mine = raiseId === undefined ? undefined : claims.get(raiseId);
        // A raise whose claim is gone (it was undone already, or its window closed) has nothing left to take back: never the caller's keys, which
        // another raise may rely on by now.
        if (raiseId !== undefined && !mine) return ok(undefined);
        let take = keys;
        if (mine) {
            const others = [...claims].filter(([id, c]) => id !== raiseId && c.path === mine.path);
            const inserted = insertedOf(plugin);
            take = mine.keys.filter((k) => inserted.has(insertedKey(mine.path, k)) && !others.some(([, c]) => c.keys.includes(k)));
        }
        if (take.length === 0) { if (raiseId !== undefined) claims.delete(raiseId); return ok(undefined); }
        const before = plugin.settings.sweepReportedItems;
        const items = removeItemKeys(before, path, take);
        if (items === null) return err('sweep-keys-moved');
        plugin.settings.sweepReportedItems = items;
        const saved = await save(plugin);
        if (!saved.ok) {
            if (plugin.settings.sweepReportedItems === items) plugin.settings.sweepReportedItems = before;
            return err(saved.error);
        }
        if (mine && raiseId !== undefined) { claims.delete(raiseId); for (const k of take) insertedOf(plugin).delete(insertedKey(mine.path, k)); }
        return ok(undefined);
    });
}
