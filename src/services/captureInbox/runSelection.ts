/**
 * Which captures a manual run would really send, so the confirmation can state it truthfully. Pure.
 *
 * A run handles only captures that are settled (state `ready`), oldest first, at most `cap` of them. A capture
 * that has no journal entry yet is one the "Also process existing notes" box would add: it is old by definition
 * and needs no settling, so it counts as ready. Captures that are still settling are not sent by this run.
 */
import type { ScanOutcome, ScannedCapture } from './captureScanner';
import { getEntry } from './captureJournal';
import type { CaptureConfig, CaptureJournal, CaptureState } from './captureTypes';
import { planSources } from './textFirst';

export interface RunSelection {
    /** The captures this run sends, in the order it handles them */
    sent: ScannedCapture[];
    /** Ready captures that do not fit in this run and wait for the next one */
    later: number;
}

export function selectForRun(captures: readonly ScannedCapture[], stateOf: (id: string) => CaptureState | undefined, cap: number): RunSelection {
    const sendable = captures
        .filter((c) => {
            const state = stateOf(c.id);
            return state === undefined || state === 'ready';
        })
        .sort((a, b) => a.ctime - b.ctime);
    // A limit that is not a finite number sends nothing: fail closed rather than send everything.
    const limit = Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : 0;
    return { sent: sendable.slice(0, limit), later: Math.max(0, sendable.length - limit) };
}

export interface OutlayParams {
    minWords: number;
    digitiseImagesWithText: boolean;
    digitisationEnabled: boolean;
    maxImages: number;
}

export interface Outlay {
    /** Anything at all goes to the provider (text for tagging, audio, images) */
    sends: boolean;
    /** Audio bytes that will be transcribed (a note with enough text of its own is not) */
    audioBytes: number;
    /** Images that will be read (none while image reading is off) */
    images: number;
}

/**
 * What one capture will really send, by the same rules the run uses (text first, image reading on or off): an image that
 * will be skipped, or audio that a note's own text makes unnecessary, is not counted as sent. Pure.
 */
export function outlayOf(capture: ScannedCapture, params: OutlayParams): Outlay {
    const name = capture.id.slice(capture.id.lastIndexOf('/') + 1);
    const audio = capture.attachments.filter((a) => a.kind === 'audio');
    const images = capture.attachments.filter((a) => a.kind === 'image');
    const transcripts = capture.attachments.filter((a) => a.kind === 'transcript').length;
    const plan = planSources({
        body: capture.text,
        fileName: name,
        audioCount: audio.length,
        imageCount: images.length,
        unsupportedCount: capture.attachments.filter((a) => a.kind === null).length,
        minWords: params.minWords,
        digitiseImagesWithText: params.digitiseImagesWithText,
        digitisationEnabled: params.digitisationEnabled,
        maxImages: params.maxImages,
        ...(transcripts > 0 ? { transcriptCount: transcripts } : {}),
    });
    if (plan.skip || !plan.source) return { sends: false, audioBytes: 0, images: 0 };
    return {
        sends: true,
        audioBytes: plan.transcribeAudio ? audio.reduce((n, a) => n + a.size, 0) : 0,
        images: plan.digitiseImages,
    };
}

/** What the next run does with one look at the inbox. */
export interface CaptureRunCounts {
    /** The captures this run sends: the run is limited to exactly these */
    ids: string[];
    /** How many of them send anything */
    captures: number;
    /** Ready captures left for a later run */
    later: number;
    audioBytes: number;
    images: number;
    /** Older notes and media ignored unless the person includes them */
    older: number;
}

/**
 * The one count of the capture inbox: the setup preview and the run confirmation both come from it, so they cannot
 * disagree. Counted by the run's own selection and text-first rules.
 */
export function countCaptureRun(scan: ScanOutcome, journal: CaptureJournal, config: CaptureConfig, digitisationEnabled: boolean): CaptureRunCounts {
    const { sent, later } = selectForRun(scan.captures, (id) => getEntry(journal, id)?.state, config.maxPerRun);
    const params: OutlayParams = { minWords: config.minWords, digitiseImagesWithText: config.digitiseImages, digitisationEnabled, maxImages: config.maxImagesPerCapture };
    const outlays = sent.map((c) => outlayOf(c, params));
    return {
        ids: sent.map((c) => c.id),
        captures: outlays.filter((o) => o.sends).length,
        later,
        audioBytes: outlays.reduce((n, o) => n + o.audioBytes, 0),
        images: outlays.reduce((n, o) => n + o.images, 0),
        older: scan.olderIgnored,
    };
}
