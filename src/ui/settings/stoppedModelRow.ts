import { Notice, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { companyName } from '../../services/aiJobs';
import { presentModelFor } from '../../services/embeddings/embeddingRegistry';
import { logger } from '../../utils/logger';
import { plural } from '../../utils/plural';

/**
 * "This search model has been stopped": its company no longer answers for it, so search finds nothing. The present model needs a new index, which
 * sends every note again, so it waits for this button. `done` draws the place again: it shows the model elsewhere too.
 */
export function renderStoppedModelRow(el: HTMLElement, plugin: AIOrganiserPlugin, done: () => void | Promise<void>): void {
    const { embeddingProvider: provider, embeddingModel: old } = plugin.settings;
    const present = presentModelFor(provider, old);
    if (!present) return;
    const t = plugin.t.modals.manageIndex;
    const place = el.createDiv({ cls: 'ai-organiser-stopped-model' });
    const row = new Setting(place).setName(t.stoppedName);
    const said = t.stoppedDesc.replaceAll('{company}', companyName(provider)).replace('{old}', old).replace('{new}', present);
    if (!plugin.vectorStoreService?.canIndexHere) {
        row.setDesc(`${said} ${t.stoppedElsewhere}`);
        return;
    }
    row.setDesc(`${said} ${plural(t.stoppedCount, plugin.vectorStoreService.notesToIndex().length)}`).addButton((button) => button.setButtonText(t.stoppedButton).onClick(async () => {
        button.setDisabled(true).setButtonText(plugin.t.messages.buildingIndex);
        try {
            plugin.settings.embeddingModel = present;
            await plugin.saveSettings();
        } catch (error) {
            logger.error('Search', 'The present search model could not be stored', error);
            if (plugin.settings.embeddingModel === present) plugin.settings.embeddingModel = old;
            row.setDesc(formatGuidance(describeError(plugin.t, 'settings-unsaved')));
            button.setDisabled(false).setButtonText(t.stoppedButton);
            return;
        }
        try {
            // With automatic indexing the save has started this build already; this call joins it, so nothing is sent twice.
            const run = await plugin.vectorStoreService?.rebuildVault();
            const { indexed, failed, stopped } = run ?? { indexed: 0, failed: 0, stopped: true };
            new Notice(stopped ? plugin.t.messages.indexBuildStopped : failed ? plural(t.wholeNotesFailed, failed)
                : plugin.t.messages.indexBuildComplete.replace('{indexed}', String(indexed)).replace('{failed}', '0'), 10_000);
        } catch (error) {
            logger.error('Search', 'The index for the present search model could not be built', error);
            new Notice(formatGuidance(describeError(plugin.t, 'index-rebuild-failed')), 12_000);
        }
        await done();
    }));
}
