/**
 * The processing journal: one entry per recording the pipeline owns, each stage durable (data key `plaud-processing`). Pure: the types,
 * an empty journal, a strict decoder (anything unreadable is `corrupt`, never repaired into an empty one) and the stage rules.
 *
 * Ownership of a note is the `aio-meeting-id` key IN the note; the journal only says how far the work got.
 */
import { AZURE_SPEECH_MAX_SPEAKERS_MAX, AZURE_SPEECH_MAX_SPEAKERS_MIN } from '../../core/constants';
import type { KindSource, RecordingKind } from '../plaudImport/plaudTypes';
import { isRecord } from '../../utils/typeGuards';
import type { TranscriptFormat, TranscriptPlatform } from './meetingTranscriptParse';

export const PROCESSING_DATA_KEY = 'plaud-processing';

export const STAGES = ['importing', 'queued', 'transcribing', 'transcribed', 'generating', 'generated', 'writing', 'written', 'failed', 'kept-out', 'released'] as const;
export type Stage = (typeof STAGES)[number];

/** Stages in which a worker is (or was) in the middle of a provider call or a write: a restart cannot trust them. */
export const RUNNING_STAGES: readonly Stage[] = ['transcribing', 'generating', 'writing'];
/** Stages with no further automatic work. */
export const TERMINAL_STAGES: readonly Stage[] = ['written', 'kept-out', 'released'];
/** The stage a retry resumes from, by the stage that failed. */
export const MAX_AUTO_ATTEMPTS = 3;

/** The most people whose names one transcription request carries */
export const MAX_PHRASE_PEOPLE = 250;

/** The request a split was planned with. It is the only source for the part requests: current settings never leak into a running split. */
export interface SplitSnapshot {
    /** The consent recipient the parts go to (provider, host, model pin or ''). Checked against the stored consent before every run. */
    recipient: { provider: string; host: string; deployment: string };
    model: 'default' | 'mai-transcribe';
    locale: string | null;
    maxSpeakers: number | null;
    timestamps: 'segment' | 'word';
    /** sha256 of the phrase list held in the split-artifact store, or null when there are none. */
    phrasesSha256: string | null;
    /**
     * The people whose names are sent as spelling help, when "Ask who was there" chose them: the same for every part, also after a restart.
     * Ids only: this journal is in the settings file, and names belong in the people files alone.
     */
    phrasePeople?: string[];
    /** The rules the list for the default model was cleaned with. Absent: the parts go without a list, as they did when they were planned. */
    phraseRules?: 1;
}

/** A long recording being transcribed in parts. Present only while the job runs; removed when the transcript is committed. */
export interface SplitRecord {
    v: 1;
    opId: string;
    audioSha256: string;
    durationSec: number;
    partCount: number;
    partSec: number;
    overlapSec: number;
    snapshot: SplitSnapshot;
    /** The list was refused for a part: the others go without it. What was asked stays in the snapshot. */
    hintsRefused?: true;
    /** Cut because the service took too long over the whole: its parts go one after the other, so a slow service gets less at once and a finished part is kept. */
    oneAtATime?: true;
    /** Finished parts by index: the hash of the stored result and the model that answered. */
    done: Record<string, { sha256: string; model: 'default' | 'mai-transcribe' }>;
}

/**
 * A meeting that arrived as a platform's exported transcript (Teams, Zoom, Meet) instead of a Plaud recording. Its transcript is
 * published at import, so the entry starts at `transcribed` and no speech provider is ever asked. Absent on every Plaud entry.
 */
export interface TranscriptSource {
    kind: 'transcript';
    platform: TranscriptPlatform;
    format: TranscriptFormat;
    /** The title the note was imported with (its heading and file name), so the rename can prove the name is still the importer's */
    title: string;
    /** YYYY-MM-DD */
    recorded: string;
}

const PLATFORMS: readonly unknown[] = ['teams', 'zoom', 'meet', 'transcript'];
const FORMATS: readonly unknown[] = ['vtt', 'docx', 'text'];

/**
 * Platform and format only label the note, so a value this version does not know (written by a newer one) degrades to the generic
 * `transcript`/`text` instead of making the whole record unreadable. The fields that steer work (kind, title, date) stay strict.
 */
function decodeSource(raw: unknown): TranscriptSource | null {
    if (!isRecord(raw) || raw.kind !== 'transcript' || typeof raw.platform !== 'string' || typeof raw.format !== 'string') return null;
    if (typeof raw.title !== 'string' || raw.title.trim() === '' || typeof raw.recorded !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.recorded)) return null;
    const platform = (PLATFORMS.includes(raw.platform) ? raw.platform : 'transcript') as TranscriptPlatform;
    const format = (FORMATS.includes(raw.format) ? raw.format : 'text') as TranscriptFormat;
    return { kind: 'transcript', platform, format, title: raw.title, recorded: raw.recorded };
}

/** A recording taken from the meeting inbox folder: how its note was named, and the file as it was, so an unchanged file is known without reading it. */
export interface InboxOrigin {
    title: string;
    /** YYYY-MM-DD */
    recorded: string;
    size: number;
    mtime: number;
}

/**
 * An inbox recording is recognised by its key (`ia_` and 32 hex characters of its sha256), never by `inbox`: an older version that saves
 * the synced record drops fields it does not know.
 */
export const isInboxKey = (id: string): boolean => /^ia_[0-9a-f]{32}$/.test(id);

/** A convenience record, so a malformed one is left out rather than making the whole record unreadable. */
function decodeInbox(raw: unknown): InboxOrigin | undefined {
    if (!isRecord(raw) || typeof raw.title !== 'string' || raw.title.trim() === '' || typeof raw.recorded !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.recorded)) return undefined;
    if (typeof raw.size !== 'number' || typeof raw.mtime !== 'number') return undefined;
    return { title: raw.title, recorded: raw.recorded, size: raw.size, mtime: raw.mtime };
}

export interface JournalEntry {
    /** The Plaud recording id; for a transcript import `tx_`, for an inbox recording `ia_`, and the first 32 hex characters of the file's sha256 */
    plaudId: string;
    meetingId: string;
    kind: RecordingKind;
    kindSource: KindSource;
    notePath: string;
    /** The recording; for a transcript import, the source file it was read from (kept for the record, never read again) */
    audioPath: string;
    audioSha256: string;
    stage: Stage;
    attempts: number;
    /** ISO time of the last change */
    at: string;
    failedStage?: Stage;
    /** The guidance code of the failure */
    code?: string;
    /** A transcript being published: the path and the operation id that the file will carry */
    transcriptIntent?: { path: string; opId: string };
    transcriptPath?: string;
    transcriptSha256?: string;
    /** sha256 of the generated content held in the sidecar file */
    contentSha256?: string;
    /** The write in flight; the note carries it in its marker once written */
    writeId?: string;
    /** A long recording transcribed in parts (see `SplitRecord`) */
    split?: SplitRecord;
    /** A rename of the written note to its generated title, recorded before the rename (see `meetingNoteRename.ts`) */
    renameIntent?: { from: string; to: string };
    /** Set only on a meeting imported from an exported transcript (see `TranscriptSource`) */
    source?: TranscriptSource;
    /** Set only on a recording from the meeting inbox folder (see `InboxOrigin`) */
    inbox?: InboxOrigin;
    /** The person's note was gone and is made again: `stub` until the empty note is there, `made` from then on (see `remadeNote.ts`) */
    again?: 'stub' | 'made';
    /** The note was given the "Name the speakers" line (see `namesWaitingBlock.ts`). Cleared only once the line is seen to be gone, so a failed removal is tried again at start. */
    namesLine?: true;
    /** The most speakers to look for in this recording, from its invite; absent: the setting */
    maxSpeakers?: number;
}

export interface ProcessingJournal {
    v: 1;
    entries: Record<string, JournalEntry>;
}

export const emptyJournal = (): ProcessingJournal => ({ v: 1, entries: {} });
export const cloneJournal = (j: ProcessingJournal): ProcessingJournal => JSON.parse(JSON.stringify(j)) as ProcessingJournal;

const str = (v: unknown): v is string => typeof v === 'string' && v !== '';
const optStr = (v: unknown): boolean => v === undefined || typeof v === 'string';

const MODELS: readonly unknown[] = ['default', 'mai-transcribe'];
const finiteNum = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

/** Strict: anything that is not exactly a split record is unreadable (the whole journal is then `corrupt`, never repaired). */
export function decodeSplit(raw: unknown): SplitRecord | null {
    if (!isRecord(raw) || raw.v !== 1 || !str(raw.opId) || !str(raw.audioSha256)) return null;
    if (!finiteNum(raw.durationSec, 0, 1e7) || !finiteNum(raw.partCount, 1, 1000) || !Number.isInteger(raw.partCount)) return null;
    if (!finiteNum(raw.partSec, 1, 1e7) || !finiteNum(raw.overlapSec, 0, 1e5)) return null;
    const s = raw.snapshot;
    if (!isRecord(s) || !isRecord(s.recipient) || typeof s.recipient.provider !== 'string' || typeof s.recipient.host !== 'string' || typeof s.recipient.deployment !== 'string') return null;
    if (!MODELS.includes(s.model) || (s.timestamps !== 'segment' && s.timestamps !== 'word')) return null;
    if (s.locale !== null && typeof s.locale !== 'string') return null;
    if (s.maxSpeakers !== null && !finiteNum(s.maxSpeakers, 0, 100)) return null;
    if (s.phrasesSha256 !== null && !str(s.phrasesSha256)) return null;
    const people = s.phrasePeople;
    if (people !== undefined && !(Array.isArray(people) && people.length <= MAX_PHRASE_PEOPLE && people.every((p) => typeof p === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(p)))) return null;
    if ((s.phraseRules !== undefined && s.phraseRules !== 1) || (raw.hintsRefused !== undefined && raw.hintsRefused !== true)) return null;
    if (raw.oneAtATime !== undefined && raw.oneAtATime !== true) return null;
    // The numbers must describe a plan that covers the recording, or a resume would stitch a hole.
    if (raw.partSec <= raw.overlapSec || (raw.partCount - 1) * (raw.partSec - raw.overlapSec) + raw.partSec < raw.durationSec) return null;
    if (!isRecord(raw.done)) return null;
    const done: SplitRecord['done'] = {};
    for (const [k, v] of Object.entries(raw.done)) {
        const i = Number(k);
        if (!Number.isInteger(i) || i < 0 || i >= raw.partCount || !isRecord(v) || !str(v.sha256) || !MODELS.includes(v.model)) return null;
        done[k] = { sha256: v.sha256, model: v.model as 'default' | 'mai-transcribe' };
    }
    return {
        v: 1, opId: raw.opId, audioSha256: raw.audioSha256, durationSec: raw.durationSec, partCount: raw.partCount, partSec: raw.partSec, overlapSec: raw.overlapSec,
        snapshot: {
            recipient: { provider: s.recipient.provider, host: s.recipient.host, deployment: s.recipient.deployment },
            model: s.model as 'default' | 'mai-transcribe', locale: s.locale, maxSpeakers: s.maxSpeakers,
            timestamps: s.timestamps, phrasesSha256: s.phrasesSha256,
            ...(people === undefined ? {} : { phrasePeople: [...people] as string[] }),
            ...(s.phraseRules === 1 ? { phraseRules: 1 as const } : {}),
        },
        ...(raw.hintsRefused === true ? { hintsRefused: true as const } : {}),
        ...(raw.oneAtATime === true ? { oneAtATime: true as const } : {}),
        done,
    };
}

function decodeEntry(raw: unknown): JournalEntry | null {
    if (!isRecord(raw)) return null;
    if (!str(raw.plaudId) || !str(raw.meetingId) || !str(raw.notePath) || !str(raw.audioPath) || !str(raw.audioSha256) || !str(raw.at)) return null;
    if (raw.kind !== 'meeting' && raw.kind !== 'voice') return null;
    if (raw.kindSource !== 'guessed' && raw.kindSource !== 'chosen') return null;
    if (!(STAGES as readonly unknown[]).includes(raw.stage)) return null;
    if (typeof raw.attempts !== 'number' || !Number.isInteger(raw.attempts) || raw.attempts < 0 || raw.attempts > 1000) return null;
    if (raw.failedStage !== undefined && !(STAGES as readonly unknown[]).includes(raw.failedStage)) return null;
    for (const k of ['code', 'transcriptPath', 'transcriptSha256', 'contentSha256', 'writeId']) if (!optStr(raw[k])) return null;
    let transcriptIntent: JournalEntry['transcriptIntent'];
    if (raw.transcriptIntent !== undefined) {
        const t = raw.transcriptIntent;
        if (!isRecord(t) || !str(t.path) || !str(t.opId)) return null;
        transcriptIntent = { path: t.path, opId: t.opId };
    }
    let renameIntent: JournalEntry['renameIntent'];
    if (raw.renameIntent !== undefined) {
        const r = raw.renameIntent;
        if (!isRecord(r) || !str(r.from) || !str(r.to)) return null;
        renameIntent = { from: r.from, to: r.to };
    }
    let source: TranscriptSource | undefined;
    if (raw.source !== undefined) {
        const d = decodeSource(raw.source);
        if (!d) return null;
        source = d;
    }
    const inbox = decodeInbox(raw.inbox);
    let split: SplitRecord | undefined;
    if (raw.split !== undefined) {
        const d = decodeSplit(raw.split);
        if (!d) return null;
        split = d;
    }
    return {
        plaudId: raw.plaudId, meetingId: raw.meetingId, kind: raw.kind, kindSource: raw.kindSource, notePath: raw.notePath,
        audioPath: raw.audioPath, audioSha256: raw.audioSha256, stage: raw.stage as Stage, attempts: raw.attempts, at: raw.at,
        ...(raw.failedStage !== undefined ? { failedStage: raw.failedStage as Stage } : {}),
        ...(typeof raw.code === 'string' ? { code: raw.code } : {}),
        ...(transcriptIntent ? { transcriptIntent } : {}),
        ...(typeof raw.transcriptPath === 'string' ? { transcriptPath: raw.transcriptPath } : {}),
        ...(typeof raw.transcriptSha256 === 'string' ? { transcriptSha256: raw.transcriptSha256 } : {}),
        ...(typeof raw.contentSha256 === 'string' ? { contentSha256: raw.contentSha256 } : {}),
        ...(typeof raw.writeId === 'string' ? { writeId: raw.writeId } : {}),
        ...(split ? { split } : {}),
        ...(renameIntent ? { renameIntent } : {}),
        ...(source ? { source } : {}),
        ...(inbox ? { inbox } : {}),
        ...(raw.namesLine === true ? { namesLine: true as const } : {}),
        ...(raw.again === 'stub' || raw.again === 'made' ? { again: raw.again as 'stub' | 'made' } : {}),
        ...(Number.isInteger(raw.maxSpeakers) && (raw.maxSpeakers as number) >= AZURE_SPEECH_MAX_SPEAKERS_MIN && (raw.maxSpeakers as number) <= AZURE_SPEECH_MAX_SPEAKERS_MAX ? { maxSpeakers: raw.maxSpeakers as number } : {}),
    };
}

export type DecodedJournal = { status: 'ok'; journal: ProcessingJournal } | { status: 'corrupt'; reason: string };

/** Absent is an empty journal; anything present that is not exactly the shape is corrupt. */
export function decodeJournal(raw: unknown): DecodedJournal {
    if (raw === undefined || raw === null) return { status: 'ok', journal: emptyJournal() };
    if (!isRecord(raw) || raw.v !== 1 || !isRecord(raw.entries)) return { status: 'corrupt', reason: 'the processing record has an unknown shape' };
    const entries: Record<string, JournalEntry> = {};
    for (const [id, e] of Object.entries(raw.entries)) {
        const decoded = decodeEntry(e);
        if (!decoded || decoded.plaudId !== id) return { status: 'corrupt', reason: `entry ${id.slice(0, 12)} is not readable` };
        entries[id] = decoded;
    }
    return { status: 'ok', journal: { v: 1, entries } };
}

/** The entry with one change, stamped. */
export function advance(entry: JournalEntry, stage: Stage, now: Date, patch: Partial<JournalEntry> = {}): JournalEntry {
    const next: JournalEntry = { ...entry, ...patch, stage, at: now.toISOString() };
    if (stage !== 'failed') { delete next.failedStage; delete next.code; }
    return next;
}

/** A running stage that a restart found: it becomes `failed` with one more attempt, so a crash loop is bounded. */
export function reconcileOnStart(journal: ProcessingJournal, now: Date): { journal: ProcessingJournal; changed: string[] } {
    const next = cloneJournal(journal);
    const changed: string[] = [];
    for (const [id, e] of Object.entries(next.entries)) {
        if (!RUNNING_STAGES.includes(e.stage)) continue;
        next.entries[id] = { ...e, stage: 'failed', failedStage: e.stage, code: e.code ?? 'plaud-process-interrupted', attempts: e.attempts + 1, at: now.toISOString() };
        changed.push(id);
    }
    return { journal: next, changed };
}

/**
 * Settle `importing` claims against the Plaud record: an imported recording's claim becomes `queued`; one whose write-ahead intent is
 * still pending stays (the picker settles it); one with neither is dropped (the import never happened).
 */
export function reconcileImports(journal: ProcessingJournal, plaud: { entries: Record<string, unknown>; pending: Record<string, unknown> }, now: Date): { journal: ProcessingJournal; queued: string[]; dropped: string[] } {
    const next = cloneJournal(journal);
    const queued: string[] = [];
    const dropped: string[] = [];
    for (const [id, e] of Object.entries(next.entries)) {
        // Transcript imports and inbox recordings are not in the Plaud record: their own reconcile step settles them against the vault.
        if (e.stage !== 'importing' || e.source || isInboxKey(id)) continue;
        if (plaud.entries[id]) { next.entries[id] = advance(e, 'queued', now); queued.push(id); }
        else if (plaud.pending[id]) continue;
        else { delete next.entries[id]; dropped.push(id); }
    }
    return { journal: next, queued, dropped };
}

/** A meeting held until the person says who was there. It is `kept-out` with this code, so an older version leaves it alone as well. */
export const NAMES_WAITING = 'meeting-names-waiting';
export const isWaitingForNames = (e: JournalEntry): boolean => e.stage === 'kept-out' && e.code === NAMES_WAITING;

/** A failed entry that still has automatic attempts left (the queue retries these on its own). */
export const hasAutoAttempts = (e: JournalEntry): boolean => e.stage === 'failed' && e.attempts < MAX_AUTO_ATTEMPTS;

/** Work on this recording is going on or will go on by itself: not finished, not held for the person, not given up. */
export const isUnderWay = (e: JournalEntry): boolean => !TERMINAL_STAGES.includes(e.stage) && (e.stage !== 'failed' || hasAutoAttempts(e));

/** The stage a retry resumes from: transcription is reused when its transcript file is on record, generation when its sidecar is. */
export function resumeStage(e: JournalEntry): Stage {
    if (e.contentSha256) return 'generated';
    if (e.transcriptPath && e.transcriptSha256) return 'transcribed';
    return 'queued';
}
