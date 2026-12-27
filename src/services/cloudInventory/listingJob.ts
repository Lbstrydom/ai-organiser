/**
 * One read of a Drive folder that can be watched, stopped and handed on: the setup's preview starts it, and Finish gives the same
 * read to the first refresh instead of reading the folder again.
 */
import { logger } from '../../utils/logger';
import type { TreeListing } from './driveListClient';

export type ListingJobState = 'running' | 'done' | 'failed' | 'cancelled';

/** A finished read is reused only this long. */
export const LISTING_REUSE_MS = 10 * 60 * 1000;

export type ProgressListener = (folders: number, files: number) => void;

export interface ListingJob {
    /** What was read: the script link and the Drive folder */
    readonly key: string;
    state(): ListingJobState;
    /** Never rejects. A stopped read is `failed` with the error `cancelled`. */
    readonly result: Promise<TreeListing>;
    /** Told the latest counts at once and on every change. Returns the unsubscribe. */
    watch(listener: ProgressListener): () => void;
    cancel(): void;
    /** True while running, or done recently enough to stand for the folder as it is now */
    reusableFor(key: string, now?: number): boolean;
}

export function listingKey(scriptUrl: string, driveFolderId: string): string {
    return JSON.stringify([scriptUrl.trim(), driveFolderId]);
}

export function startListingJob(
    key: string,
    run: (signal: AbortSignal, onProgress: ProgressListener) => Promise<TreeListing>,
): ListingJob {
    const controller = new AbortController();
    const listeners = new Set<ProgressListener>();
    let counts: [number, number] = [0, 0];
    let state: ListingJobState = 'running';
    let finishedAt = 0;
    const stopped = (error: string): TreeListing => ({ status: 'failed', files: [], error, foldersVisited: counts[0] });

    const onProgress: ProgressListener = (folders, files) => {
        counts = [folders, files];
        for (const l of listeners) l(folders, files);
    };

    const result = (async (): Promise<TreeListing> => {
        let listing: TreeListing;
        try {
            listing = await run(controller.signal, onProgress);
        } catch (e) {
            logger.error('CloudInventory', 'Reading the Drive folder failed', e);
            listing = stopped('script-network');
        }
        if (controller.signal.aborted) { state = 'cancelled'; return stopped('cancelled'); }
        state = listing.status === 'failed' ? 'failed' : 'done';
        finishedAt = Date.now();
        return listing;
    })();

    return {
        key,
        result,
        state: () => state,
        watch: (listener) => {
            listeners.add(listener);
            listener(...counts);
            return () => { listeners.delete(listener); };
        },
        cancel: () => {
            if (state !== 'running') return;
            state = 'cancelled';
            controller.abort();
        },
        reusableFor: (wanted, now = Date.now()) =>
            wanted === key && (state === 'running' || (state === 'done' && now - finishedAt < LISTING_REUSE_MS)),
    };
}
