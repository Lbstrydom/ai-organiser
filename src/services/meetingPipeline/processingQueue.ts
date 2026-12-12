/**
 * The pipeline's worker: runs each journal entry through transcribe, guard, kind check, speaker names, generate and write, each stage
 * durable. Two jobs at most; at most one large-audio job in transcription. One failure marks only that entry. Pure of Obsidian: every
 * effect is a port, so the whole flow (including crash and pause behaviour) is tested with fakes.
 */
import { Result, err, ok } from '../../core/result';
import { refineRecordingKind } from '../plaudImport/plaudTypes';
import { advance, hasAutoAttempts, resumeStage, type JournalEntry, type ProcessingJournal, type Stage } from './processingJournal';
import { distinctSpeakers, type TranscriptLine } from './transcriptFile';
import type { NoteContent } from './meetingNoteFormat';
import type { Transcribed } from './transcribeRecording';

export const PROCESSING_CONCURRENCY = 2;
/** Codes that pause the whole queue instead of failing one entry (the person must act first). */
export const PAUSING_CODES: readonly string[] = ['plaud-process-consent-stale', 'plaud-process-consent-needed'];

export interface QueuePorts {
    journal: { get(): ProcessingJournal; save(next: ProcessingJournal): Promise<Result<void>> };
    /** The automatic processing setting is on and its consent is current */
    enabled(): boolean;
    isLarge(entry: JournalEntry): Promise<boolean>;
    transcribe(entry: JournalEntry, signal: AbortSignal): Promise<Result<Transcribed>>;
    /** The sweep guard on the transcript text: false = kept out */
    transcriptAllowed(entry: JournalEntry, text: string): boolean;
    /** Grounded speaker names applied to `Speaker N` labels; fails open (returns the lines unchanged) */
    nameSpeakers(lines: TranscriptLine[], signal: AbortSignal): Promise<TranscriptLine[]>;
    /** The consent check immediately before a generation call */
    egressAllowed(kind: 'llm'): Promise<Result<void>>;
    generate(entry: JournalEntry, lines: TranscriptLine[], signal: AbortSignal): Promise<Result<NoteContent>>;
    /** The generated content, kept outside the vault so a failed note write does not repeat the paid call */
    saveContent(entry: JournalEntry, content: NoteContent): Promise<Result<string>>;
    loadContent(entry: JournalEntry): Promise<Result<NoteContent | null>>;
    readTranscript(entry: JournalEntry): Promise<Result<TranscriptLine[]>>;
    write(entry: JournalEntry, content: NoteContent): Promise<Result<JournalEntry>>;
    now(): Date;
    onChange(): void;
    log(message: string): void;
}

export class MeetingProcessingQueue {
    private running = new Map<string, AbortController>();
    private largeBusy = false;
    private paused: string | null = null;
    private stopped = false;
    private saving: Promise<unknown> = Promise.resolve();
    private idle: Array<() => void> = [];

    constructor(private readonly p: QueuePorts) {}

    get pausedCode(): string | null { return this.paused; }
    get active(): number { return this.running.size; }

    /** Start work on whatever is runnable. Safe to call often. */
    pump(): void {
        if (this.stopped || this.paused !== null || !this.p.enabled()) return;
        for (const e of this.runnable()) {
            if (this.running.size >= PROCESSING_CONCURRENCY) break;
            if (this.running.has(e.plaudId)) continue;
            void this.launch(e);
        }
    }

    /** The person confirmed again (or fixed what paused it). */
    resume(): void { this.paused = null; this.pump(); }
    stop(): void { this.stopped = true; for (const c of this.running.values()) c.abort(); }

    /** Resolves when nothing is running and nothing more can start (tests and shutdown). */
    whenIdle(): Promise<void> {
        return this.running.size === 0 ? Promise.resolve() : new Promise((r) => { this.idle.push(r); });
    }

    /** Retry one failed entry from the stage that failed. */
    async retry(plaudId: string): Promise<Result<void>> {
        const e = this.p.journal.get().entries[plaudId];
        if (!e || e.stage !== 'failed') return err('plaud-process-note-changed');
        const r = await this.commit(advance(e, resumeStage(e), this.p.now(), { attempts: 0 }));
        if (!r.ok) return err(r.error);
        this.pump();
        return ok(undefined);
    }

    private runnable(): JournalEntry[] {
        return Object.values(this.p.journal.get().entries)
            .filter((e) => e.stage === 'queued' || e.stage === 'transcribed' || e.stage === 'generated' || hasAutoAttempts(e))
            .sort((a, b) => a.at.localeCompare(b.at));
    }

    /** Journal writes are serialised: two workers share one record. */
    private commit(entry: JournalEntry): Promise<Result<void>> {
        const run = async (): Promise<Result<void>> => {
            const j = this.p.journal.get();
            j.entries[entry.plaudId] = entry;
            const saved = await this.p.journal.save(j);
            this.p.onChange();
            return saved;
        };
        const next = this.saving.then(run, run);
        this.saving = next;
        return next;
    }

    private async launch(start: JournalEntry): Promise<void> {
        const ctl = new AbortController();
        this.running.set(start.plaudId, ctl);
        try {
            await this.process(start, ctl.signal);
        } catch (e) {
            this.p.log(`unexpected failure: ${e instanceof Error ? e.message : 'unknown'}`);
            await this.fail(start, start.stage === 'failed' ? (start.failedStage ?? 'queued') : start.stage, 'plaud-process-generate-failed');
        } finally {
            this.running.delete(start.plaudId);
            if (this.running.size === 0) { const waiting = this.idle.splice(0); for (const r of waiting) r(); }
            this.pump();
        }
    }

    private async fail(entry: JournalEntry, stage: Stage, code: string): Promise<void> {
        if (PAUSING_CODES.includes(code)) {
            // Not this entry's fault: put it back where it can resume, and hold the queue until the person acts.
            this.paused = code;
            await this.commit(advance(entry, resumeStage(entry), this.p.now()));
            return;
        }
        if (code === 'plaud-process-kept-out') { await this.commit(advance(entry, 'kept-out', this.p.now(), { code })); return; }
        await this.commit(advance(entry, 'failed', this.p.now(), { failedStage: stage, code, attempts: entry.attempts + 1 }));
    }

    /** True when the work should stop and discard what it has (turned off, shutting down, cancelled). */
    private halted(signal: AbortSignal): boolean { return this.stopped || signal.aborted || !this.p.enabled(); }

    private async process(start: JournalEntry, signal: AbortSignal): Promise<void> {
        let entry = start;
        let lines: TranscriptLine[] | null = null;
        let content: NoteContent | null = null;

        if (entry.stage === 'failed') entry = advance(entry, resumeStage(entry), this.p.now());

        // ---- transcribe ----
        if (entry.stage === 'queued') {
            const large = await this.p.isLarge(entry);
            if (large) { if (this.largeBusy) return; this.largeBusy = true; }
            try {
                const done = await this.p.transcribe(entry, signal);
                if (this.halted(signal)) return;
                if (!done.ok) { await this.fail(entry, 'transcribing', done.error); return; }
                entry = done.value.entry;
                lines = done.value.lines;
            } finally {
                if (large) this.largeBusy = false;
            }
        }
        if (entry.stage === 'transcribed' || entry.stage === 'generated') {
            if (!lines) {
                const read = await this.p.readTranscript(entry);
                if (!read.ok) { await this.fail(entry, 'transcribed', read.error); return; }
                lines = read.value;
            }
        }
        if (!lines) return;

        // ---- guard (right after transcription, before any other provider call) ----
        if (entry.stage === 'transcribed') {
            if (!this.p.transcriptAllowed(entry, lines.map((l) => l.text).join('\n'))) { await this.fail(entry, 'transcribed', 'plaud-process-kept-out'); return; }

            // kind check, deterministic, guessed kinds only
            const duration = lines.length > 0 ? lines[lines.length - 1].at : null;
            const kind = refineRecordingKind(entry.kind, entry.kindSource, distinctSpeakers(lines).length, duration);
            if (kind !== entry.kind) { entry = { ...entry, kind }; await this.commit(entry); }

            const named = await this.p.nameSpeakers(lines, signal);
            if (this.halted(signal)) return;

            const allowed = await this.p.egressAllowed('llm');
            if (!allowed.ok) { await this.fail(entry, 'generating', allowed.error); return; }
            entry = advance(entry, 'generating', this.p.now());
            await this.commit(entry);
            const made = await this.p.generate(entry, named, signal);
            if (this.halted(signal)) return;
            if (!made.ok) { await this.fail(entry, 'generating', made.error); return; }
            const stored = await this.p.saveContent(entry, made.value);
            if (!stored.ok) { await this.fail(entry, 'generating', stored.error); return; }
            entry = advance(entry, 'generated', this.p.now(), { contentSha256: stored.value });
            await this.commit(entry);
            content = made.value;
        }

        // ---- write ----
        if (entry.stage === 'generated') {
            if (!content) {
                const loaded = await this.p.loadContent(entry);
                if (!loaded.ok || loaded.value === null) {
                    // The sidecar is gone: generate again.
                    await this.commit(advance(entry, 'transcribed', this.p.now(), { contentSha256: undefined }));
                    return;
                }
                content = loaded.value;
            }
            if (this.halted(signal)) return;
            const written = await this.p.write(entry, content);
            if (!written.ok) { await this.fail(entry, 'writing', written.error); return; }
            await this.commit(written.value);
        }
    }
}
