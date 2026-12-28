/**
 * The pipeline's worker: runs each journal entry through transcribe, guard, kind check, speaker names, generate and write, each stage
 * durable. Two jobs at most; at most one large-audio job in transcription. One failure marks only that entry. Pure of Obsidian: every
 * effect is a port, so the whole flow (including crash and pause behaviour) is tested with fakes.
 */
import { Result, err, ok } from '../../core/result';
import { refineRecordingKind } from '../plaudImport/plaudTypes';
import { MAX_AUTO_ATTEMPTS, NAMES_WAITING, advance, hasAutoAttempts, isWaitingForNames, resumeStage, type JournalEntry, type ProcessingJournal, type Stage } from './processingJournal';
import type { NamedLines } from './people/namesForMeeting';
import { distinctSpeakers, type TranscriptLine } from './transcriptFile';
import type { NoteContent } from './meetingNoteFormat';
import type { Transcribed } from './transcribeRecording';

export const PROCESSING_CONCURRENCY = 2;
/** Codes that pause the whole queue instead of failing one entry (the person must act first). */
export const PAUSING_CODES: readonly string[] = ['plaud-process-consent-stale', 'plaud-process-consent-needed'];

/** What to do about names before a summary: the automatic path, wait for the person, or go with their answer. */
export type NamesDecision = { do: 'auto' } | { do: 'wait' } | { do: 'go'; named: NamedLines };
/** The write found that the answer it was made with is no longer the one that counts. */
export const ANSWER_CHANGED = 'meeting-names-answer-changed';
/** The content was made for settings that changed before it was written (an agenda made for the Agenda check with the documents now off): made again */
export const MADE_FOR_OTHER_SETTINGS = 'meeting-made-for-other-settings';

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
    /** Asked before `nameSpeakers`, makes no provider call. Absent: always the automatic path. */
    names?(entry: JournalEntry, lines: TranscriptLine[], signal: AbortSignal): Promise<NamesDecision>;
    /** A meeting is now held (already saved) */
    held?(entry: JournalEntry, lines: TranscriptLine[]): void;
    /** The consent check immediately before a generation call */
    egressAllowed(kind: 'llm'): Promise<Result<void>>;
    /** `present`: people who were there, for the participants */
    generate(entry: JournalEntry, lines: TranscriptLine[], signal: AbortSignal, present?: readonly string[]): Promise<Result<NoteContent>>;
    /** The generated content, kept outside the vault so a failed note write does not repeat the paid call */
    saveContent(entry: JournalEntry, content: NoteContent): Promise<Result<string>>;
    loadContent(entry: JournalEntry): Promise<Result<NoteContent | null>>;
    readTranscript(entry: JournalEntry): Promise<Result<TranscriptLine[]>>;
    /** `signal`: the run's own, for any step after the note is written (the Agenda check of an agenda named with the meeting) */
    write(entry: JournalEntry, content: NoteContent, signal: AbortSignal): Promise<Result<JournalEntry>>;
    now(): Date;
    /** Remove the kept long-recording parts of an entry (best effort). */
    discardParts?(entry: JournalEntry): Promise<void>;
    onChange(): void;
    log(message: string): void;
}

export class MeetingProcessingQueue {
    private running = new Map<string, AbortController>();
    private largeBusy = false;
    /** Large recordings denied the single large slot: not relaunched until the holder releases it */
    private waitingLarge = new Set<string>();
    private paused: string | null = null;
    private stopped = false;
    private saving: Promise<unknown> = Promise.resolve();
    private idle: Array<() => void> = [];

    constructor(private readonly p: QueuePorts) {}

    get pausedCode(): string | null { return this.paused; }
    get active(): number { return this.running.size; }
    isRunning(plaudId: string): boolean { return this.running.has(plaudId); }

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
        // A kept-out recording may be tried again too: the person may have changed the keep-out rules since.
        // A meeting that waits for names goes on only with an answer (`release`).
        if (!e || (e.stage !== 'failed' && e.stage !== 'kept-out') || isWaitingForNames(e)) return err('plaud-process-note-changed');
        const r = await this.commit(advance(e, resumeStage(e), this.p.now(), { attempts: 0 }));
        if (!r.ok) return err(r.error);
        this.pump();
        return ok(undefined);
    }

    /** A meeting that waited for names goes on: back to its transcript, where `names` decides again. Nothing else about it changes. */
    async release(plaudId: string): Promise<Result<void>> {
        const e = this.p.journal.get().entries[plaudId];
        if (!e || !isWaitingForNames(e)) return err('plaud-process-note-changed');
        const r = await this.commit(advance(e, 'transcribed', this.p.now()));
        if (!r.ok) return err(r.error);
        this.pump();
        return ok(undefined);
    }

    /**
     * Start the transcription of a failed entry over: the long-recording plan, the parts already kept and the unfinished intent are
     * dropped, so the next run plans afresh under today's settings and consent. The way out of a split that can no longer be resumed
     * (the speech model or the endpoint changed since it was planned). It pays for every part again, so it is a deliberate action.
     */
    async restartTranscription(plaudId: string): Promise<Result<void>> {
        const e = this.p.journal.get().entries[plaudId];
        if (!e || e.stage !== 'failed' || e.contentSha256 || (e.transcriptPath && e.transcriptSha256)) return err('plaud-process-note-changed');
        // The kept parts hold transcript text: they go with the plan.
        await this.p.discardParts?.(e);
        const next = advance(e, 'queued', this.p.now(), { attempts: 0 });
        delete next.split;
        delete next.transcriptIntent;
        const r = await this.commit(next);
        if (!r.ok) return err(r.error);
        this.pump();
        return ok(undefined);
    }

    private runnable(): JournalEntry[] {
        return Object.values(this.p.journal.get().entries)
            .filter((e) => e.stage === 'queued' || e.stage === 'transcribed' || e.stage === 'generated' || hasAutoAttempts(e))
            // A note being made again is not worked on before there is a note to write into
            .filter((e) => !this.waitingLarge.has(e.plaudId) && e.again !== 'stub')
            .sort((a, b) => a.at.localeCompare(b.at));
    }

    /** Journal writes are serialised: two workers share one record. */
    private commit(entry: JournalEntry): Promise<Result<void>> {
        const run = async (): Promise<Result<void>> => {
            const j = this.p.journal.get();
            // A release is final: a late save from work that was in flight must not undo it.
            if (j.entries[entry.plaudId]?.stage === 'released' && entry.stage !== 'released') return err('plaud-process-note-changed');
            j.entries[entry.plaudId] = entry;
            const saved = await this.p.journal.save(j);
            this.p.onChange();
            return saved;
        };
        const next = this.saving.then(run, run);
        this.saving = next;
        return next;
    }

    /** Persist a stage change; on failure nothing that depends on it may run. A store fault holds the whole queue, a sync conflict just re-reads. */
    private async step(entry: JournalEntry): Promise<boolean> {
        const r = await this.commit(entry);
        if (r.ok) return true;
        this.p.log(`the processing record could not be saved (${r.error})`);
        // Only a fault of the record itself holds the queue; a superseded (released) entry is just this worker's to drop.
        if (r.error.startsWith('plaud-process-journal') && r.error !== 'plaud-process-journal-conflict') this.paused = r.error;
        return false;
    }

    private async launch(start: JournalEntry): Promise<void> {
        const ctl = new AbortController();
        this.running.set(start.plaudId, ctl);
        try {
            await this.process(start, ctl.signal);
        } catch (e) {
            this.p.log(`unexpected failure: ${e instanceof Error ? e.message : 'unknown'}`);
            const at = this.p.journal.get().entries[start.plaudId] ?? start;
            await this.fail(at, at.stage === 'failed' ? (at.failedStage ?? 'queued') : at.stage, 'plaud-process-generate-failed');
        } finally {
            this.running.delete(start.plaudId);
            if (this.running.size === 0) { const waiting = this.idle.splice(0); for (const r of waiting) r(); }
            this.pump();
            // The last record was saved while this worker still ran: whoever waits for its end (the "Note ready" message) hears it now.
            this.p.onChange();
        }
    }

    private async fail(was: JournalEntry, stage: Stage, code: string): Promise<void> {
        // Against the newest DURABLE entry: transcription and the note write save checkpoints of their own (an intent, a write id) that a
        // failure record built from the entry this worker started with would erase.
        const entry = this.p.journal.get().entries[was.plaudId] ?? was;
        if (PAUSING_CODES.includes(code)) {
            // Not this entry's fault: put it back where it can resume, and hold the queue until the person acts.
            this.paused = code;
            await this.step(advance(entry, resumeStage(entry), this.p.now()));
            return;
        }
        if (code === 'plaud-process-kept-out') { await this.step(advance(entry, 'kept-out', this.p.now(), { code })); return; }
        await this.step(advance(entry, 'failed', this.p.now(), { failedStage: stage, code, attempts: code === 'ai-declined' ? Math.max(MAX_AUTO_ATTEMPTS, entry.attempts + 1) : entry.attempts + 1 }));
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
            if (large) { if (this.largeBusy) { this.waitingLarge.add(entry.plaudId); return; } this.largeBusy = true; }
            try {
                const done = await this.p.transcribe(entry, signal);
                if (this.halted(signal)) return;
                if (!done.ok) { await this.fail(entry, 'transcribing', done.error); return; }
                entry = done.value.entry;
                lines = done.value.lines;
            } finally {
                if (large) { this.largeBusy = false; this.waitingLarge.clear(); }
            }
        }
        if (entry.stage === 'transcribed') {
            if (!lines) {
                const read = await this.p.readTranscript(entry);
                if (!read.ok) { await this.fail(entry, 'transcribed', read.error); return; }
                lines = read.value;
            }
        }
        if (entry.stage === 'transcribed' && !lines) return;

        // ---- guard (right after transcription, before any other provider call) ----
        if (entry.stage === 'transcribed' && lines) {
            if (!this.p.transcriptAllowed(entry, lines.map((l) => l.text).join('\n'))) { await this.fail(entry, 'transcribed', 'plaud-process-kept-out'); return; }

            // kind check, deterministic, guessed kinds only
            const duration = lines.length > 0 ? lines[lines.length - 1].at : null;
            const kind = refineRecordingKind(entry.kind, entry.kindSource, distinctSpeakers(lines).length, duration);
            if (kind !== entry.kind) { entry = { ...entry, kind }; if (!(await this.step(entry))) return; }

            const decided: NamesDecision = this.p.names ? await this.p.names(entry, lines, signal) : { do: 'auto' };
            if (this.halted(signal)) return;
            if (decided.do === 'wait') {
                // Held before anything else happens, and without using up an attempt.
                const held: JournalEntry = { ...advance(entry, 'kept-out', this.p.now()), code: NAMES_WAITING };
                if (await this.step(held)) this.p.held?.(held, lines);
                return;
            }
            const answer = decided.do === 'go' ? decided.named : null;
            const named = answer ? answer.lines : await this.p.nameSpeakers(lines, signal);
            if (this.halted(signal)) return;

            const allowed = await this.p.egressAllowed('llm');
            if (!allowed.ok) { await this.fail(entry, 'generating', allowed.error); return; }
            entry = advance(entry, 'generating', this.p.now());
            if (!(await this.step(entry))) return;
            const made = await (answer ? this.p.generate(entry, named, signal, answer.present) : this.p.generate(entry, named, signal));
            if (this.halted(signal)) return;
            if (!made.ok) { await this.fail(entry, 'generating', made.error); return; }
            // Which answer it was made with goes along, so the write can see that the answer still counts.
            const result: NoteContent = answer && made.value.kind === 'meeting' ? { ...made.value, names: { answers: answer.answers, labels: answer.labels, speakersSha256: answer.speakersSha256 } } : made.value;
            const stored = await this.p.saveContent(entry, result);
            if (!stored.ok) { await this.fail(entry, 'generating', stored.error); return; }
            entry = advance(entry, 'generated', this.p.now(), { contentSha256: stored.value });
            if (!(await this.step(entry))) return;
            content = result;
        }

        // ---- write ----
        if (entry.stage === 'generated') {
            if (!content) {
                const loaded = await this.p.loadContent(entry);
                // A read that failed keeps the checkpoint (the content may well be there); only a confirmed absence regenerates.
                if (!loaded.ok) { await this.fail(entry, 'generated', loaded.error); return; }
                if (loaded.value === null) {
                    // The sidecar is gone: generate again.
                    await this.step(advance(entry, 'transcribed', this.p.now(), { contentSha256: undefined }));
                    return;
                }
                content = loaded.value;
            }
            if (this.halted(signal)) return;
            const written = await this.p.write(entry, content, signal);
            if (!written.ok && (written.error === ANSWER_CHANGED || written.error === MADE_FOR_OTHER_SETTINGS)) {
                // Nothing was written. Back to the transcript: `names` goes on with the new answer, or holds the meeting again; content made
                // for other settings is made again under today's.
                const at = this.p.journal.get().entries[entry.plaudId] ?? entry;
                await this.step(advance(at, 'transcribed', this.p.now(), { contentSha256: undefined, writeId: undefined }));
                return;
            }
            if (!written.ok) { await this.fail(entry, 'writing', written.error); return; }
            await this.step(written.value);
        }
    }
}
