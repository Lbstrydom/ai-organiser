/**
 * Stage 2 of the pipeline: turn a recording's audio into the transcript file. Pure of Obsidian and of providers: every effect is a
 * port, so the whole transaction (guard, hash check, admission, intent, provider call, publish, commit) is testable end to end.
 *
 * Transcript publication is a recoverable transaction: the journal records the intent (path and operation id) BEFORE the provider call,
 * the file is created at that path after it, and only then does the journal commit `transcribed`. A crash between the last two is
 * adopted on restart by `adoptPublishedTranscript`: zero new provider requests.
 */
import { Result, err, ok } from '../../core/result';
import { parseTranscriptFile, renderTranscriptFile, type TranscriptLine, type TranscriptMade, type TranscriptMeta } from './transcriptFile';
import { advance, isInboxKey, type JournalEntry, type SplitRecord } from './processingJournal';
import { isTranscriptKey } from './transcriptImport';
import { exceedsLimit, diarizedLimit, minBytesForLimit, planSplit, CUT_AFTER_TIMEOUT_SEC, MIN_PLAUSIBLE_BYTES_PER_SEC, SPLIT_MAX_TOTAL_SEC, SPLIT_OVERLAP_SEC, SPLIT_REFUSED_PART_SEC, type SpeechModelId } from '../azure/speechLimits';
import { newSplitRecord, transcribeInParts, type LongPorts } from './longRecording';

/** The providers' caps and the pipeline's own. */
export const DIARIZED_MAX_BYTES = 200 * 1024 * 1024;
export const PLAIN_DIRECT_MAX_BYTES = 25 * 1024 * 1024;
/** More than one job above this size is never in transcription at once. */
export const LARGE_AUDIO_BYTES = 50 * 1024 * 1024;

export type Route = 'diarized' | 'diarized-split' | 'plain' | 'plain-chunked';

/** Which lane the audio takes, or null when no lane can take it (it is then `plaud-process-audio-too-large`, never a partial transcript). */
export function admitAudio(bytes: number, hasDiarizer: boolean, canChunk: boolean): Route | null {
    if (hasDiarizer) return bytes <= DIARIZED_MAX_BYTES ? 'diarized' : null;
    if (bytes <= PLAIN_DIRECT_MAX_BYTES) return 'plain';
    return canChunk ? 'plain-chunked' : null;
}

/** Everything the long-recording path needs. Absent, the pipeline behaves exactly as before (bytes-only admission). */
export interface LongRecordingPorts extends LongPorts {
    /** The Azure Speech model the diarized request will use (sets the length limit). */
    model(): SpeechModelId;
    /** Duration of the audio, from FFprobe. An error is not fatal: the recording is then tried whole. */
    probeDuration(bytes: Uint8Array, ext: string): Promise<Result<number>>;
    /** Whether the recording can be cut here. Error values name why not (`split-mobile`, `split-no-ffmpeg`). */
    canSplit(): Promise<Result<void>>;
    /** The request the parts will be sent with, pinned for this recording. */
    makeSnapshot(entry: JournalEntry): Promise<SplitRecord['snapshot']>;
    /** Whether the snapshot's recipient is still the approved one. */
    snapshotAllowed(snapshot: SplitRecord['snapshot'], entry?: JournalEntry): Promise<Result<void>>;
    /** Remove the part sidecars of a committed transcript. Best effort, never throws. */
    discardParts(entry: JournalEntry): Promise<void>;
}

/** What a provider heard, and how, when that is known */
export interface Heard { lines: TranscriptLine[]; made?: TranscriptMade }

export interface TranscribePorts {
    long?: LongRecordingPorts;
    /** Plaud's own transcript of the recording; an error (with Plaud's code) when there is none to use. Absent (the setting is off), Plaud is never asked. */
    plaudTranscript?(entry: JournalEntry, signal: AbortSignal): Promise<Result<TranscriptLine[]>>;
    /** The sweep guard on the note path: false = kept out, nothing is sent */
    notePathAllowed(path: string): boolean;
    readAudio(path: string): Promise<Result<Uint8Array>>;
    sha256(bytes: Uint8Array): Promise<string>;
    /** Whether a diarization provider is selected and allowed right now */
    hasDiarizer(): Promise<boolean>;
    canChunk(): boolean;
    /** Provider calls. `plain-chunked` is the plain call over the vault file with FFmpeg chunking. */
    transcribe(route: Route, bytes: Uint8Array, entry: JournalEntry, signal: AbortSignal): Promise<Result<Heard>>;
    /** Whether the file says how it was made. Absent or false, it is as it always was. */
    sayHowMade?(): boolean;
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

/** (b) publish the file at the intent's path, (c) commit `transcribed`. */
async function publishTranscript(
    working: JournalEntry, intent: { path: string; opId: string }, lines: TranscriptLine[], p: TranscribePorts, from: { meta?: TranscriptMeta; source?: 'plaud'; made?: TranscriptMade },
): Promise<Result<Transcribed>> {
    const text = renderTranscriptFile(working.meetingId, intent.opId, lines, from.meta, from.source, p.sayHowMade?.() ? from.made : undefined);
    const created = await p.createTranscript(intent.path, text);
    if (!created.ok) return err(created.error);
    const hash = await p.sha256(new TextEncoder().encode(text));
    const done = advance(working, 'transcribed', p.now(), { transcriptPath: intent.path, transcriptSha256: hash });
    delete done.transcriptIntent;
    delete done.split;
    const saved = await p.saveEntry(done);
    return saved.ok ? ok({ entry: done, lines }) : err(saved.error);
}

/**
 * Plaud's own transcript, published the same way, or null when there is none to use. Nothing is sent to a speech provider, so there is no
 * transcription recipient to check; the queue's guard and its LLM consent check follow as for any transcript. The fetch comes before any
 * write, so a crash during it leaves the recording queued. A vault or journal fault is an error, never a reason to pay for a transcription.
 */
async function reusePlaudTranscript(entry: JournalEntry, p: TranscribePorts, signal: AbortSignal): Promise<Result<Transcribed | null>> {
    // A file from the meeting inbox or an imported transcript has no recording in Plaud: its key is ours and never leaves the plugin.
    if (isInboxKey(entry.plaudId) || isTranscriptKey(entry.plaudId)) return ok(null);
    // A recording already being transcribed in parts finishes that way: its parts are paid for.
    if (!p.plaudTranscript || entry.split) return ok(null);
    const got = await p.plaudTranscript(entry, signal);
    if (signal.aborted) return err('plaud-cancelled');
    // None to use, whatever the reason (the source logged it): the audio is transcribed, under the consent already given.
    if (!got.ok) return ok(null);
    const path = await p.transcriptPath(entry);
    if (!path.ok) return err(path.error);
    // Stopped meanwhile: no new write starts. Before the intent the recording is still queued; after it, the intent is enough to resume from.
    if (signal.aborted) return err('plaud-cancelled');
    const intent = { path: path.value, opId: p.uuid() };
    const working = advance(entry, 'transcribing', p.now(), { transcriptIntent: intent });
    const marked = await p.saveEntry(working);
    if (!marked.ok) return err(marked.error);
    if (signal.aborted) return err('plaud-cancelled');
    return publishTranscript(working, intent, got.value, p, { source: 'plaud' });
}

/** Whether the speech service's error says the recording is longer than one request takes. */
export const isAudioTooLong = (error: string): boolean => /AudioLengthLimitExceeded|http-413|http-(?:400|422):[\s\S]*audio[^"]{0,40}(?:too long|(?:length|duration)[^"]{0,30}(?:exceed|limit|too))/i.test(error);

/** Whether the speech service took too long: its own 408 or 504, or our limit. A refused key, a busy service (429) and a lost network are not that. */
export const isSpeechTimeout = (error: string): boolean => /^(?:timeout$|http-(?:408|504)\b)/.test(error);
export const TRANSCRIBE_TIMEOUT = 'plaud-process-transcribe-timeout';

/** No splitter here: say what the person can do about it, by cause. */
const cannotSplit = (why: string): string => (why === 'split-mobile' ? 'plaud-process-audio-too-long-mobile' : 'plaud-process-audio-too-long-no-ffmpeg');

/**
 * The provider refused the whole recording for its length although the plan said it fits: cut it into parts instead. The error stays when
 * there is nothing to cut with, or the parts would not be shorter than what was refused.
 */
async function splitRefused(entry: JournalEntry, audio: Uint8Array, long: LongRecordingPorts, uuid: () => string): Promise<Result<SplitRecord>> {
    const refused = 'plaud-process-audio-too-long';
    const capable = await long.canSplit();
    if (!capable.ok) return err(cannotSplit(capable.error));
    const probed = await long.probeDuration(audio, entry.audioPath.split('.').pop() ?? 'bin');
    if (!probed.ok || probed.value > SPLIT_MAX_TOTAL_SEC) return err(refused);
    const target = Math.min(SPLIT_REFUSED_PART_SEC, Math.ceil(probed.value / 2) + SPLIT_OVERLAP_SEC);
    const plan = planSplit(probed.value, diarizedLimit(long.model()), target);
    if (plan.partCount < 2) return err(refused);
    return ok(newSplitRecord(uuid(), entry.audioSha256, probed.value, plan, await long.makeSnapshot(entry)));
}

/** Too small a file cannot hold a recording that is cut after a timeout, so nothing is looked up for it. */
const canBeLong = (audio: Uint8Array): boolean => audio.byteLength >= CUT_AFTER_TIMEOUT_SEC * MIN_PLAUSIBLE_BYTES_PER_SEC;

/** The length of a recording that is cut in two after a timeout, or null: it is short, its length is unknown, or nothing here can cut it. */
export async function cutAfterTimeout(audio: Uint8Array, ext: string, long: Pick<LongRecordingPorts, 'canSplit' | 'probeDuration'>): Promise<number | null> {
    if (!canBeLong(audio) || !(await long.canSplit()).ok) return null;
    const probed = await long.probeDuration(audio, ext);
    return probed.ok && probed.value > CUT_AFTER_TIMEOUT_SEC && probed.value <= SPLIT_MAX_TOTAL_SEC ? probed.value : null;
}

/**
 * The service took too long over the whole recording: cut it in two, at once. Another whole try could take as long again (11 to 14 minutes
 * each time it was measured), while a half is half the work. The error stays for a recording that is not cut, and the queue tries it again.
 * `asked`: what the whole was sent with. The halves get the same; when the settings changed meanwhile nothing is cut, and the next try starts from them.
 */
async function splitTimedOut(entry: JournalEntry, audio: Uint8Array, long: LongRecordingPorts, uuid: () => string, asked: SplitRecord['snapshot'] | undefined): Promise<Result<SplitRecord>> {
    const sec = await cutAfterTimeout(audio, entry.audioPath.split('.').pop() ?? 'bin', long);
    if (sec === null || !asked || !(await long.snapshotAllowed(asked, entry)).ok) return err(TRANSCRIBE_TIMEOUT);
    const plan = planSplit(sec, diarizedLimit(asked.model), Math.ceil((sec + SPLIT_OVERLAP_SEC) / 2));
    return ok({ ...newSplitRecord(uuid(), entry.audioSha256, sec, plan, asked), oneAtATime: true });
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
    const plaud = await reusePlaudTranscript(entry, p, signal);
    if (!plaud.ok) return err(plaud.error);
    if (plaud.value) return ok(plaud.value);
    const audio = await p.readAudio(entry.audioPath);
    if (!audio.ok) return err(audio.error);
    if ((await p.sha256(audio.value)) !== entry.audioSha256) return err('plaud-process-audio-changed');
    let route = admitAudio(audio.value.byteLength, await p.hasDiarizer(), p.canChunk());
    if (route === null) return err('plaud-process-audio-too-large');
    // A stored split is only ever finished on the lane it was planned for: a lane change since is a change of recipient.
    if (p.long && entry.split && entry.split.audioSha256 === entry.audioSha256 && route !== 'diarized') return err('plaud-process-consent-stale');
    let split: SplitRecord | undefined = entry.split && entry.split.audioSha256 === entry.audioSha256 ? entry.split : undefined;
    if (p.long && route === 'diarized') {
        if (split) {
            // A resume honours the request the split was planned with, and its consent.
            route = 'diarized-split';
            const same = await p.long.snapshotAllowed(split.snapshot, entry);
            if (!same.ok) return err(same.error);
        } else {
            const limit = diarizedLimit(p.long.model());
            if (audio.value.byteLength >= minBytesForLimit(limit)) {
                const probed = await p.long.probeDuration(audio.value, entry.audioPath.split('.').pop() ?? 'bin');
                const capable = await p.long.canSplit();
                // A probe that failed leaves the recording to be tried whole; the provider's own length error is then reported as such.
                if (probed.ok && exceedsLimit(probed.value, limit, capable.ok)) {
                    if (!capable.ok) return err(cannotSplit(capable.error));
                    if (probed.value > SPLIT_MAX_TOTAL_SEC) return err('plaud-process-audio-too-long');
                    route = 'diarized-split';
                    split = newSplitRecord(p.uuid(), entry.audioSha256, probed.value, planSplit(probed.value, limit), await p.long.makeSnapshot(entry));
                }
            }
        }
    }
    const allowed = await p.egressAllowed(route);
    if (!allowed.ok) return err(allowed.error);

    const path = await p.transcriptPath(entry);
    if (!path.ok) return err(path.error);
    const opId = p.uuid();
    // (a) the intent, persisted before the provider call
    const intentEntry = advance(entry, 'transcribing', p.now(), { transcriptIntent: { path: path.value, opId }, ...(route === 'diarized-split' && split ? { split } : {}) });
    const marked = await p.saveEntry(intentEntry);
    if (!marked.ok) return err(marked.error);

    let lines: TranscriptLine[] = [];
    let meta: TranscriptMeta | undefined;
    let made: TranscriptMade | undefined;
    let working = intentEntry;
    // A split is only ever planned where the parts can be made (`p.long`).
    if (route !== 'diarized-split') {
        const asked = p.long && route === 'diarized' && canBeLong(audio.value) ? await p.long.makeSnapshot(intentEntry) : undefined;
        const heard = await p.transcribe(route, audio.value, intentEntry, signal);
        if (heard.ok) ({ lines, made } = heard.value);
        else if (route !== 'diarized' || (heard.error !== 'plaud-process-audio-too-long' && heard.error !== TRANSCRIBE_TIMEOUT) || !p.long || signal.aborted) return err(heard.error);
        else {
            const cut = await (heard.error === TRANSCRIBE_TIMEOUT ? splitTimedOut(intentEntry, audio.value, p.long, () => p.uuid(), asked) : splitRefused(intentEntry, audio.value, p.long, () => p.uuid()));
            if (!cut.ok) return err(cut.error);
            if (signal.aborted) return err('plaud-cancelled');
            const again = await p.egressAllowed('diarized-split');
            if (!again.ok) return err(again.error);
            // The plan is journaled before any part is sent, like one made at the start.
            working = { ...intentEntry, split: cut.value };
            const kept = await p.saveEntry(working);
            if (!kept.ok) return err(kept.error);
            route = 'diarized-split';
        }
    }
    if (route === 'diarized-split' && p.long) {
        const parts = await transcribeInParts(working, p.long, signal);
        if (!parts.ok) return err(parts.error);
        lines = parts.value.lines;
        meta = parts.value.meta;
        made = parts.value.made;
        working = parts.value.entry;
    }
    if (signal.aborted) return err('plaud-cancelled');
    // The provider answered, but heard nothing (a silent or accidental recording): not a provider or key problem.
    if (lines.every((l) => l.text.trim() === '')) return err('plaud-process-no-speech');

    const done = await publishTranscript(working, { path: path.value, opId }, lines, p, { meta, made });
    if (!done.ok) return err(done.error);
    if (route === 'diarized-split') await p.long?.discardParts(done.value.entry);
    return done;
}
