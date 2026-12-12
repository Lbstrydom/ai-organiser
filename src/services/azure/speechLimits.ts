/**
 * The per-request limits of Azure Speech fast transcription, and the numbers for splitting a recording that exceeds them.
 * One table, so a change from Microsoft is one edit. Every figure carries its source.
 */
export type SpeechModelId = 'default' | 'mai-transcribe';

export interface RouteLimit {
    /** Longest audio one request accepts, in seconds. */
    maxSec: number;
    /** Largest upload the plugin sends in one request, in bytes. */
    maxBytes: number;
}

/**
 * Sources (Microsoft Learn, read 2026-12-12):
 * - REST reference "Transcriptions - Transcribe", api-version 2025-10-15: audio "shorter than 2 hours ... smaller than 250 MB".
 *   The app caps uploads at 200 MB, below Azure's 250 MB.
 * - MAI-Transcribe page: diarization "supports shorter recordings than transcription without diarization", with no figure published.
 *   60 minutes is a conservative placeholder until the live measurement replaces it (see the plan, Phase 1).
 */
export const SPEECH_ROUTE_LIMITS: Record<SpeechModelId, { diarized: RouteLimit; plain: RouteLimit }> = {
    'default': {
        diarized: { maxSec: 2 * 3600, maxBytes: 200 * 1024 * 1024 },
        plain: { maxSec: 2 * 3600, maxBytes: 200 * 1024 * 1024 },
    },
    'mai-transcribe': {
        diarized: { maxSec: 60 * 60, maxBytes: 200 * 1024 * 1024 },
        plain: { maxSec: 2 * 3600, maxBytes: 200 * 1024 * 1024 },
    },
};

/** Where splitting is possible, a recording within this share of the limit is split rather than risk a rejected upload. */
export const ROUTE_LIMIT_MARGIN = 0.95;
/** Aim for parts of about 50 minutes (the brief says 45 to 60). */
export const SPLIT_TARGET_PART_SEC = 50 * 60;
/** Each part overlaps the next by this much, so speakers can be matched across the join. */
export const SPLIT_OVERLAP_SEC = 60;
/** At most this many parts are in transcription at once. */
export const SPLIT_MAX_PARALLEL = 2;
/** The plugin splits recordings up to this long. */
export const SPLIT_MAX_TOTAL_SEC = 6 * 3600;
/** Below 8 kbps no audio a person would record could be this small. A file smaller than the limit at this rate cannot be over it. */
export const MIN_PLAUSIBLE_BYTES_PER_SEC = 1000;
/** Bitrate of the re-encoded copy that is cut into parts. Diarization needs more than the 32 kbps used for plain transcription. */
export const SPLIT_BITRATE_KBPS = 64;

export function diarizedLimit(model: SpeechModelId): RouteLimit {
    return SPEECH_ROUTE_LIMITS[model].diarized;
}

/** The size below which a recording cannot exceed the duration limit, so no probe is needed. */
export function minBytesForLimit(limit: RouteLimit): number {
    return limit.maxSec * MIN_PLAUSIBLE_BYTES_PER_SEC;
}

/** True when the duration is over what one request takes: the raw limit, or the margin where splitting is available. */
export function exceedsLimit(durationSec: number, limit: RouteLimit, splitAvailable: boolean): boolean {
    // The service accepts audio SHORTER than its limit, so the limit itself is already too long.
    return splitAvailable ? durationSec > limit.maxSec * ROUTE_LIMIT_MARGIN : durationSec >= limit.maxSec;
}

export interface SplitPlan {
    partCount: number;
    /** Length of each part (the last may be shorter), in seconds. */
    partSec: number;
    overlapSec: number;
    /** Start of each part, in seconds from the start of the recording. */
    startsSec: number[];
}

/**
 * Evenly sized parts of at most `min(target, limit * margin)`, each overlapping the next by `overlapSec`, so there is never a
 * three-minute tail part. Part i covers `[start_i, start_i + partSec]` with starts `partSec - overlapSec` apart. Pure.
 */
export function planSplit(durationSec: number, limit: RouteLimit, target = SPLIT_TARGET_PART_SEC, overlapSec = SPLIT_OVERLAP_SEC): SplitPlan {
    const maxPart = Math.max(overlapSec * 2, Math.min(target, limit.maxSec * ROUTE_LIMIT_MARGIN));
    if (durationSec <= maxPart) return { partCount: 1, partSec: Math.ceil(durationSec), overlapSec, startsSec: [0] };
    const partCount = Math.ceil((durationSec - overlapSec) / (maxPart - overlapSec));
    const partSec = Math.ceil((durationSec + (partCount - 1) * overlapSec) / partCount);
    const step = partSec - overlapSec;
    return { partCount, partSec, overlapSec, startsSec: Array.from({ length: partCount }, (_, i) => i * step) };
}
