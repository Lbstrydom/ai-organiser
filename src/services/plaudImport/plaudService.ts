/**
 * The Plaud importer: list new recordings, import the raw transcript of the ones the person ticks, link a recording to an inbox note, hide
 * and unhide recordings, and recover from an interrupted run. One instance per plugin: every operation runs under one mutex, so two
 * windows, a settings reset and a recovery never interleave record changes. Never rejects; Result and BatchResult at every boundary.
 *
 * Nothing here talks to an LLM provider. The CLI, the vault and the record are ports.
 *
 * Write order for both writing operations: save the intent (write-ahead, with the hash of the bytes about to be written) -> create the
 * file -> (link only) the reviewed note edit -> save the final state. A failure before the vault write leaves nothing; a failure after
 * it leaves the intent, and `recover()` finishes it.
 */
import type { Invite } from '../meetingPipeline/people/inviteStore';
import type { PersonRef } from '../meetingPipeline/people/meetingNamesService';
import { Result, ok, err, type BatchError, type BatchResult } from '../../core/result';
import { isInsideOrEqual, normalisePath } from '../../core/protectedPaths';
import { logger } from '../../utils/logger';
import { readFrontmatterRecord } from '../../utils/frontmatterKeys';
import { blockTargetPath, linkTargetPath, readPlaudBlock } from './plaudBlock';
import { checkAudioUrl } from './plaudAudioUrl';
import type { PlaudAudioPort } from './plaudAudioDownload';
import { CAPTURE_MAX_ATTACHMENT_MB_CEILING } from '../captureInbox/captureConfig';
import type { PlaudCliPort } from './plaudCli';
import { cloneLedger, type LedgerEntry, type Pending, type PlaudLedger } from './plaudLedger';
import type { PlaudLedgerPort } from './plaudLedgerStore';
import { planLink } from './plaudLinkPlan';
import { checkImportFolder } from './plaudGate';
import { displayTitle, fileNameFor, renderAudioNote, renderNote } from './plaudParse';
import { reconcileLedger } from './plaudReconcile';
import { DAY_MS, PLAUD_AUDIO_MAX_BYTES, PLAUD_MAX_DAYS, PLAUD_MIN_DAYS, PLAUD_SEEN_ANCHOR_DAYS, isPlaudId, type ImportKind, type PlaudImportAs, type PlaudRecording } from './plaudTypes';
import type { PlaudVaultPort } from './plaudWriter';
import { sameJson, isoDay } from '../../utils/smallHelpers';

/** What the service reads from settings and the rest of the plugin, at call time. */
export interface PlaudEnv {
    cli: PlaudCliPort;
    vault: PlaudVaultPort;
    ledger: PlaudLedgerPort;
    importFolder(): string;
    lookbackDays(): number;
    /** The folder linked transcripts are written to (inside the transcript output folder) */
    sidecarFolder(): string;
    /** The folders the capture inbox reads transcript files from (`[]` when the feature is off) */
    transcriptRoots(): string[];
    inboxFolders(): string[];
    /** A note of the meeting reader's own folder inside an inbox: never linked */
    meetingsOwn?(path: string): boolean;
    configDir(): string;
    /** The capture inbox is on and its setup is confirmed */
    captureReady(): boolean;
    /** This computer is the one that imports */
    ownsImport(): boolean;
    /** Capture's judgement of a note as a link target, including "already swept". `ok` = the capture inbox would read it */
    linkEligibility(path: string, text: string): Promise<Result<void>>;
    /** The same judgement without the asynchronous parts, run again inside the reviewed edit */
    linkEligibilitySync(path: string, text: string): Result<void>;
    /** The transcript file's path must not be kept out and must not be inside an inbox folder */
    sidecarEligibility(path: string): Result<void>;
    hashText(text: string): Promise<string>;
    now(): number;
    /** What a recording is imported as (read at call time). `transcript` is today's behaviour, untouched. */
    importAs(): PlaudImportAs;
    /** Audio mode: downloads one recording's audio from the signed link */
    audio: PlaudAudioPort;
    /** Audio mode: the vault folder the audio files are written to (outside every inbox folder) */
    audioFolder(): string;
    /** The capture inbox's attachment limit in bytes: a longer recording imports but is skipped there until the limit is raised */
    captureLimitBytes(): number;
    hashBytes(bytes: Uint8Array): Promise<string>;
    /** Automatic processing is on and its consent is current: it, not the capture inbox, transcribes an imported audio note. Absent = off. */
    processingReady?(): boolean;
    /** The meeting pipeline's import handshake (absent while automatic processing is off: the import is then byte-identical to before). */
    hooks?(): ImportHooks | null;
}

/** What an audio import tells the meeting pipeline, so a note is born claimed and a crash is reconcilable. */
export interface ImportClaim {
    plaudId: string;
    kind: ImportKind['kind'];
    kindSource: ImportKind['source'];
    notePath: string;
    audioPath: string;
    audioSha256: string;
    /** Who was there, said before the import, and the day (YYYY-MM-DD) */
    planned?: { present: readonly PersonRef[]; recorded: string };
    /** Who was on the invite, as the person pasted it */
    invite?: Invite;
}
export interface ImportHooks {
    /** Before any write: durably record an `importing` claim and return the meeting id the note will carry. */
    onImporting(claim: ImportClaim): Promise<Result<{ meetingId: string }>>;
    /** The import committed. */
    onImported(plaudId: string): Promise<void>;
    /** The import was rolled back or abandoned: forget the claim. */
    onImportAbandoned(plaudId: string): Promise<void>;
}
export interface ImportOptions {
    /** The kind chosen or guessed per recording id (only used while the hooks are present) */
    kinds?: Readonly<Record<string, ImportKind>>;
    /** Who was there, per recording id */
    present?: Readonly<Record<string, readonly PersonRef[]>>;
    /** Who was on the invite, per recording id */
    invites?: Readonly<Record<string, Invite>>;
}

export type ImportStatus = 'imported' | 'already-handled' | 'failed' | 'not-attempted';
export interface ImportOutcome {
    id: string;
    status: ImportStatus;
    path?: string;
    code?: string;
    /** A guidance code the person should know about even though the recording was imported */
    warning?: string;
    /** Audio mode: a size guidance code (the audio is stored; the capture inbox may not transcribe it) */
    notice?: string;
    /** Plaud had a transcript, so nobody is asked who spoke and the people named before the import have no place */
    presentUnused?: true;
}
export interface LinkOutcome { path: string; sidecar: string; warning?: string; notice?: string }
export interface HiddenRow { id: string; entry: LedgerEntry }
export interface HandledRow { id: string; entry: LedgerEntry }
export interface ListResult {
    rows: PlaudRecording[];
    hidden: HiddenRow[];
    /** Recordings already imported or linked within the window (shown greyed) */
    handled: HandledRow[];
    /** Recordings with an interrupted write that needs the person's decision */
    check: Array<{ id: string; pending: Pending }>;
    /** Ids that more than one note carries */
    duplicates: string[];
    /** YYYY-MM-DD: how far back the CLI was asked */
    since: string;
    /** The window was cut to the CLI's limit */
    cut: boolean;
}
export type PendingAction = 'is-import' | 'forget' | 'keep-file';

const FATAL = new Set(['plaud-audio-needs-capture', 'plaud-cli-missing', 'plaud-signed-out', 'plaud-desktop-only', 'plaud-cli-stuck', 'plaud-cancelled', 'plaud-ledger-corrupt', 'plaud-ledger-unsaved']);
const dateString = (ms: number): string => {
    const d = new Date(ms);
    return isoDay(d);
};
const dayStart = (isoDate: string): number | null => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : null;
};
const metaOf = (rec: PlaudRecording): { title: string; recorded: string; duration: string } => ({ title: rec.title, recorded: rec.recorded, duration: rec.duration });

export class PlaudService {
    private running = false;
    private controller: AbortController | null = null;

    constructor(private readonly env: PlaudEnv) {}

    /**
     * The meeting pipeline renamed an imported note: the record follows, so "Open note" still opens it. Only an imported entry still
     * pointing at `from` changes; anything else is left as it is.
     */
    async moveNotePath(id: string, from: string, to: string): Promise<Result<void>> {
        // Not `exclusive`: this changes one path of an imported entry and must not be refused ("busy") because an import is running.
        const gate = this.gate();
        if (!gate.ok) return err(gate.error);
        const ledger = gate.value;
        const entry = ledger.entries[id];
        if (!entry || entry.state !== 'imported' || entry.path !== from) return ok(undefined);
        ledger.entries[id] = { ...entry, path: to };
        return this.env.ledger.save(ledger);
    }

    /** Aborts the running operation (feature off, unload). Writes already past their write-ahead save finish. */
    abort(): void {
        this.controller?.abort();
    }

    isBusy(): boolean {
        return this.running;
    }

    /** Runs `fn` alone. A second caller while one runs gets `plaud-busy`; nothing here throws. */
    private async exclusive<T>(fn: (signal: AbortSignal) => Promise<Result<T>>): Promise<Result<T>> {
        if (this.running) return err('plaud-busy');
        this.running = true;
        const controller = new AbortController();
        this.controller = controller;
        try {
            return await fn(controller.signal);
        } catch (e) {
            logger.error('PlaudImport', 'The operation failed unexpectedly', e);
            return err('plaud-import-failed');
        } finally {
            this.running = false;
            this.controller = null;
        }
    }

    private gate(): Result<PlaudLedger> {
        if (!this.env.ownsImport()) return err('plaud-other-device');
        return ok(this.env.ledger.get());
    }

    // ---- listing ----------------------------------------------------------------------------------------------------------------

    listNew(): Promise<Result<ListResult>> {
        return this.exclusive(async (signal) => this.discover(signal));
    }

    /** A scheduled look: the same discovery as `listNew`, answering only how many recordings are new. It imports and hides nothing. */
    checkNew(): Promise<Result<number>> {
        return this.exclusive(async (signal) => {
            const found = await this.discover(signal);
            return found.ok ? ok(found.value.rows.length) : err(found.error);
        });
    }

    private async discover(signal: AbortSignal): Promise<Result<ListResult>> {
        const gate = this.gate();
        if (!gate.ok) return err(gate.error);
        const recovered = await this.recoverInner();
        if (!recovered.ok) return err(recovered.error);
        const reconciled = await this.reconcileInner();
        if (!reconciled.ok) return err(reconciled.error);
        let ledger = this.env.ledger.get();
        const now = this.env.now();

        // The window reaches back at least the look-back period, and further to the last import and to any recording that was shown and left open.
        const floor = now - Math.max(PLAUD_MIN_DAYS, this.env.lookbackDays()) * DAY_MS;
        let start = floor;
        if (ledger.lastImportAt !== undefined) start = Math.min(start, ledger.lastImportAt);
        for (const s of Object.values(ledger.seen)) {
            const at = dayStart(s.recorded);
            if (at !== null && now - at <= PLAUD_SEEN_ANCHOR_DAYS * DAY_MS) start = Math.min(start, at);
        }
        const wanted = Math.floor((now - start) / DAY_MS) + 1;
        const days = Math.min(PLAUD_MAX_DAYS, Math.max(PLAUD_MIN_DAYS, wanted));
        const queried = await this.env.cli.recent(days, signal);
        if (!queried.ok) return err(queried.error);

        const since = dateString(now - days * DAY_MS);
        const returned = new Set(queried.value.map((r) => r.id));
        const before = cloneLedger(ledger);
        // A recording the window covered that the CLI no longer returns (deleted or moved in Plaud) stops being offered.
        for (const [id, s] of Object.entries(ledger.seen)) if (s.recorded >= since && !returned.has(id)) delete ledger.seen[id];
        const rows: PlaudRecording[] = [];
        for (const rec of queried.value) {
            if (ledger.entries[rec.id] || ledger.pending[rec.id]) continue;
            rows.push(rec);
            ledger.seen[rec.id] ??= { ...metaOf(rec), firstSeenAt: now };
        }
        rows.sort((a, b) => b.recorded.localeCompare(a.recorded));
        if (!sameJson(before, ledger)) {
            const saved = await this.env.ledger.save(ledger);
            if (!saved.ok) return err(saved.error);
            ledger = this.env.ledger.get();
        }
        const hidden = Object.entries(ledger.entries)
            .filter(([, e]) => e.state === 'declined')
            .map(([id, entry]) => ({ id, entry }))
            .sort((a, b) => b.entry.recorded.localeCompare(a.entry.recorded));
        // What the CLI returned that is already imported or linked, read-only: shown greyed so the list explains what happened to a recording.
        const handled = Object.entries(ledger.entries)
            .filter(([id, e]) => e.state !== 'declined' && returned.has(id))
            .map(([id, entry]) => ({ id, entry }))
            .sort((a, b) => b.entry.recorded.localeCompare(a.entry.recorded));
        const check = Object.entries(ledger.pending).filter(([, p]) => p.ambiguous === true).map(([id, pending]) => ({ id, pending }));
        return ok({ rows, hidden, handled, check, duplicates: reconciled.value, since, cut: wanted > PLAUD_MAX_DAYS });
    }

    private async reconcileInner(): Promise<Result<string[]>> {
        const result = await reconcileLedger(
            { ledger: this.env.ledger.get(), notes: this.env.vault.notesWithPlaudId(), transcriptRoots: [...this.env.transcriptRoots(), normalisePath(this.env.sidecarFolder())] },
            { readText: (p) => this.env.vault.readText(p), checkExists: (p) => this.env.vault.checkExists(p), today: () => dateString(this.env.now()), nowIso: () => new Date(this.env.now()).toISOString() },
        );
        if (result.changed) {
            const saved = await this.env.ledger.save(result.ledger);
            if (!saved.ok) return err(saved.error);
        }
        return ok(result.duplicates);
    }

    // ---- import -----------------------------------------------------------------------------------------------------------------

    importMany(recs: readonly PlaudRecording[], opts: ImportOptions = {}): Promise<Result<BatchResult<ImportOutcome>>> {
        return this.exclusive(async (signal) => {
            const gate = this.gate();
            if (!gate.ok) return err(gate.error);
            const items: ImportOutcome[] = [];
            let stop: string | null = null;
            for (const rec of recs) {
                if (stop !== null || signal.aborted) {
                    items.push({ id: rec.id, status: 'not-attempted', ...(stop !== null ? { code: stop } : {}) });
                    continue;
                }
                const mode = this.env.importAs();
                let outcome = mode === 'audio' ? await this.importOneAudio(rec, signal, opts.kinds?.[rec.id], opts.present?.[rec.id], opts.invites?.[rec.id]) : await this.importOne(rec, signal);
                if (mode === 'auto' && outcome.status === 'imported' && (opts.present?.[rec.id]?.length ?? 0) + (opts.invites?.[rec.id]?.invited.length ?? 0) > 0) outcome = { ...outcome, presentUnused: true };
                // Auto: the audio is fetched only when Plaud itself says the recording has no transcript (no plan, or not yet transcribed).
                // Any other failure stays a failure: an ambiguous error must not send a recording's audio anywhere.
                if (mode === 'auto' && outcome.status === 'failed' && (outcome.code === 'plaud-transcript-none' || outcome.code === 'plaud-transcript-empty')) outcome = await this.importOneAudio(rec, signal, opts.kinds?.[rec.id], opts.present?.[rec.id], opts.invites?.[rec.id]);
                items.push(outcome);
                if (outcome.status === 'failed' && outcome.code && FATAL.has(outcome.code)) stop = outcome.code;
            }
            return ok(batchOf(items));
        });
    }

    private async importOne(rec: PlaudRecording, signal: AbortSignal): Promise<ImportOutcome> {
        const fail = (code: string): ImportOutcome => ({ id: rec.id, status: 'failed', code });
        if (!isPlaudId(rec.id)) return fail('plaud-id-invalid');
        const handled = (l: PlaudLedger): boolean => Boolean(l.entries[rec.id] || l.pending[rec.id]);
        if (handled(this.env.ledger.get())) return { id: rec.id, status: 'already-handled' };

        const transcript = await this.env.cli.transcript(rec.id, signal);
        if (!transcript.ok) return fail(transcript.error);
        if (signal.aborted) return { id: rec.id, status: 'not-attempted', code: 'plaud-cancelled' };

        const folder = checkImportFolder(this.env.importFolder(), (p) => this.env.vault.isProtected(p), this.env.configDir());
        if (!folder.ok) return fail(folder.error);
        const made = await this.env.vault.ensureFolder(folder.value);
        if (!made.ok) return fail(made.error);
        const named = await this.freeName(rec, folder.value);
        if (!named.ok) return fail(named.error);
        const path = named.value;
        const text = renderNote(rec, transcript.value.lines);
        const hash = await this.env.hashText(text);

        // Revalidate, then write-ahead: the intent is saved or nothing is created.
        if (handled(this.env.ledger.get())) return { id: rec.id, status: 'already-handled' };
        if (signal.aborted) return { id: rec.id, status: 'not-attempted', code: 'plaud-cancelled' };
        const intent = this.env.ledger.get();
        intent.pending[rec.id] = { kind: 'import', path, hash, at: new Date(this.env.now()).toISOString(), ...metaOf(rec) };
        const marked = await this.env.ledger.save(intent);
        if (!marked.ok) return fail(marked.error);

        const created = await this.env.vault.createNote(path, text);
        if (!created.ok) {
            await this.dropPending(rec.id);
            return fail(created.error === 'exists' ? 'plaud-import-failed' : created.error);
        }
        const done = this.env.ledger.get();
        delete done.pending[rec.id];
        delete done.seen[rec.id];
        done.entries[rec.id] = { state: 'imported', at: new Date(this.env.now()).toISOString(), ...metaOf(rec), path };
        done.lastImportAt = this.env.now();
        const saved = await this.env.ledger.save(done);
        // The note exists; the intent stays and `recover()` finishes the record.
        return { id: rec.id, status: 'imported', path, ...(saved.ok ? {} : { warning: saved.error }) };
    }

    // ---- audio mode -------------------------------------------------------------------------------------------------------------

    /** The audio folder is judged like the transcript folder: not protected, not kept out, and outside every inbox folder (so the file is never a bare capture). */
    private audioDestination(): Result<string> {
        const folder = normalisePath(this.env.audioFolder());
        // An embed cannot name a file whose path holds a link delimiter: refuse before writing anything.
        if (/[#[\]|^]/.test(folder)) return err('plaud-audio-folder-unsafe');
        const where = this.env.sidecarEligibility(`${folder}/audio.ogg`);
        if (where.ok) return ok(folder);
        // The transcript folder's guidance would point at the wrong setting.
        return err(where.error === 'plaud-sidecar-in-inbox' ? 'plaud-audio-folder-in-inbox' : where.error === 'plaud-sidecar-kept-out' ? 'plaud-audio-folder-kept-out' : where.error);
    }

    /** Fetch, check and download one recording's audio. The signed link lives only in this function's locals. */
    private async fetchAudio(rec: PlaudRecording, signal: AbortSignal): Promise<Result<{ bytes: Uint8Array; ext: string }>> {
        const link = await this.env.cli.audioUrl(rec.id, signal);
        if (!link.ok) return err(link.error);
        const checked = checkAudioUrl(link.value, this.env.now());
        if (!checked.ok) return err(checked.error);
        const got = await this.env.audio.download(link.value, checked.value.ext, PLAUD_AUDIO_MAX_BYTES, signal);
        if (!got.ok) return err(got.error);
        return ok({ bytes: got.value, ext: checked.value.ext });
    }

    /** Which guidance the person needs for a recording the capture inbox will not transcribe as it is set up. */
    private sizeNotice(bytes: number): string | undefined {
        if (bytes > CAPTURE_MAX_ATTACHMENT_MB_CEILING * 1024 * 1024) return 'plaud-audio-over-capture-ceiling';
        if (bytes > this.env.captureLimitBytes()) return 'plaud-audio-over-capture-limit';
        return undefined;
    }

    private async importOneAudio(rec: PlaudRecording, signal: AbortSignal, kind?: ImportKind, present?: readonly PersonRef[], invite?: Invite): Promise<ImportOutcome> {
        const fail = (code: string): ImportOutcome => (code === 'plaud-cancelled' ? { id: rec.id, status: 'not-attempted', code } : { id: rec.id, status: 'failed', code });
        if (!isPlaudId(rec.id)) return fail('plaud-id-invalid');
        const handled = (l: PlaudLedger): boolean => Boolean(l.entries[rec.id] || l.pending[rec.id]);
        if (handled(this.env.ledger.get())) return { id: rec.id, status: 'already-handled' };
        // Without the capture inbox (or the meeting pipeline) nothing would transcribe the audio.
        // The pipeline stands in only when it can really take this recording: a kind and a live handshake, resolved before anything downloads.
        if (!this.env.captureReady() && !(this.env.processingReady?.() && kind && this.env.hooks?.())) return fail('plaud-audio-needs-capture');
        const dest = this.audioDestination();
        if (!dest.ok) return fail(dest.error);
        const folder = checkImportFolder(this.env.importFolder(), (p) => this.env.vault.isProtected(p), this.env.configDir());
        if (!folder.ok) return fail(folder.error);

        const audio = await this.fetchAudio(rec, signal);
        if (!audio.ok) return fail(audio.error);
        if (signal.aborted) return fail('plaud-cancelled');
        const { bytes, ext } = audio.value;

        const madeNote = await this.env.vault.ensureFolder(folder.value);
        if (!madeNote.ok) return fail(madeNote.error);
        const madeAudio = await this.env.vault.ensureFolder(dest.value);
        if (!madeAudio.ok) return fail(madeAudio.error);
        const namedAudio = await this.freeName(rec, dest.value, ext);
        if (!namedAudio.ok) return fail(namedAudio.error);
        const audioPath = namedAudio.value;
        // The path is written as an embed: a bracket, bar, hash or caret could only come from the folder the person set.
        if (/[[\]|#^]/.test(audioPath)) return fail('plaud-folder-invalid');
        const named = await this.freeName(rec, folder.value);
        if (!named.ok) return fail(named.error);
        const path = named.value;
        const audioHash = await this.env.hashBytes(bytes);

        // The meeting pipeline's handshake: a durable `importing` claim before any write, and the meeting id the note is born with.
        const hooks = kind ? this.env.hooks?.() ?? null : null;
        let claim: { meetingId: string; kind: ImportKind['kind'] } | undefined;
        if (hooks && kind) {
            const claimed = await hooks.onImporting({ plaudId: rec.id, kind: kind.kind, kindSource: kind.source, notePath: path, audioPath, audioSha256: audioHash, ...(present && present.length > 0 ? { planned: { present, recorded: rec.recorded } } : {}), ...(invite ? { invite } : {}) });
            if (!claimed.ok) return fail(claimed.error);
            claim = { meetingId: claimed.value.meetingId, kind: kind.kind };
        }
        const abandon = async (): Promise<void> => { if (hooks && claim) await hooks.onImportAbandoned(rec.id); };
        const text = renderAudioNote(rec, audioPath, claim);
        const hash = await this.env.hashText(text);

        if (handled(this.env.ledger.get())) { await abandon(); return { id: rec.id, status: 'already-handled' }; }
        if (signal.aborted) { await abandon(); return fail('plaud-cancelled'); }
        const intent = this.env.ledger.get();
        intent.pending[rec.id] = { kind: 'import', path, hash, audio: audioPath, audioHash, at: new Date(this.env.now()).toISOString(), ...metaOf(rec) };
        const marked = await this.env.ledger.save(intent);
        if (!marked.ok) { await abandon(); return fail(marked.error); }

        const wroteAudio = await this.env.vault.createAudio(audioPath, bytes);
        if (!wroteAudio.ok) {
            await this.dropPending(rec.id);
            await abandon();
            return fail(wroteAudio.error === 'exists' ? 'plaud-import-failed' : wroteAudio.error);
        }
        const created = await this.env.vault.createNote(path, text);
        if (!created.ok) {
            const rb = await this.rollbackAudio(rec.id, audioPath, audioHash);
            if (rb.ok) await abandon();
            return fail(!rb.ok && rb.error === 'plaud-ledger-unsaved' ? rb.error : created.error === 'exists' ? 'plaud-import-failed' : created.error);
        }
        const done = this.env.ledger.get();
        delete done.pending[rec.id];
        delete done.seen[rec.id];
        done.entries[rec.id] = { state: 'imported', at: new Date(this.env.now()).toISOString(), ...metaOf(rec), path, audio: audioPath };
        done.lastImportAt = this.env.now();
        const saved = await this.env.ledger.save(done);
        if (hooks && claim) await hooks.onImported(rec.id);
        // The capture inbox's size limit is irrelevant to a recording the meeting pipeline claimed: the pipeline transcribes it.
        const notice = claim ? undefined : this.sizeNotice(bytes.byteLength);
        return { id: rec.id, status: 'imported', path, ...(saved.ok ? {} : { warning: saved.error }), ...(notice ? { notice } : {}) };
    }

    /** Trash an audio file this run created, only while its bytes still hash to what was written; clear the intent. */
    private async rollbackAudio(id: string, audioPath: string, audioHash: string): Promise<Result<void>> {
        const read = await this.env.vault.readAudio(audioPath);
        if (!read.ok) {
            await this.markAmbiguous(id);
            return err(read.error);
        }
        if (read.value !== null) {
            if ((await this.env.hashBytes(read.value)) !== audioHash) {
                await this.markAmbiguous(id);
                return ok(undefined);
            }
            const trashed = await this.env.vault.trashFile(audioPath);
            if (!trashed.ok) {
                await this.markAmbiguous(id);
                return trashed;
            }
        }
        return this.dropPending(id);
    }

    private async linkAudio(rec: PlaudRecording, path: string, baseline: string, signal: AbortSignal): Promise<Result<LinkOutcome>> {
        const dest = this.audioDestination();
        if (!dest.ok) return err(dest.error);
        const audio = await this.fetchAudio(rec, signal);
        if (!audio.ok) return err(audio.error);
        if (signal.aborted) return err('plaud-cancelled');
        const { bytes, ext } = audio.value;

        const made = await this.env.vault.ensureFolder(dest.value);
        if (!made.ok) return err(made.error);
        const named = await this.freeName(rec, dest.value, ext);
        if (!named.ok) return err(named.error);
        const audioPath = named.value;
        if (/[[\]|#^]/.test(audioPath)) return err('plaud-folder-invalid');
        const where = this.env.sidecarEligibility(audioPath);
        if (!where.ok) return err(where.error);
        const alias = displayTitle(rec.title);
        const plan = planLink(baseline, rec, audioPath, alias, 'audio');
        if (!plan.ok) return err(plan.error);
        const audioHash = await this.env.hashBytes(bytes);

        if (signal.aborted) return err('plaud-cancelled');
        const l1 = this.env.ledger.get();
        if (l1.entries[rec.id] || l1.pending[rec.id]) return err('plaud-already-handled');
        l1.pending[rec.id] = { kind: 'link', phase: 'intent', notePath: path, sidecar: audioPath, sidecarHash: audioHash, binary: true, at: new Date(this.env.now()).toISOString(), ...metaOf(rec) };
        const marked = await this.env.ledger.save(l1);
        if (!marked.ok) return err(marked.error);

        const created = await this.env.vault.createAudio(audioPath, bytes);
        if (!created.ok) {
            await this.dropPending(rec.id);
            return err(created.error === 'exists' ? 'plaud-import-failed' : created.error);
        }
        const l2 = this.env.ledger.get();
        const pending = l2.pending[rec.id];
        if (pending?.kind === 'link') pending.phase = 'sidecar-created';
        const phased = await this.env.ledger.save(l2);
        if (!phased.ok) {
            const rb = await this.rollbackAudio(rec.id, audioPath, audioHash);
            return err(!rb.ok && rb.error === 'plaud-ledger-unsaved' ? rb.error : phased.error);
        }

        const edit = await this.env.vault.applyLink(path, baseline, (current) => {
            const live = this.env.linkEligibilitySync(path, current);
            if (!live.ok) return err(live.error);
            const next = planLink(current, rec, audioPath, alias, 'audio');
            return next.ok ? ok(next.value.text) : err(next.error);
        });
        if (!edit.ok) {
            const rb = await this.rollbackAudio(rec.id, audioPath, audioHash);
            if (!rb.ok && rb.error === 'plaud-ledger-unsaved') return err(rb.error);
            if (edit.error === 'rejected') return err('rejected');
            return err(edit.error === 'baseline-changed' || edit.error === 'range-invalid' ? 'plaud-note-changed' : edit.error.startsWith('plaud-') || edit.error.startsWith('capture-') ? edit.error : 'plaud-import-failed');
        }
        const l3 = this.env.ledger.get();
        const p3 = l3.pending[rec.id];
        if (p3?.kind === 'link') p3.phase = 'note-edited';
        await this.env.ledger.save(l3);
        const l4 = this.env.ledger.get();
        delete l4.pending[rec.id];
        delete l4.seen[rec.id];
        l4.entries[rec.id] = { state: 'linked', at: new Date(this.env.now()).toISOString(), ...metaOf(rec), path, sidecar: audioPath };
        const finished = await this.env.ledger.save(l4);
        const notice = this.sizeNotice(bytes.byteLength);
        return ok({ path, sidecar: audioPath, ...(finished.ok ? {} : { warning: finished.error }), ...(notice ? { notice } : {}) });
    }

    /** `<recorded> <title>.md` in `folder`, made unique against what is really there. */
    private async freeName(rec: PlaudRecording, folder: string, ext = 'md'): Promise<Result<string>> {
        const taken = new Set<string>();
        for (let i = 0; i < 12; i++) {
            const name = fileNameFor(rec, (n) => taken.has(n), ext);
            if (name === null) break;
            const path = `${normalisePath(folder)}/${name}`;
            if (!(await this.env.vault.exists(path))) return ok(path);
            taken.add(name);
        }
        return err('plaud-import-failed');
    }

    private async dropPending(id: string): Promise<Result<void>> {
        const l = this.env.ledger.get();
        if (!l.pending[id]) return ok(undefined);
        delete l.pending[id];
        return this.env.ledger.save(l);
    }

    /** Keep the intent and mark it for the person: the cleanup could not be confirmed. */
    private async markAmbiguous(id: string): Promise<void> {
        const l = this.env.ledger.get();
        const p = l.pending[id];
        if (!p || p.ambiguous) return;
        l.pending[id] = { ...p, ambiguous: true };
        await this.env.ledger.save(l);
    }

    // ---- hide and unhide --------------------------------------------------------------------------------------------------------

    declineMany(recs: readonly PlaudRecording[]): Promise<Result<BatchResult<ImportOutcome>>> {
        return this.exclusive(async () => {
            const gate = this.gate();
            if (!gate.ok) return err(gate.error);
            const ledger = this.env.ledger.get();
            const items: ImportOutcome[] = [];
            const at = new Date(this.env.now()).toISOString();
            for (const rec of recs) {
                if (!isPlaudId(rec.id)) items.push({ id: rec.id, status: 'failed', code: 'plaud-id-invalid' });
                else if (ledger.entries[rec.id] || ledger.pending[rec.id]) items.push({ id: rec.id, status: 'already-handled' });
                else {
                    ledger.entries[rec.id] = { state: 'declined', at, ...metaOf(rec) };
                    delete ledger.seen[rec.id];
                    items.push({ id: rec.id, status: 'imported' });
                }
            }
            const saved = await this.env.ledger.save(ledger);
            if (!saved.ok) return err(saved.error);
            return ok(batchOf(items));
        });
    }

    restore(id: string): Promise<Result<void>> {
        return this.exclusive(async () => {
            const gate = this.gate();
            if (!gate.ok) return err(gate.error);
            const ledger = this.env.ledger.get();
            const entry = ledger.entries[id];
            if (!entry || entry.state !== 'declined') return ok(undefined);
            delete ledger.entries[id];
            ledger.seen[id] = { title: entry.title, recorded: entry.recorded, duration: entry.duration, firstSeenAt: this.env.now() };
            return this.env.ledger.save(ledger);
        });
    }

    // ---- link -------------------------------------------------------------------------------------------------------------------

    linkOne(rec: PlaudRecording, notePath: string): Promise<Result<LinkOutcome>> {
        return this.exclusive(async (signal) => {
            const gate = this.gate();
            if (!gate.ok) return err(gate.error);
            if (!isPlaudId(rec.id)) return err('plaud-id-invalid');
            if (!this.env.captureReady()) return err('plaud-link-needs-capture');
            const l0 = this.env.ledger.get();
            if (l0.entries[rec.id] || l0.pending[rec.id]) return err('plaud-already-handled');

            const path = normalisePath(notePath);
            if (!/\.md$/i.test(path)) return err('plaud-note-unreadable');
            if (this.env.vault.isProtected(path)) return err('plaud-note-protected');
            if (this.env.meetingsOwn?.(path) || !this.env.inboxFolders().some((f) => isInsideOrEqual(path, normalisePath(f)))) return err('plaud-note-not-in-inbox');
            const read = await this.env.vault.readText(path);
            if (!read.ok || read.value === null) return err('plaud-note-unreadable');
            const baseline = read.value;
            const eligible = await this.env.linkEligibility(path, baseline);
            if (!eligible.ok) return err(eligible.error);
            if (this.env.importAs() === 'audio') return this.linkAudio(rec, path, baseline, signal);

            const transcript = await this.env.cli.transcript(rec.id, signal);
            if (!transcript.ok) return err(transcript.error);
            if (signal.aborted) return err('plaud-cancelled');

            const folder = normalisePath(this.env.sidecarFolder());
            const made = await this.env.vault.ensureFolder(folder);
            if (!made.ok) return err(made.error);
            const named = await this.freeName(rec, folder);
            if (!named.ok) return err(named.error);
            const sidecar = named.value;
            // The path must be writable as a link target: a bracket, bar, hash or caret would make the block unreadable.
            if (/[[\]|#^]/.test(sidecar)) return err('plaud-folder-invalid');
            const where = this.env.sidecarEligibility(sidecar);
            if (!where.ok) return err(where.error);
            const alias = displayTitle(rec.title);
            // Judged on the note as it is now, before any file is created.
            const plan = planLink(baseline, rec, sidecar, alias);
            if (!plan.ok) return err(plan.error);
            const sidecarText = renderNote(rec, transcript.value.lines);
            const sidecarHash = await this.env.hashText(sidecarText);

            if (signal.aborted) return err('plaud-cancelled');
            const l1 = this.env.ledger.get();
            if (l1.entries[rec.id] || l1.pending[rec.id]) return err('plaud-already-handled');
            l1.pending[rec.id] = { kind: 'link', phase: 'intent', notePath: path, sidecar, sidecarHash, at: new Date(this.env.now()).toISOString(), ...metaOf(rec) };
            const marked = await this.env.ledger.save(l1);
            if (!marked.ok) return err(marked.error);

            const created = await this.env.vault.createNote(sidecar, sidecarText);
            if (!created.ok) {
                await this.dropPending(rec.id);
                return err(created.error === 'exists' ? 'plaud-import-failed' : created.error);
            }
            const l2 = this.env.ledger.get();
            const pending = l2.pending[rec.id];
            if (pending?.kind === 'link') pending.phase = 'sidecar-created';
            const phased = await this.env.ledger.save(l2);
            if (!phased.ok) {
                await this.rollbackSidecar(rec.id, sidecar, sidecarHash);
                return err(phased.error);
            }

            const edit = await this.env.vault.applyLink(path, baseline, (current) => {
                const live = this.env.linkEligibilitySync(path, current);
                if (!live.ok) return err(live.error);
                const next = planLink(current, rec, sidecar, alias);
                return next.ok ? ok(next.value.text) : err(next.error);
            });
            if (!edit.ok) {
                // Pre-commit: the note was not changed. The transcript file we made goes (only while its bytes are still ours).
                await this.rollbackSidecar(rec.id, sidecar, sidecarHash);
                if (edit.error === 'rejected') return err('rejected');
                return err(edit.error === 'baseline-changed' || edit.error === 'range-invalid' ? 'plaud-note-changed' : edit.error.startsWith('plaud-') || edit.error.startsWith('capture-') ? edit.error : 'plaud-import-failed');
            }
            // Post-commit: the note references the transcript file. It is never trashed from here on.
            const l3 = this.env.ledger.get();
            const p3 = l3.pending[rec.id];
            if (p3?.kind === 'link') p3.phase = 'note-edited';
            await this.env.ledger.save(l3);
            const l4 = this.env.ledger.get();
            delete l4.pending[rec.id];
            delete l4.seen[rec.id];
            l4.entries[rec.id] = { state: 'linked', at: new Date(this.env.now()).toISOString(), ...metaOf(rec), path, sidecar };
            const finished = await this.env.ledger.save(l4);
            return ok({ path, sidecar, ...(finished.ok ? {} : { warning: finished.error }) });
        });
    }

    /** Trash a transcript file this run created, only while its bytes still hash to what was written; clear the intent. */
    private async rollbackSidecar(id: string, sidecar: string, sidecarHash: string): Promise<Result<void>> {
        const read = await this.env.vault.readText(sidecar);
        if (!read.ok) {
            await this.markAmbiguous(id);
            return err(read.error);
        }
        if (read.value !== null) {
            // Bytes that are not the ones this run wrote belong to the person: kept, and the intent is left for them to settle.
            if ((await this.env.hashText(read.value)) !== sidecarHash) {
                await this.markAmbiguous(id);
                return ok(undefined);
            }
            const trashed = await this.env.vault.trashFile(sidecar);
            if (!trashed.ok) {
                await this.markAmbiguous(id);
                return trashed;
            }
        }
        return this.dropPending(id);
    }

    // ---- recovery ---------------------------------------------------------------------------------------------------------------

    /** Finishes or drops interrupted writes. Run when the plugin starts and before every list. */
    recover(): Promise<Result<void>> {
        return this.exclusive(async () => {
            const gate = this.gate();
            if (!gate.ok) return err(gate.error);
            return this.recoverInner();
        });
    }

    private async recoverInner(): Promise<Result<void>> {
        const start = this.env.ledger.get();
        for (const [id, p] of Object.entries(start.pending)) {
            if (p.ambiguous) continue;
            const ledger = this.env.ledger.get();
            const at = new Date(this.env.now()).toISOString();
            const meta = { title: p.title, recorded: p.recorded, duration: p.duration };
            const ambiguous = (): void => { ledger.pending[id] = { ...p, ambiguous: true }; };
            if (p.kind === 'import' && p.audio !== undefined && p.audioHash !== undefined) {
                // Two artifacts, judged together: a note that matches is the import only while its audio is there and still ours.
                const noteRead = await this.env.vault.readText(p.path);
                const audioRead = await this.env.vault.readAudio(p.audio);
                if (!noteRead.ok || !audioRead.ok) continue;
                const noteText = noteRead.value;
                const audioBytes = audioRead.value;
                const audioOurs = audioBytes !== null && (await this.env.hashBytes(audioBytes)) === p.audioHash;
                if (noteText === null) {
                    if (audioBytes === null) delete ledger.pending[id];
                    else if (audioOurs && (await this.env.vault.trashFile(p.audio)).ok) delete ledger.pending[id];
                    else ambiguous();
                } else if ((await this.env.hashText(noteText)) === p.hash || readFrontmatterRecord(noteText)?.['plaud-id'] === id) {
                    if (audioOurs) {
                        delete ledger.pending[id];
                        delete ledger.seen[id];
                        ledger.entries[id] = { state: 'imported', at, ...meta, path: p.path, audio: p.audio };
                    } else ambiguous();
                } else ambiguous();
            } else if (p.kind === 'import') {
                const read = await this.env.vault.readText(p.path);
                // What cannot be read cannot be judged: the intent stays as it is and the next look tries again.
                if (!read.ok) continue;
                const text = read.value;
                if (text === null) {
                    if (await this.env.vault.exists(p.path)) ambiguous();
                    else delete ledger.pending[id];
                } else if ((await this.env.hashText(text)) === p.hash || readFrontmatterRecord(text)?.['plaud-id'] === id) {
                    delete ledger.pending[id];
                    delete ledger.seen[id];
                    ledger.entries[id] = { state: 'imported', at, ...meta, path: p.path };
                } else ambiguous();
            } else {
                const noteRead = await this.env.vault.readText(p.notePath);
                // The linked file is text (a transcript) or bytes (audio): either way only its presence and whether it is still ours matter here.
                let sidecarPresent: boolean;
                let sidecarOurs: boolean;
                if (p.binary === true) {
                    const bin = await this.env.vault.readAudio(p.sidecar);
                    if (!bin.ok) continue;
                    sidecarPresent = bin.value !== null;
                    sidecarOurs = bin.value !== null && (await this.env.hashBytes(bin.value)) === p.sidecarHash;
                } else {
                    const txt = await this.env.vault.readText(p.sidecar);
                    if (!txt.ok) continue;
                    sidecarPresent = txt.value !== null;
                    sidecarOurs = txt.value !== null && (await this.env.hashText(txt.value)) === p.sidecarHash;
                }
                // Neither the note nor the linked file may be guessed at: an unreadable one leaves the intent untouched.
                if (!noteRead.ok) continue;
                const noteText = noteRead.value;
                const block = noteText === null ? null : readPlaudBlock(noteText);
                const target = block?.ok === true && block.value !== null ? (p.binary === true ? blockTargetPath(block.value.link) : linkTargetPath(block.value.link)) : null;
                const linked = noteText !== null && target === p.sidecar && readFrontmatterRecord(noteText)?.['plaud-id'] === id;
                if (linked && p.binary === true && !(sidecarPresent && sidecarOurs)) {
                    // The note says linked but the audio it embeds is gone or changed: never record it as done.
                    ambiguous();
                } else if (linked) {
                    delete ledger.pending[id];
                    delete ledger.seen[id];
                    ledger.entries[id] = { state: 'linked', at, ...meta, path: p.notePath, sidecar: p.sidecar };
                } else if (p.phase === 'note-edited' || noteText === null) {
                    // The note edit was committed, or the note is gone (renamed or moved): the linked file may be referenced, so it is never trashed here.
                    ambiguous();
                } else if (!sidecarPresent) {
                    if (await this.env.vault.exists(p.sidecar)) ambiguous();
                    else delete ledger.pending[id];
                } else if (sidecarOurs) {
                    // Not linked and the file is ours: roll the half-made link back, and forget the intent only once the file is really gone.
                    const trashed = await this.env.vault.trashFile(p.sidecar);
                    if (trashed.ok) delete ledger.pending[id];
                    else ambiguous();
                } else ambiguous();
            }
            const saved = await this.env.ledger.save(ledger);
            if (!saved.ok) return err(saved.error);
        }
        return ok(undefined);
    }

    /** The person's decision on an interrupted write that could not be settled on its own. */
    resolvePending(id: string, action: PendingAction): Promise<Result<void>> {
        return this.exclusive(async () => {
            const gate = this.gate();
            if (!gate.ok) return err(gate.error);
            const ledger = this.env.ledger.get();
            const p = ledger.pending[id];
            if (!p) return ok(undefined);
            if (action === 'is-import' && p.kind === 'import') {
                if (p.audio !== undefined) {
                    // An audio import is only the import while its audio is there and still ours.
                    const audio = await this.env.vault.readAudio(p.audio);
                    if (!audio.ok || audio.value === null || (await this.env.hashBytes(audio.value)) !== p.audioHash) return err('plaud-audio-missing');
                }
                ledger.entries[id] = { state: 'imported', at: new Date(this.env.now()).toISOString(), title: p.title, recorded: p.recorded, duration: p.duration, path: p.path, ...(p.audio !== undefined ? { audio: p.audio } : {}) };
                delete ledger.seen[id];
            }
            delete ledger.pending[id];
            return this.env.ledger.save(ledger);
        });
    }
}

function batchOf(items: ImportOutcome[]): BatchResult<ImportOutcome> {
    const errors: BatchError[] = items.filter((i) => i.status === 'failed').map((i) => ({ source: i.id, error: i.code ?? 'plaud-import-failed' }));
    const warnings = items.flatMap((i) => [...(i.warning ? [i.warning] : []), ...(i.notice ? [i.notice] : [])]);
    const ok = items.filter((i) => i.status === 'imported').length;
    return { items, errors, warnings, isPartial: ok > 0 && ok < items.length };
}
