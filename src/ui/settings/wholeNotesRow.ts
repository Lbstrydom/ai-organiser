import { Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { isAzureMode } from '../../services/azure/endpointResolver';
import { providerLabel } from '../../services/providerProfile';
import { plural } from '../../utils/plural';

/** Where the text of the notes goes when they are indexed. */
function destination(plugin: AIOrganiserPlugin): string {
    const t = plugin.t.modals.manageIndex;
    // The service in use, not the setting: without a key the local one can stand in for the chosen company.
    const provider = plugin.embeddingService?.getModelInfo().provider ?? plugin.settings.embeddingProvider;
    if (provider === 'local-onnx') return t.wholeNotesLocal;
    if (provider === 'ollama') return t.wholeNotesOllama;
    if (provider === 'openai' && isAzureMode(plugin.settings)) return t.wholeNotesAzure;
    return t.wholeNotesCloud.replace('{company}', providerLabel(provider));
}

/**
 * "Whole long notes": an index of an older version holds only the beginning of long notes. Taking in the rest sends more text, so it waits for
 * this button. There is no row when the index takes in whole notes, when search has no service, or when another model made the index.
 */
export function renderWholeNotesRow(el: HTMLElement, plugin: AIOrganiserPlugin): void {
    const service = plugin.vectorStoreService;
    if (!service || !plugin.embeddingService || service.madeByOtherModel || !service.canIndexHere) return;
    const t = plugin.t.modals.manageIndex;
    const place = el.createDiv({ cls: 'ai-organiser-whole-notes' });
    void service.longNotesCutOff().then((found) => {
        if (found.ok && !found.value) return;
        const row = new Setting(place).setName(t.wholeNotesName);
        if (!found.ok) {
            row.setDesc(formatGuidance(describeError(plugin.t, found.error)));
            return;
        }
        const count = found.value?.length ?? 0;
        row.setDesc(plural(count ? t.wholeNotesDesc : t.wholeNotesNone, count).replace('{where}', destination(plugin)));
        row.addButton((button) => button.setButtonText(t.wholeNotesButton).onClick(async () => {
            button.setDisabled(true).setButtonText(t.wholeNotesBusy);
            const run = await service.includeWholeNotes(async () => {
                if (!plugin.settings.askBeforeWholeNotes) return;
                plugin.settings.askBeforeWholeNotes = false;
                await plugin.saveSettings();
            });
            if (!run.ok) {
                row.setDesc(formatGuidance(describeError(plugin.t, run.error)));
                button.setDisabled(false).setButtonText(t.wholeNotesButton);
                return;
            }
            place.empty();
            const { indexed, failed, stopped } = run.value;
            const messages = plugin.t.messages;
            place.createEl('p', {
                cls: 'setting-item-description',
                attr: { role: 'status' },
                text: stopped ? messages.indexBuildStopped : failed ? plural(t.wholeNotesFailed, failed)
                    : messages.indexBuildComplete.replace('{indexed}', String(indexed)).replace('{failed}', '0'),
            });
        }));
    });
}
