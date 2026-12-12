/**
 * Stage 2 of the pipeline: turn a recording's audio into the transcript file. Pure of Obsidian and of providers: every effect is a
 * port, so the whole transaction (guard, hash check, admission, intent, provider call, publish, commit) is testable end to end.
 *
 * Transcript publication is a recoverable transaction: the journal records the intent (path and operation id) BEFORE the provider call,
 * the file is created at that path after it, and only then does the journal commit `transcribed`. A crash between the last two is
 * adopted on restart by `adoptPublishedTranscript`: zero new provider requests.
 */
import { Result, err, ok } from '../../core/result';
import { parseTranscriptFile, renderTranscriptFile, type TranscriptLine } from './transcriptFile';
import { advance, type JournalEntry } from './processingJournal';

/** The providers' caps and the pipeline's own. */
export const DIARIZED_MAX_BYTES = 200 * 1024 * 1024;
export const PLAIN_DIRECT_MAX_BYTES = 25 * 1024 * 1024;
/** More than one job above this size is never in transcription at once. */
export const LARGE_AUDIO_BYTES = 50 * 1024 * 1024;

export type Route = 'diarized' | 'plain' | 'plain-chunked';

/** Which lane the audio takes, or null when no lane can take it (it is then `plaud-process-audio-too-large`, never a partial transcript). */
export function admitAudio(bytes: number, hasDiarizer: boolean, canChunk: boolean): Route | null {
    if (hasDiarizer) return bytes <= DIARIZED_MAX_BYTES ? 'diarized' : null;
    if (bytes <= PLAIN_DIRECT_MAX_BYTES) return 'plain';
    return canChunk ? 'plain-chunked' : null;
}

export interface TranscribePorts {
    /** The sweep guard on the note path: false = kept out, nothing is sent */
    notePathAllowed(path: string): boolean;
    readAudio(path: string): Promise<Result<Uint8Array>>;
    sha256(bytes: Uint8Array): Promise<string>;
    /** Whether a diarization provider is selected and allowed right now */
    hasDiarizer(): Promise<boolean>;
    canChunk(): boolean;
    /** Provider calls. `plain-chunked` is the plain call over the vault file with FFmpeg chunking. */
    transcribe(route: Route, bytes: Uint8Array, entry: JournalEntry, signal: AbortSignal): Promise<Result<TranscriptLine[]>>;
    /** The consent check immediately before the dispatch: `plaud-process-consent-stale` when the recipient changed */
    egressAllowed(route: Route): Promise<Result<void>>;
    uuid(): string;
    /** Choose a free path for the transcript of this meeting */
    transcriptPath(entry: JournalEntry): Promise<Result<string>>;
    /** Create the file (sanctioned create, protected folders honoured). `exists` = the path already holds a file. */
    createTranscript(path: string, text: string): Promise<Result<void>>;
    readTranscript(path: string): Promise<Result<string | null>>;
    saveEntry(entry: JournalEntry): Promise<Result<void>>;
    now(): Date;
}

export interface Transcribed {
    entry: JournalEntry;
    lines: TranscriptLine[];
}

/** A transcript file on record that still hashes to the record is reused: a retry never re-transcribes it. */
async function reuseRecorded(entry: JournalEntry, p: TranscribePorts): Promise<Result<Transcribed | null>> {
    if (!entry.transcriptPath || !entry.transcriptSha256) return ok(null);
    const read = await p.readTranscript(entry.transcriptPath);
    // A read that failed is not "no transcript": paying for a second transcription over a transient fault would be wrong.
    if (!read.ok) return err(read.error);
    if (read.value === null) return ok(null);
    const bytes = new TextEncoder().encode(read.value);
    if ((await p.sha256(bytes)) !== entry.transcriptSha256) return ok(null);
    const parsed = parseTranscriptFile(read.value);
    return ok(parsed && parsed.meetingId === entry.meetingId ? { entry, lines: parsed.lines } : null);
}

/**
 * A crash after the file was created but before the journal committed: the intent path holds a file with this entry's operation id that
 * parses cleanly. Adopt it. A file with another op or that does not parse is the person's, and is left alone (`plaud-process-note-changed`).
 */
export async function adoptPublishedTranscript(entry: JournalEntry, p: TranscribePorts): Promise<Result<Transcribed | null>> {
    const intent = entry.transcriptIntent;
    if (!intent) return ok(null);
    const read = await p.readTranscript(intent.path);
    if (!read.ok) return err(read.error);
    if (read.value === null) return ok(null);
    const parsed = parseTranscriptFile(read.value);
    if (!parsed || parsed.opId !== intent.opId || parsed.meetingId !== entry.meetingId) return err('plaud-process-note-changed');
    const hash = await p.sha256(new TextEncoder().encode(read.value));
    const next = advance(entry, 'transcribed', p.now(), { transcriptPath: intent.path, transcriptSha256: hash });
    delete next.transcriptIntent;
    const saved = await p.saveEntry(next);
    if (!saved.ok) return err(saved.error);
    return ok({ entry: next, lines: parsed.lines });
}

export async function transcribeRecording(entry: JournalEntry, p: TranscribePorts, signal: AbortSignal): Promise<Result<Transcribed>> {
    const reused = await reuseRecorded(entry, p);
    if (!reused.ok) return err(reused.error);
    if (reused.value) return ok(reused.value);
    const adopted = await adoptPublishedTranscript(entry, p);
    if (!adopted.ok) return err(adopted.error);
    if (adopted.value) return ok(adopted.value);

    // The guard on the note path comes first: a kept-out note is never sent.
    if (!p.notePathAllowed(entry.notePath)) return err('plaud-process-kept-out');
    const audio = await p.readAudio(entry.audioPath);
    if (!audio.ok) return err(audio.error);
    if ((await p.sha256(audio.value)) !== entry.audioSha256) return err('plaud-process-audio-changed');
    const route = admitAudio(audio.value.byteLength, await p.hasDiarizer(), p.canChunk());
    if (route === null) return err('plaud-process-audio-too-large');
    const allowed = await p.egressAllowed(route);
    if (!allowed.ok) return err(allowed.error);

    const path = await p.transcriptPath(entry);
    if (!path.ok) return err(path.error);
    const opId = p.uuid();
    // (a) the intent, persisted before the provider call
    const intentEntry = advance(entry, 'transcribing', p.now(), { transcriptIntent: { path: path.value, opId } });
    const marked = await p.saveEntry(intentEntry);
    if (!marked.ok) return err(marked.error);

    const heard = await p.transcribe(route, audio.value, intentEntry, signal);
    if (!heard.ok) return err(heard.error);
    if (signal.aborted) return err('plaud-cancelled');
    if (heard.value.length === 0) return err('plaud-process-transcribe-failed');

    // (b) publish the file, (c) commit
    const text = renderTranscriptFile(entry.meetingId, opId, heard.value);
    const created = await p.createTranscript(path.value, text);
    if (!created.ok) return err(created.error);
    const hash = await p.sha256(new TextEncoder().encode(text));
    const done = advance(intentEntry, 'transcribed', p.now(), { transcriptPath: path.value, transcriptSha256: hash });
    delete done.transcriptIntent;
    const saved = await p.saveEntry(done);
    if (!saved.ok) return err(saved.error);
    return ok({ entry: done, lines: heard.value });
}
