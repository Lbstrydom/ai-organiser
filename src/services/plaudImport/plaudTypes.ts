/**
 * Shared vocabulary of the Plaud meeting importer. Pure: no Obsidian runtime, no Node.
 *
 * Everything here was OBSERVED from the Plaud CLI output or from the vault; nothing the CLI prints is executed or followed.
 */

/** A recording as `plaud recent` lists it. */
export interface PlaudRecording {
    id: string;
    /** The full title exactly as Plaud prints it (for example `12-04 Work Coordination: ...`) */
    title: string;
    /** YYYY-MM-DD */
    recorded: string;
    /** As printed, for example `13m02s` */
    duration: string;
}

/** A Plaud file id. Checked before it can reach a command line. */
export const PLAUD_ID = /^[A-Za-z0-9_]{6,80}$/;
export const isPlaudId = (value: unknown): value is string => typeof value === 'string' && PLAUD_ID.test(value);

export const PLAUD_BLOCK_START = '<!-- aio:plaud -->';
export const PLAUD_BLOCK_END = '<!-- /aio:plaud -->';

/** The one folder under the transcript output folder where linked transcripts are kept. */
export const PLAUD_SIDECAR_SUBFOLDER = 'Plaud';

/** How long one CLI call may take (milliseconds). `recent` and `transcript` answered in under 5 s when checked, so this is about twelve times that. */
export const PLAUD_CLI_TIMEOUT_MS = 60_000;
export const PLAUD_STDOUT_CAP_BYTES = 4 * 1024 * 1024;
export const PLAUD_STDERR_CAP_BYTES = 64 * 1024;
/** Children that have not exited yet: more than this and no new one is started. */
export const PLAUD_MAX_UNEXITED_CHILDREN = 2;
export const PLAUD_KILL_ESCALATION_MS = 2000;

export const PLAUD_MIN_DAYS = 1;
export const PLAUD_MAX_DAYS = 365;
/** An unresolved recording anchors the discovery window for at most this long. */
export const PLAUD_SEEN_ANCHOR_DAYS = 90;
export const DAY_MS = 86_400_000;

export const PLAUD_TITLE_MAX = 100;

/** One line of a Plaud transcript as the CLI prints it: `[00:01 - 00:13] Name: text` */
export const PLAUD_SEGMENT_LINE = /^\[\d{1,2}:\d{2}(?::\d{2})? - \d{1,2}:\d{2}(?::\d{2})?\] .+$/;

/** What the importer brings in: Plaud's own transcript text (the default), or the audio for the capture inbox to transcribe. */
/** `auto` = Plaud's transcript when the recording has one, the audio (for the capture inbox) only when it has none. */
export type PlaudImportAs = 'transcript' | 'audio' | 'auto';
export const PLAUD_IMPORT_AS_DEFAULT: PlaudImportAs = 'transcript';
export const normaliseImportAs = (value: unknown): PlaudImportAs => (value === 'audio' || value === 'auto' ? value : PLAUD_IMPORT_AS_DEFAULT);

/** The audio file's subfolder under the recordings output folder. */
export const PLAUD_AUDIO_SUBFOLDER = 'Plaud';
/** The largest recording this importer will download: the most any transcription route here accepts (Azure Speech / Deepgram: 200 MB). */
export const PLAUD_AUDIO_MAX_BYTES = 200 * 1024 * 1024;
/** Extensions the capture inbox reads as audio and Plaud can plausibly serve. */
export const PLAUD_AUDIO_EXTENSIONS: readonly string[] = ['ogg', 'mp3', 'm4a', 'wav'];
/** Download timeout: a floor for the handshake plus a minimum acceptable throughput. */
export const PLAUD_AUDIO_TIMEOUT_FLOOR_MS = 60_000;
export const PLAUD_AUDIO_MIN_BYTES_PER_SECOND = 64 * 1024;
export const PLAUD_AUDIO_PREFLIGHT_BYTES = 16;
