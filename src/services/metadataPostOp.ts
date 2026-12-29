/**
 * Post-op metadata helper.
 *
 * Single seam called by every command that mutates note content (summarize,
 * translate, integrate, youtube-summarize): the AI mark and the caller's patch
 * are written together by one processFrontMatter call.
 */

import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { AIOMetadata, updateAIOMetadata } from '../utils/frontmatterUtils';
import { logger } from '../utils/logger';
import { AIO_STATUS_KEY, aiMarkOf } from '../core/aiStatus';

/**
 * Mark a note after the plugin worked on it: `aio-status: processed` over no mark or `pending` (a mark still in `status`
 * counts, so `error` stays `error`), with the caller's fields on top. `status` is never written: it is the person's.
 * The mark is read before the write, so under concurrent edits the last writer wins.
 *
 * Returns false when structured metadata is off or the write failed. Never throws.
 */
export async function markNoteProcessed(
    plugin: AIOrganiserPlugin,
    file: TFile,
    patch: Partial<AIOMetadata> = {},
): Promise<boolean> {
    if (!plugin.settings.enableStructuredMetadata) return false;

    const derived: Partial<AIOMetadata> = {};
    const mark = aiMarkOf(plugin.app.metadataCache.getFileCache(file)?.frontmatter);
    if (mark === undefined || mark === 'pending') derived[AIO_STATUS_KEY] = 'processed';

    // Caller patch layered on top — explicit fields override the derived mark.
    const fullPatch: Partial<AIOMetadata> = { ...derived, ...patch };
    // Nothing to say: the properties are not rewritten
    if (Object.keys(fullPatch).length === 0) return true;

    let ok = false;
    try {
        ok = await updateAIOMetadata(plugin.app, file, fullPatch);
    } catch (e) {
        // Defensive — updateAIOMetadata already swallows errors, but caller
        // contract says we never propagate.
        logger.warn('Metadata', `markNoteProcessed: write threw for ${file.path}`, e);
        return false;
    }
    if (!ok) {
        logger.warn('Metadata', `markNoteProcessed write failed for ${file.path}`);
    }
    return ok;
}
