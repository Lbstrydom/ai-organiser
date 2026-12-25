/**
 * Review Edits Helper
 * One-liner helper to conditionally show the ReviewEditsModal before applying changes.
 */

import { Notice } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { computeLineDiff, getDiffStats, hasMeaningfulChanges } from './mermaidDiff';
import { ReviewEditsModal, type ReviewAction } from '../ui/modals/ReviewEditsModal';
import type { ResultOptions } from '../ui/components/ChangeResultView';
import { logger } from './logger';
export type { ReviewAction } from '../ui/modals/ReviewEditsModal';

/**
 * Show a diff review modal if enabled and changes are meaningful,
 * otherwise apply directly. Returns a Promise that resolves with the action taken.
 *
 * Diff computation is deferred until after the setting check to avoid
 * O(m*n) LCS cost when the feature is disabled.
 */
export async function showReviewOrApply(
    plugin: AIOrganiserPlugin,
    oldContent: string,
    newContent: string,
    applyFn: () => void | Promise<void>,
    note?: string,
    result?: ResultOptions
): Promise<ReviewAction> {
    // Fast exit — skip O(m*n) diff when feature is off
    if (!plugin.settings.enableReviewedEdits) {
        // Awaited: the caller reads the outcome of the write next
        await applyFn();
        return 'accept';
    }

    const diff = computeLineDiff(oldContent, newContent);

    if (!hasMeaningfulChanges(diff)) {
        // Awaited: the caller reads the outcome of the write next
        await applyFn();
        return 'accept';
    }

    const stats = getDiffStats(diff);

    return new Promise<ReviewAction>((resolve, reject) => {
        const show = (): void => {
            const modal = new ReviewEditsModal(
                plugin.app,
                plugin,
                diff,
                stats,
                newContent,
                (action: ReviewAction) => { void (async () => {
                    if (action === 'accept') {
                        await applyFn();
                    } else if (action === 'copy') {
                        try {
                            await navigator.clipboard.writeText(newContent);
                        } catch (e) {
                            // The text is nowhere else yet: the window comes back with it
                            logger.warn('NoteEdit', 'Could not copy the text', e);
                            new Notice(plugin.t.digitisation.copyFailed);
                            show();
                            return;
                        }
                        new Notice(plugin.t.messages.copiedToClipboard || 'Copied to clipboard', 3000);
                    }
                    // 'reject' — do nothing
                    resolve(action);
                })().catch(reject); },
                note,
                result
            );
            modal.open();
        };
        show();
    });
}
