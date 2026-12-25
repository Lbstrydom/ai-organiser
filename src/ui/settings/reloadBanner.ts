import { Notice } from 'obsidian';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import type AIOrganiserPlugin from '../../main';
import { reloadSelf } from '../../services/pluginLifecycle';
import { settingsPageReopener } from '../../utils/noticeUtils';

/** Commands and views register at load, so after a switch AI Organiser itself is loaded again (Obsidian stays open). One prompt for however many switches. */
export function drawReloadPrompt(el: HTMLElement, plugin: AIOrganiserPlugin): void {
    const { t } = plugin;
    el.empty();
    el.createDiv({ cls: 'setting-item-description', text: t.features.reloadPending });
    const button = el.createEl('button', { cls: 'mod-cta', text: t.features.reloadNow });
    let reloading = false;
    button.addEventListener('click', () => {
        if (reloading) return;
        reloading = true;
        const failed = formatGuidance(describeError(t, 'features-reload-failed'));
        // A reload that fails later frees the button, so it can be tried again.
        if (reloadSelf(plugin.app, plugin.manifest.id, failed, () => { reloading = false; }, settingsPageReopener(plugin)).ok) return;
        reloading = false;
        new Notice(formatGuidance(describeError(t, 'features-reload-unsupported')), 8000);
    });
}

export function drawReloadBanner(el: HTMLElement, plugin: AIOrganiserPlugin): void {
    if (plugin.featureReloadPending) drawReloadPrompt(el.createDiv({ cls: 'ai-organiser-reload-pending', attr: { role: 'status' } }), plugin);
}
