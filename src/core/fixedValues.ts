import { DEFAULT_IMAGE_MAX_DIMENSION, DEFAULT_IMAGE_QUALITY } from './constants';

/**
 * Values the app decides itself. Each was a setting once (see `removedSettings.ts`); where the settings had a range, a limit that only protects
 * stands at the highest value people could choose, so nobody gets less than before.
 */
export const FIXED = {
    /** The newest fast Gemini watches YouTube videos. */
    youtubeModel: 'latest-flash',
    /** Longest side and JPEG quality of a picture that is sent. */
    imageMaxDimension: DEFAULT_IMAGE_MAX_DIMENSION,
    imageQuality: DEFAULT_IMAGE_QUALITY,
    /** Requests to one company Azure at the same time; the limits per minute are separate settings. */
    azureConcurrentRequests: 4,
    /** Drive folder inventory. */
    inventoryMaxFolders: 5000,
    inventoryMaxFiles: 50_000,
    inventoryDeadlineMs: 30 * 60_000,
    /** Characters of one note that the inbox sweep reads at once, and the length from which it holds a note back. */
    sweepChars: 12_000,
    sweepHoldChars: 20_000,
    /** The longest text that "Add to a note" puts into the other note itself; a longer one stays a note and is linked. */
    shortCaptureChars: 600,
    /** A capture with fewer words is not complete yet. */
    captureWords: 3,
    /** Quiet time after a change before a live pack is written again. */
    livePackDelayMs: 5 * 60_000,
    /** Import from Claude: the largest file, and how long a file must stay the same before it counts as complete. */
    importMaxKB: 4096,
    importStabilitySeconds: 30,
    /** A safety stop only: an upkeep run ends when its tasks are done. */
    upkeepRunCapMs: 900_000,
    /** Pixels of an exported diagram picture for each pixel on screen. */
    diagramExportScale: 2,
    /** How near a note must be to a research question to be offered before the search. */
    researchNoteSimilarity: 0.65,
    /** Share of the monthly research budget at which the person is warned. */
    researchWarnPercent: 80,
} as const;

/** Characters of one document that are read before the choice about long documents comes up. Who once set a higher limit keeps it. */
export const DOCUMENT_CHARS = 100_000;
export const documentChars = (own: number | undefined): number => Math.max(DOCUMENT_CHARS, own ?? 0);
