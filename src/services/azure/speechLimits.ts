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
 * - Documented (Microsoft Learn, "Quotas and limits for Azure Speech", page updated 2026-12-15): fast transcription takes "< 5 hours per file"
 *   and "< 500 MB". The table has no separate figure for diarization, so it covers both routes below. The app caps uploads at 200 MB,
 *   below Azure's 500 MB. A 5 h recording fits under it at the bitrates the pipeline sends (32 kbps recorder audio is 72 MB; the 64 kbps
 *   copy that parts are cut from is at most 142 MB for the longest part).
 * - Measured 2026-12-12 on the plugin's own Speech resource, real Plaud audio, mono 16 kHz 32 kbps MP3, diarization on: up to 240 minutes
 *   (57.6 MB) were accepted, full duration returned, by BOTH the default model and MAI-Transcribe-2.5.
 * If Azure refuses a whole recording for its length all the same, the pipeline cuts it into parts of at most `SPLIT_REFUSED_PART_SEC`.
 */
const DOCUMENTED_SEC = 5 * 3600;
const MAX_BYTES = 200 * 1024 * 1024;
export const SPEECH_ROUTE_LIMITS: Record<SpeechModelId, { diarized: RouteLimit; plain: RouteLimit }> = {
    'default': {
        diarized: { maxSec: DOCUMENTED_SEC, maxBytes: MAX_BYTES },
        plain: { maxSec: DOCUMENTED_SEC, maxBytes: MAX_BYTES },
    },
    'mai-transcribe': {
        diarized: { maxSec: DOCUMENTED_SEC, maxBytes: MAX_BYTES },
        plain: { maxSec: DOCUMENTED_SEC, maxBytes: MAX_BYTES },
    },
};

/**
 * Where splitting is possible, a recording this close to the limit is split rather than risk a rejected upload: whole up to 4 h 55 min.
 * A fixed time, not a share: the error to allow for is in measuring a duration, which does not grow with the recording.
 */
export const ROUTE_LIMIT_HEADROOM_SEC = 5 * 60;
/**
 * Each part overlaps the next by this much, so speakers can be matched across the join. Somebody who is not heard on both sides becomes
 * a new speaker in the next part. In one minute only those talking right then are heard; in ten, most of a meeting's speakers are, and
 * a recording that is split at all has few joins, so it adds about 3% of audio per join.
 */
export const SPLIT_OVERLAP_SEC = 10 * 60;
/**
 * The longest part when Azure has refused a whole recording for its length: then the documented figure does not hold, and 2 hours is the
 * lowest Azure has documented for this service.
 */
export const SPLIT_REFUSED_PART_SEC = 2 * 3600;
/**
 * A recording longer than this is cut in two when the speech service took too long over it (a 408, a 504 or our own limit). Two hours is
 * the length the plugin already trusts in one request; a shorter one gains little from a cut, which costs a speaker join.
 */
export const CUT_AFTER_TIMEOUT_SEC = SPLIT_REFUSED_PART_SEC;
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

/** True when the duration is over what one request takes: the raw limit, or less the headroom where splitting is available. */
export function exceedsLimit(durationSec: number, limit: RouteLimit, splitAvailable: boolean): boolean {
    // The service accepts audio SHORTER than its limit, so the limit itself is already too long.
    return splitAvailable ? durationSec > limit.maxSec - ROUTE_LIMIT_HEADROOM_SEC : durationSec >= limit.maxSec;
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
 * As few parts as the limit allows, evenly sized (never a three-minute tail), each overlapping the next by `overlapSec`: long parts give
 * few joins, and a speaker can only be lost at a join. Part i covers `[start_i, start_i + partSec]`, starts `partSec - overlapSec` apart.
 * `target`: a shorter longest part than the limit's. Pure.
 */
export function planSplit(durationSec: number, limit: RouteLimit, target = limit.maxSec - ROUTE_LIMIT_HEADROOM_SEC, overlapSec = SPLIT_OVERLAP_SEC): SplitPlan {
    const maxPart = Math.max(overlapSec * 2, Math.min(target, limit.maxSec - ROUTE_LIMIT_HEADROOM_SEC));
    if (durationSec <= maxPart) return { partCount: 1, partSec: Math.ceil(durationSec), overlapSec, startsSec: [0] };
    const partCount = Math.ceil((durationSec - overlapSec) / (maxPart - overlapSec));
    const partSec = Math.ceil((durationSec + (partCount - 1) * overlapSec) / partCount);
    const step = partSec - overlapSec;
    return { partCount, partSec, overlapSec, startsSec: Array.from({ length: partCount }, (_, i) => i * step) };
}
