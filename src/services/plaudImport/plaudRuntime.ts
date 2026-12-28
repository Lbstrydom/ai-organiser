/**
 * The Plaud importer while Obsidian runs (desktop only): the record store, the one service, and the supervisor of every CLI child.
 * Only the computer that owns the import (`plaudImportDeviceId`) imports; the first manual run on a computer with no owner claims it.
 * Turning the feature off or unloading aborts the running operation (the CLI child is told to stop; no write starts after that).
 */
import { isMeetingInboxFile } from '../../core/inboxScope';
import { rewriteOnRename } from '../../core/protectedPaths';
import { meetingDocuments } from '../meetingPipeline/meetingDocs/meetingDocumentsPorts';
import { Notice, TFolder } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { isInsideOrEqual, isProtectedPath, normalisePath } from '../../core/protectedPaths';
import { logger } from '../../utils/logger';
import { sha256Hex } from '../attachmentDuplicateService';
import { isFeatureEnabled } from '../featureService';
import { captureEligibilityFor } from '../captureInbox/captureDepsFactory';
import { captureSetupConfirmed } from '../captureInbox/captureConfig';
import { pathExclusion } from '../captureInbox/capturePolicy';
import { sweepPolicy } from '../inboxSweep/sweepCommit';
import { deviceId } from '../operations/operationIndex';
import { ChildSupervisor, nodeCliDeps } from './cliRunner';
import { checkPlaudCli, createPlaudCli, type PlaudCliPort } from './plaudCli';
import { createPlaudSetup, type PlaudSetupPort } from './plaudSetup';
import { plaudAudioFolder, plaudImportActive, plaudScheduleWanted, plaudSidecarFolder, plaudTranscriptRoots } from './plaudGate';
import { PlaudLedgerStore } from './plaudLedgerStore';
import { PlaudService, type PlaudEnv } from './plaudService';
import { PlaudCheckScheduler, type PlaudCheckStatus } from './plaudCheckScheduler';
import { normaliseAutoFetchMins } from '../../core/intervalOptions';
import { createPlaudAudioPort } from './plaudAudioDownload';
import { normaliseImportAs } from './plaudTypes';
import { createPlaudVaultPort } from './plaudWriter';
import { CallTranscripts } from '../meetingPipeline/callTranscripts';
import { callPorts } from '../meetingPipeline/callPorts';
import { ProcessingRuntime } from '../meetingPipeline/processingRuntime';
import { INBOX_LOOK_MS } from '../meetingPipeline/meetingInboxScan';
import { IntervalJob, type JobClock } from '../upkeep/intervalJob';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { plural } from '../../utils/plural';
import { MeetingNamesService } from '../meetingPipeline/people/meetingNamesService';
import { noticeWithAction } from '../../utils/noticeUtils';
import { MeetingActionsService } from '../meetingPipeline/meetingActionsService';

export type Ownership = 'this' | 'other' | 'none';

/** Whether the vault holds a folder: new Plaud files keep going to a fallback folder it already has. */
const hasFolder = (plugin: AIOrganiserPlugin) => (path: string): boolean => plugin.app.vault.getAbstractFileByPath(path) instanceof TFolder;

export class PlaudRuntime {
    readonly store: PlaudLedgerStore;
    readonly service: PlaudService;
    /** The one connector the import, the picker, the scheduled check and the pipeline use. A future official Plaud API replaces it here. */
    readonly cli: PlaudCliPort;
    /** Install, sign-in and the other setup steps. Only the setup window uses it: no scheduled path can reach it. */
    readonly setup: PlaudSetupPort;
    private readonly supervisor = new ChildSupervisor();
    /** One audio downloader per plugin: its single-flight slot is plugin-wide. */
    private readonly audio = createPlaudAudioPort();
    private loaded: Promise<Result<unknown>> | null = null;
    private stopped = false;
    private readonly listeners = new Set<() => void>();
    /** The scheduled "check for new recordings". Created for every runtime; it does nothing unless the setting is on. */
    readonly scheduler: PlaudCheckScheduler;
    private schedulerKey = '';
    /** Looks at the meeting inbox folder once a minute. No timer exists unless the setting is on and this computer imports. */
    private readonly inboxJob: IntervalJob;
    private inboxRunning = false;
    /** The latest time the person touched the meeting inbox settings: an older, still pending attempt to turn it on no longer counts. */
    private inboxTurn = 0;
    private pipeline: Promise<void> | null = null;
    /** A verified marker is being saved (one at a time). */
    private verifying = false;
    /** A finished meeting note was filed: the journal and the import record follow it. */
    followNoteMove(from: string, to: string): Promise<void> {
        return this.processing.followNoteMove(from, to);
    }

    /** The meeting pipeline: idle unless automatic processing is on and consented. */
    readonly processing: ProcessingRuntime;
    /** Review meeting actions: the decisions ledger and the send through the sweep outbox. Idle until the window opens. */
    readonly actions: MeetingActionsService;
    /** Who was there: the meetings that wait for it, the answers and the people. Runs on every computer, also where nothing is imported. */
    readonly names: MeetingNamesService;
    /** Adding the transcript of the call itself to a recording's note. Does nothing until the person adds one or opens such a note. */
    readonly calls: CallTranscripts;
    /** Opens the naming window (set by the surface that has one). */
    openNames: (() => void) | null = null;

    private readonly confirmed = (id: string): ReadonlyArray<{ label: string; name: string }> => this.names.confirmedLabels(id);

    constructor(private readonly plugin: AIOrganiserPlugin) {
        this.store = new PlaudLedgerStore(plugin);
        this.cli = createPlaudCli(() => nodeCliDeps(), this.supervisor, {
            nodePath: () => plugin.settings.plaudNodePath,
            cliEntry: () => plugin.settings.plaudCliEntry,
        });
        this.setup = createPlaudSetup(() => nodeCliDeps(), this.supervisor, { nodePath: () => plugin.settings.plaudNodePath, cliEntry: () => plugin.settings.plaudCliEntry }, this.cli);
        this.actions = plugin.meetingActions ??= new MeetingActionsService(plugin);
        this.names = new MeetingNamesService(plugin, {
            journalReady: () => this.processing.isStarted(),
            entries: () => this.processing.entries(),
            owns: () => !this.stopped && plaudImportActive(plugin.settings) && this.ownership() === 'this',
            processingOn: () => this.processing.enabled(),
            release: (id) => this.processing.release(id),
            dropHeld: (id) => this.processing.dropHeld(id),
            regenerate: (path, request) => this.processing.regenerate(path, request, { ownLayout: true }),
            renameNote: (path, request) => this.processing.renameNote(path, request),
            moveActions: (path, request) => this.processing.moveActions(path, request),
            labelsLeft: (path) => this.processing.labelsLeft(path),
            decided: (id) => this.actions.decided(id),
            plan: async (id) => { const r = await this.processing.planNote(id); return r.ok ? ok(r.value.plan) : err(r.error); },
            correctNote: (id) => this.processing.correctNote(id),
            added: () => this.processing.added,
            retry: (id) => this.processing.retry(id),
            readText: (path) => this.processing.readText(path),
            allowed: (path, text) => this.processing.readAllowed(path, text),
            egressAllowed: () => this.processing.llmAllowed(),
            recordedOf: (e) => this.processing.recordedOf(e),
            importFolder: () => plugin.settings.plaudImportFolder,
            emit: () => this.emit(),
            tellWaiting: (n) => {
                if (n === 0) return;
                const t = plugin.t.meetingPipeline;
                noticeWithAction(plural(t.namesWaiting, n), t.namesOpen, () => this.openNames?.());
            },
        });
        this.actions.confirmedNames = this.confirmed;
        this.calls = new CallTranscripts(callPorts(plugin, () => this));
        this.processing = new ProcessingRuntime(plugin, {
            names: () => this.names,
            sameCall: (transcript) => this.calls.sameCall(transcript),
            actions: () => this.actions,
            plaudLedger: () => this.store.get(),
            sidecarFolder: () => plaudSidecarFolder(plugin.settings, hasFolder(plugin)),
            importFolder: () => plugin.settings.plaudImportFolder,
            ownsImport: () => !this.stopped && plaudImportActive(plugin.settings) && this.ownership() === 'this',
            inboxStarted: (file) => { new Notice(plugin.t.meetingPipeline.inboxStarted.replace('{file}', () => file.basename), 6000); },
            inboxRefused: (refused) => {
                const first = refused[0];
                new Notice(refused.length === 1
                    ? `${first.path.slice(first.path.lastIndexOf('/') + 1)}: ${first.note === undefined ? '' : `${plugin.t.callTranscript.belongsTo.replace('{name}', () => first.note ?? '')} `}${formatGuidance(describeError(plugin.t, first.code))}`
                    : plural(plugin.t.meetingPipeline.inboxRefusedMany, refused.length), 10000);
            },
            emit: () => { this.names.journalChanged(); this.emit(); },
            plaudTranscript: async (id, signal) => {
                const r = await this.cli.transcript(id, signal);
                return r.ok ? ok(r.value.lines) : err(r.error);
            },
            agendaProblem: (notePath, code) => {
                new Notice(`${notePath.slice(notePath.lastIndexOf('/') + 1).replace(/\.md$/, '')}: ${formatGuidance(describeError(plugin.t, code))}`, 10000);
            },
            documentRead: (path, signal, meetingId) => meetingDocuments(plugin).readNamed(path, true, signal, meetingId),
            agendaPoints: (path, signal, meetingId) => meetingDocuments(plugin).readAgenda(path, signal, meetingId),
            agendaCheck: (notePath, check, signal) => meetingDocuments(plugin).agendaFromMeeting(notePath, check, signal),
            notePathMoved: async (id, from, to) => {
                const moved = await this.service.moveNotePath(id, from, to);
                if (!moved.ok) logger.warn('PlaudImport', `The import record still names the old note path (${moved.error})`);
            },
        });
        this.service = new PlaudService(this.env());
        const clock: JobClock = { now: () => Date.now(), setInterval: (fn, ms) => window.setInterval(fn, ms), clearInterval: (id) => window.clearInterval(id) };
        this.inboxJob = new IntervalJob({
            clock,
            // Due at every tick and never backed off: a file that fails is handled on its own, inside the look.
            config: () => ({ intervalMs: this.inboxWanted() ? INBOX_LOOK_MS : null, lastAttemptEnd: null, failures: 0 }),
            canRun: () => true,
            run: () => this.processing.lookInInbox(),
            onFailure: (e) => logger.warn('MeetingPipeline', 'A look at the meeting inbox failed', e),
            onTimer: (id) => plugin.registerInterval(id),
        });
        this.scheduler = new PlaudCheckScheduler({
            clock,
            enabled: () => !this.stopped && plaudScheduleWanted(plugin.settings),
            intervalMins: () => normaliseAutoFetchMins(plugin.settings.plaudAutoCheckIntervalMins),
            // Silent and polite: only while the page is visible, no interactive model work is running, nothing else holds the service and this computer imports.
            canRun: () => (typeof activeDocument === 'undefined' || activeDocument.visibilityState === 'visible') && !plugin.foregroundGate.isActive() && !this.service.isBusy() && this.ownership() === 'this' && !this.corrupt(),
            online: () => typeof navigator === 'undefined' || navigator.onLine !== false,
            check: async () => {
                const loaded = await this.ensureLoaded();
                if (!loaded.ok) return err(loaded.error);
                if (this.ownership() !== 'this') return err('plaud-other-device');
                return this.service.checkNew();
            },
            onTimer: (id) => plugin.registerInterval(id),
            onStatus: () => this.emit(),
        });
    }

    /** The last check's outcome (sticky: shown in the picker, the settings and the badge). */
    checkStatus(): PlaudCheckStatus {
        return this.scheduler.status;
    }

    /** A manual "Check now": claims the importing computer when nobody has, then lists. Never imports. */
    async checkNow(): Promise<Result<number>> {
        const ready = await this.prepare();
        if (!ready.ok) return err(ready.error);
        const r = await this.scheduler.checkNow();
        if (r.ok) this.markVerified();
        return r;
    }

    /** The picker listed (or imported): the badge shows the count it knows. */
    recordNew(count: number): void {
        this.scheduler.record(count);
        this.markVerified();
    }

    /** The connection worked once: the scheduled check may start. Saved once; later calls do nothing. */
    markVerified(): void {
        const s = this.plugin.settings;
        if (s.plaudSetupVerifiedAt !== null || this.stopped || this.verifying) return;
        this.verifying = true;
        const at = new Date().toISOString();
        s.plaudSetupVerifiedAt = at;
        void this.plugin.saveSettings().then(
            () => { this.verifying = false; this.syncScheduler(); },
            (e: unknown) => {
                // Not saved: forget it, so the next success tries again, and say why in the log.
                logger.warn('PlaudImport', 'The verified marker could not be saved', e);
                if (s.plaudSetupVerifiedAt === at) s.plaudSetupVerifiedAt = null;
                this.verifying = false;
            },
        );
    }

    /** Automatic processing is on and its consent is on record: imports of audio are given a kind, a claim and a place in the queue. */
    processingOn(): boolean {
        const s = this.plugin.settings;
        return plaudImportActive(s) && s.plaudAutoProcess && s.plaudAutoProcessConsent !== null && s.plaudImportAs !== 'transcript';
    }

    /** A page that became visible again: a check missed during sleep runs now if it is due. */
    wake(): void {
        void this.scheduler.wake();
    }

    private env(): PlaudEnv {
        const plugin = this.plugin;
        const eligibility = captureEligibilityFor(plugin);
        const s = (): typeof plugin.settings => plugin.settings;
        return {
            cli: this.cli,
            vault: createPlaudVaultPort(plugin),
            ledger: this.store,
            importFolder: () => s().plaudImportFolder,
            lookbackDays: () => s().plaudLookbackDays,
            sidecarFolder: () => plaudSidecarFolder(s(), hasFolder(plugin)),
            transcriptRoots: () => plaudTranscriptRoots(s()),
            inboxFolders: () => s().sweepInboxFolders,
            meetingsOwn: (path) => isMeetingInboxFile(s(), path),
            configDir: () => plugin.app.vault.configDir,
            captureReady: () => isFeatureEnabled(s(), 'capture-inbox') && captureSetupConfirmed(s()),
            ownsImport: () => !this.stopped && plaudImportActive(s()) && this.ownership() === 'this',
            linkEligibility: (path, text) => eligibility.full(path, text),
            linkEligibilitySync: (path, text) => eligibility.sync(path, text),
            sidecarEligibility: (path) => {
                const p = normalisePath(path);
                if (s().sweepInboxFolders.map(normalisePath).some((f) => f !== '' && isInsideOrEqual(p, f))) return err('plaud-sidecar-in-inbox');
                if (isProtectedPath(s(), p)) return err('plaud-folder-protected');
                if (pathExclusion(p, sweepPolicy(plugin))) return err('plaud-sidecar-kept-out');
                return ok(undefined);
            },
            processingReady: () => this.processing.enabled(),
            hooks: () => (this.processingOn() ? this.processing.hooks() : null),
            hashText: (text) => sha256Hex(new TextEncoder().encode(text).buffer),
            now: () => Date.now(),
            importAs: () => normaliseImportAs(s().plaudImportAs),
            audio: this.audio,
            audioFolder: () => plaudAudioFolder(s(), hasFolder(plugin)),
            captureLimitBytes: () => s().captureMaxAttachmentMB * 1024 * 1024,
            hashBytes: (bytes) => sha256Hex(bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? (bytes.buffer as ArrayBuffer) : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)),
        };
    }

    ownership(): Ownership {
        const owner = this.plugin.settings.plaudImportDeviceId;
        if (owner === '') return 'none';
        return owner === deviceId(this.plugin) ? 'this' : 'other';
    }

    subscribe(fn: () => void): () => void {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    private emit(): void {
        for (const fn of this.listeners) {
            try { fn(); } catch (e) { logger.warn('PlaudImport', 'A status listener failed', e); }
        }
    }

    /** Load the record, once. Never rejects. */
    ensureLoaded(): Promise<Result<unknown>> {
        if (!this.loaded) this.loaded = this.store.load();
        return this.loaded;
    }

    corrupt(): boolean {
        return this.store.corruption() !== null;
    }

    /** Load the record and finish any interrupted write. Called once the workspace is ready. */
    start(): void {
        if (this.stopped || !plaudImportActive(this.plugin.settings)) return;
        void this.ensureLoaded().then(async (r) => {
            if (r.ok && this.ownership() === 'this') {
                await this.startPipeline();
                this.syncScheduler();
                this.syncInbox();
            }
        }).catch((e: unknown) => logger.warn('PlaudImport', 'The import could not be started', e))
            // Also where nothing is imported, or the import did not start: meetings can be named on every computer.
            .then(() => this.startNames());
    }

    private startNames(): Promise<void> {
        return this.names.start().catch((e: unknown) => logger.warn('PlaudImport', 'The names of who was there could not be read', e));
    }

    /** Finish interrupted imports, then start the pipeline: once, whoever asks. A start that did not succeed may be tried again. */
    private startPipeline(): Promise<void> {
        this.pipeline ??= (async () => {
            await this.service.recover();
            await this.processing.start();
        })().finally(() => { if (!this.processing.isStarted()) this.pipeline = null; });
        return this.pipeline;
    }

    private inboxWanted(): boolean {
        const s = this.plugin.settings;
        return !this.stopped && plaudImportActive(s) && s.meetingInboxEnabled && this.ownership() === 'this';
    }

    /** Start or stop the looks at the meeting inbox folder when the answer changed. Idempotent. */
    private syncInbox(): void {
        const wanted = this.inboxWanted() && this.processing.isStarted();
        if (wanted === this.inboxRunning) return;
        this.inboxRunning = wanted;
        if (wanted) this.inboxJob.start(); else this.inboxJob.stop();
    }

    /** The person changed the folder or turned the inbox off: an attempt to turn it on that is still pending ends without effect. */
    inboxTouched(): void { this.inboxTurn++; }

    /**
     * A folder was moved or renamed in Obsidian: the meeting inbox setting and the recorded paths follow, so a file already done is not done
     * again. The switch and the approval stay as they are: it is the same folder with the same files.
     */
    async folderMoved(oldPath: string, newPath: string): Promise<void> {
        const s = this.plugin.settings;
        const folder = rewriteOnRename([s.meetingInboxFolder], oldPath, newPath);
        // The setting first, before any wait: a second rename right after works from the new name.
        if (folder.changed) { s.meetingInboxFolder = folder.list[0]; this.inboxTouched(); }
        await this.processing.filesMoved(oldPath, newPath);
        if (folder.changed) await this.plugin.saveSettings();
    }

    /**
     * Turn the meeting inbox on. Every file in the folder is sent and paid for, so the person is shown the folder and the count first, and
     * the answer holds only for that folder and that attempt. The setting is set only once everything behind it is ready, so no save made
     * on the way can store an "on" the person never saw. `changed`: the folder is no longer the one they confirmed.
     */
    async turnInboxOn(confirm: (folder: string, waiting: number) => Promise<boolean>): Promise<Result<'on' | 'cancelled' | 'changed'>> {
        const turn = ++this.inboxTurn;
        const s = this.plugin.settings;
        const folder = this.processing.inboxFolder();
        if (!folder.ok) return err(folder.error);
        const stopped = (): 'cancelled' | 'changed' | null => {
            const now = this.processing.inboxFolder();
            if (!now.ok || now.value !== folder.value) return 'changed';
            return turn === this.inboxTurn && !this.stopped ? null : 'cancelled';
        };
        try {
            if (!(await confirm(folder.value, this.processing.inboxWaiting(folder.value)))) return ok('cancelled');
            const before = stopped();
            if (before) return ok(before);
            const ready = await this.prepareInbox(folder.value);
            if (!ready.ok) return err(ready.error);
            const after = stopped();
            if (after) return ok(after);
            s.meetingInboxEnabled = true;
            await this.plugin.saveSettings();
            return ok(turn === this.inboxTurn ? 'on' : 'cancelled');
        } catch (e) {
            logger.warn('MeetingPipeline', 'The meeting inbox could not be turned on', e);
            // Something the person did since owns the setting now: an old attempt that failed leaves it alone.
            if (turn !== this.inboxTurn) return ok('cancelled');
            s.meetingInboxEnabled = false;
            this.afterSave();
            return err('plaud-import-failed');
        }
    }

    /**
     * What the meeting inbox needs: make this the importing computer when none is named (no Plaud tool is needed for that), see
     * that the pipeline has started, and create the folder they confirmed. When another computer imports, the setting is all that is
     * needed here. The timer starts when the setting is saved (`afterSave`).
     */
    private async prepareInbox(confirmed: string): Promise<Result<void>> {
        const ready = await this.prepare();
        if (!ready.ok && ready.error !== 'plaud-other-device') return ready;
        const folder = this.processing.inboxFolder();
        if (!folder.ok) return err(folder.error);
        if (folder.value !== confirmed) return err('meeting-inbox-folder-invalid');
        const made = await createPlaudVaultPort(this.plugin).ensureFolder(folder.value);
        if (!made.ok) return err('meeting-inbox-folder-invalid');
        if (ready.ok) await this.startPipeline();
        return ok(undefined);
    }

    /** Start, restart or stop the timer when its settings changed. Idempotent: the same settings do nothing. */
    syncScheduler(): void {
        if (this.stopped) return;
        const s = this.plugin.settings;
        const key = JSON.stringify([plaudScheduleWanted(s), normaliseAutoFetchMins(s.plaudAutoCheckIntervalMins), this.ownership()]);
        if (key === this.schedulerKey) return;
        this.schedulerKey = key;
        if (plaudScheduleWanted(s) && this.ownership() === 'this') this.scheduler.start();
        else this.scheduler.stop();
    }

    /** Stop for good (feature off, unload): the running operation is aborted, every CLI child is told to stop, nothing more starts. */
    stop(): void {
        this.stopped = true;
        this.scheduler.stop();
        this.syncInbox();
        this.names.stop();
        // The review stays when the import stops; it must not hold on to this one
        if (this.actions.confirmedNames === this.confirmed) this.actions.confirmedNames = () => [];
        this.processing.stop();
        this.service.abort();
        this.supervisor.killAll();
    }

    teardown(): void {
        this.stop();
    }

    /** Make this computer the one that imports (the first manual run does it when there is no owner). */
    async claim(): Promise<Result<void>> {
        const before = this.plugin.settings.plaudImportDeviceId;
        const mine = deviceId(this.plugin);
        this.plugin.settings.plaudImportDeviceId = mine;
        try {
            await this.plugin.saveSettings();
        } catch (e) {
            logger.error('PlaudImport', 'Could not save which computer imports', e);
            if (this.plugin.settings.plaudImportDeviceId === mine) this.plugin.settings.plaudImportDeviceId = before;
            return err('plaud-import-failed');
        }
        // As at start on the importing computer: without this, nothing imported here can become a note until a reload.
        if (!this.stopped && plaudImportActive(this.plugin.settings) && (await this.ensureLoaded()).ok) {
            await this.startPipeline().catch((e: unknown) => logger.warn('PlaudImport', 'The import could not be started', e));
        }
        this.syncScheduler();
        this.syncInbox();
        this.emit();
        return ok(undefined);
    }

    /** The record is loaded and readable, and this computer imports (claiming it when nobody does). */
    async prepare(): Promise<Result<void>> {
        if (this.stopped || !plaudImportActive(this.plugin.settings)) return err('plaud-import-failed');
        const loaded = await this.ensureLoaded();
        if (!loaded.ok) return err(loaded.error);
        if (this.ownership() === 'other') return err('plaud-other-device');
        if (this.ownership() === 'none') {
            const claimed = await this.claim();
            if (!claimed.ok) return claimed;
        }
        return ok(undefined);
    }

    async resetRecord(): Promise<Result<void>> {
        const res = await this.store.resetCorrupt();
        if (res.ok) this.loaded = Promise.resolve(ok(undefined));
        this.emit();
        return res;
    }

    /** Settings that change what a run does: nothing to re-arm here, but the status shown must follow. */
    afterSave(): void {
        this.syncScheduler();
        this.syncInbox();
        void this.startNames();
        this.emit();
    }

    /** A read-only check: signed in, and how many recordings the last day holds. */
    check(): Promise<Result<number>> {
        return checkPlaudCli(this.cli);
    }
}

/** The runtime, or null on mobile or while the feature is off. */
export function createPlaudRuntime(plugin: AIOrganiserPlugin): PlaudRuntime | null {
    if (!isFeatureEnabled(plugin.settings, 'plaud-import')) return null;
    if (!nodeCliDeps()) return null;
    const runtime = new PlaudRuntime(plugin);
    plugin.registerEvent(plugin.app.vault.on('rename', (file, oldPath) => { if (file instanceof TFolder) void runtime.folderMoved(oldPath, file.path); }));
    return runtime;
}
