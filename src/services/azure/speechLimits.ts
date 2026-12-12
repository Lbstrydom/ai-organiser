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
 * Sources:
 * - Documented (Microsoft Learn, REST reference api-version 2025-10-15): audio "shorter than 2 hours ... smaller than 250 MB"; the MAI-Transcribe
 *   page says diarization "supports shorter recordings", with no figure. The app caps uploads at 200 MB, below Azure's 250 MB.
 * - Measured 2026-12-12 on the plugin's own Speech resource, real Plaud audio, mono 16 kHz 32 kbps MP3, diarization on: 30, 60, 90, 125, 180
 *   and 240 minutes (up to 57.6 MB) were ALL accepted, full duration returned, by BOTH the default model and MAI-Transcribe-2.5. No limit was hit.
 *   The documented 2 h and the guessed 60 min for MAI are therefore not enforced at this bitrate.
 * The diarized route is set at 3 h (below the 4 h probed). The plain route was NOT probed (diarization was on for every probe), so it keeps
 * the documented 2 h. The size cap is kept. If Azure starts enforcing the documented figure, the provider's length error maps to `plaud-process-audio-too-long`.
 */
const MEASURED_SAFE_SEC = 3 * 3600;
const DOCUMENTED_SEC = 2 * 3600;
export const SPEECH_ROUTE_LIMITS: Record<SpeechModelId, { diarized: RouteLimit; plain: RouteLimit }> = {
    'default': {
        diarized: { maxSec: MEASURED_SAFE_SEC, maxBytes: 200 * 1024 * 1024 },
        plain: { maxSec: DOCUMENTED_SEC, maxBytes: 200 * 1024 * 1024 },
    },
    'mai-transcribe': {
        diarized: { maxSec: MEASURED_SAFE_SEC, maxBytes: 200 * 1024 * 1024 },
        plain: { maxSec: DOCUMENTED_SEC, maxBytes: 200 * 1024 * 1024 },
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
