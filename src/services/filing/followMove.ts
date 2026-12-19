/**
 * A note the person filed: the records that name its path follow it. Called after every filing and undo, and for any rename of a
 * note while the import is on, so they hold with the inbox sweep off too.
 *   - the processing journal and the importer's record (`PlaudRuntime.followNoteMove`);
 *   - the tasks of the inbox sweep's approvals (`renameApprovals`, idempotent: the sweep's own rename tracking does the same).
 * The actions ledger is keyed by meeting id and block id, so it needs nothing. A task already sent to Google is never changed.
 */
import type AIOrganiserPlugin from '../../main';
import { renameApprovals } from '../inboxSweep/sweepLedger';
import { logger } from '../../utils/logger';

export async function followNoteMove(plugin: AIOrganiserPlugin, from: string, to: string): Promise<void> {
    try {
        await plugin.plaudImport?.followNoteMove(from, to);
    } catch (e) {
        logger.warn('Filing', `The meeting records could not follow ${from}`, e);
    }
    const remapped = renameApprovals(plugin.settings.sweepApprovals ?? [], from, to);
    if (remapped.changed) {
        plugin.settings.sweepApprovals = remapped.records;
        await plugin.saveSettings();
    }
}
