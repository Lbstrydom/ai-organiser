/**
 * AI Organiser Constants
 * Centralizes constants used throughout the plugin
 */

/**
 * Frontmatter property names for AI Organiser metadata
 * Uses simple, user-friendly names for better readability in notes
 */
export const AIO_META = {
    /** 280-char summary hook for Bases preview */
    SUMMARY: 'summary',

    /** Processing status: 'processed' | 'pending' | 'error' */
    STATUS: 'status',

    /** Content type classification: 'note' | 'research' | 'meeting' | 'project' | 'reference' */
    TYPE: 'type',

    /** ISO timestamp of last AI processing */
    PROCESSED: 'processed',

    /** LLM model used (e.g., 'gpt-4o', 'claude-3-5-sonnet') */
    MODEL: 'model',

    /** Content source type: 'url' | 'pdf' | 'youtube' | 'audio' | 'note' */
    SOURCE: 'source',

    /** Original URL if web content */
    SOURCE_URL: 'source_url',

    /** Approximate word count */
    WORD_COUNT: 'word_count',

    /** Detected content language */
    LANGUAGE: 'language',

    /** Persona ID used for summarization (e.g., 'brief', 'study') */
    PERSONA: 'persona',
} as const;

/**
 * Maximum length for summary hook in frontmatter
 * Optimized for Obsidian Bases card preview
 */
export const SUMMARY_HOOK_MAX_LENGTH = 280;

/**
 * Default token limit for transcript chunking.
 * Used by minutesService and textChunker.
 *
 * Bumped from 6000 → 12000 (April 2026) after user report that a 2-hour
 * meeting (~90K chars = 15 chunks at 6K) produced 3 parallel truncation
 * retry cycles because each dense chunk maxed its 4096-token output
 * budget. Doubling input chunk size halves the chunk count for long
 * meetings (5-hour → 5 chunks instead of ~10) and produces richer
 * extractions per call, at the cost of a larger extraction output budget
 * (see EXTRACTION_OPTIONS in minutesService).
 *
 * 12K tokens (~48K chars) fits comfortably in Claude Haiku's 200K context
 * window plus any system/instruction overhead.
 */
export const CHUNK_TOKEN_LIMIT = 12_000;

/**
 * Valid content type values
 */
export const CONTENT_TYPES = ['note', 'research', 'meeting', 'project', 'reference'] as const;
export type ContentType = typeof CONTENT_TYPES[number];

/**
 * Valid status values
 */
export const STATUS_VALUES = ['processed', 'pending', 'error'] as const;
export type StatusValue = typeof STATUS_VALUES[number];

/**
 * True for the plugin's own processing mark (`processed` / `pending` / `error`, exact and lowercase, trimmed). It says the
 * AI handled the note; any other `status` value (a project's `active`, a user's `draft`) is the user's, not the plugin's.
 */
export function isAiProcessingMark(value: unknown): value is StatusValue {
    return typeof value === 'string' && (STATUS_VALUES as readonly string[]).includes(value.trim());
}

/**
 * Valid source types
 */
export const SOURCE_TYPES = ['url', 'pdf', 'youtube', 'audio', 'note', 'kindle', 'email'] as const;
export type SourceType = typeof SOURCE_TYPES[number];

// Document format constants (single source of truth)
export const EXTRACTABLE_DOCUMENT_EXTENSIONS = ['docx', 'xlsx', 'pptx', 'txt', 'rtf', 'csv', 'xls'] as const;
/** Subset of extensions routed through the structured spreadsheet extractor
 *  (markdown tables) rather than the flat officeparser text dump. */
export const SPREADSHEET_EXTENSIONS = ['xlsx', 'xls', 'csv'] as const;
export const ALL_DOCUMENT_EXTENSIONS = ['pdf', ...EXTRACTABLE_DOCUMENT_EXTENSIONS] as const;
export const DOCUMENT_EXTENSIONS_WITH_DOTS = ALL_DOCUMENT_EXTENSIONS.map(ext => `.${ext}`);
export type ExtractableDocumentExtension = typeof EXTRACTABLE_DOCUMENT_EXTENSIONS[number];

// Media extension constants (single source of truth)
export const IMAGE_EXTENSIONS: ReadonlyArray<string> = [
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg',
    '.heic', '.heif', '.tiff', '.tif', '.avif'  // NEW: Additional formats requiring conversion
];
// `.mp4` is a container that can hold audio-only or audio+video. Whisper
// treats it as audio for transcription, which is the dominant use case in
// this plugin, so it lives in AUDIO_EXTENSIONS only. Callers that truly need
// to distinguish video files should use the mime type or probe the stream —
// extension alone is ambiguous. Audit R1 H6 (2026-04-21).
export const AUDIO_EXTENSIONS: ReadonlyArray<string> = ['.mp3', '.m4a', '.wav', '.webm', '.ogg', '.mp4', '.mpeg', '.mpga', '.oga'];
export const VIDEO_EXTENSIONS: ReadonlyArray<string> = ['.mov', '.avi'];

// Image format constants for VLM processing
export const IMAGE_CONVERSION_REQUIRED: ReadonlyArray<string> = [
    '.heic', '.heif', '.bmp', '.tiff', '.tif', '.avif', '.svg'
];
export const VLM_NATIVE_IMAGE_FORMATS: ReadonlyArray<string> = [
    'image/jpeg', 'image/png', 'image/webp', 'image/gif'
];

// Image processing defaults
export const DEFAULT_IMAGE_MAX_DIMENSION = 1536;  // Optimal for all VLM providers
export const DEFAULT_IMAGE_QUALITY = 0.85;         // JPEG quality
export const MEDIA_SIZE_WARN_BYTES = 5 * 1024 * 1024;  // 5MB threshold for compression UI

// Document extraction defaults
export const DEFAULT_MAX_DOCUMENT_CHARS = 50000;
export const DEFAULT_MULTI_SOURCE_MAX_DOCUMENT_CHARS = 100000;

// Content detection thresholds
export const MIN_TEXT_CONTENT_CHARS = 50;
export const SEARCH_TERM_SNIPPET_CHARS = 2000;

// Truncation choice types
export type TruncationChoice = 'truncate' | 'full' | 'skip';
export type OversizedBehavior = 'ask' | 'truncate' | 'full';

// Minutes style — replaces persona + detail level (Phase 2, TRA plan)
export type MinutesStyle = 'smart-brevity' | 'standard' | 'detailed' | 'guided';
export const DEFAULT_MINUTES_STYLE: MinutesStyle = 'standard';

// Integration strategy types
export type PlacementStrategy = 'cursor' | 'append' | 'callout' | 'merge';
export type FormatStrategy = 'prose' | 'bullets' | 'tasks' | 'table';
export type DetailStrategy = 'full' | 'concise' | 'summary';
export const DEFAULT_PLACEMENT_STRATEGY: PlacementStrategy = 'cursor';
export const DEFAULT_FORMAT_STRATEGY: FormatStrategy = 'prose';
export const DEFAULT_DETAIL_STRATEGY: DetailStrategy = 'full';

// Recording defaults
export const DEFAULT_RECORDING_FOLDER = 'Recordings';

// === KINDLE PHASE 3: AMAZON CLOUD SYNC ===

/** Amazon region configurations for Kindle sync */
export const AMAZON_REGIONS: Record<string, { label: string; domain: string }> = {
    'com':     { label: 'United States', domain: 'com' },
    'co.uk':   { label: 'United Kingdom', domain: 'co.uk' },
    'ca':      { label: 'Canada', domain: 'ca' },
    'com.au':  { label: 'Australia', domain: 'com.au' },
    'de':      { label: 'Germany', domain: 'de' },
    'fr':      { label: 'France', domain: 'fr' },
    'es':      { label: 'Spain', domain: 'es' },
    'it':      { label: 'Italy', domain: 'it' },
    'co.jp':   { label: 'Japan', domain: 'co.jp' },
    'com.br':  { label: 'Brazil', domain: 'com.br' },
    'com.mx':  { label: 'Mexico', domain: 'com.mx' },
    'nl':      { label: 'Netherlands', domain: 'nl' },
    'in':      { label: 'India', domain: 'in' },
};



/**
 * Azure Speech Fast Transcription diarization `maxSpeakers` hint bounds.
 * The service accepts values greater than 1 and less than 36 (2–35); 1 is
 * rejected. Single source for the settings migration, the settings slider
 * and the diarization adapter.
 */
export const AZURE_SPEECH_MAX_SPEAKERS_MIN = 2;
export const AZURE_SPEECH_MAX_SPEAKERS_MAX = 35;
