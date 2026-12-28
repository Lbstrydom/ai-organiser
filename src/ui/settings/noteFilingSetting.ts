import { Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { applyNoteFilingSetting } from '../../services/filing/filingLive';
import { filingFeedActive } from '../../services/filing/filingGate';

/**
 * "Help me file notes": one control, drawn by each feature that fills an inbox (capture inbox, inbox sweep, Plaud import), so the person finds it
 * wherever they are. It is the same setting everywhere; with none of those features on, filing does not exist and the control is not drawn.
 */
export function renderNoteFilingSetting(el: HTMLElement, plugin: AIOrganiserPlugin, onChange?: () => void): void {
    if (!filingFeedActive(plugin.settings)) return;
    const t = plugin.t.filing;
    new Setting(el)
        .setName(t.settingName)
        .setDesc(t.settingDesc)
        .addToggle((tg) => tg.setValue(plugin.settings.noteFiling).onChange(async (value) => {
            plugin.settings.noteFiling = value;
            await plugin.saveSettings();
            applyNoteFilingSetting(plugin);
            onChange?.();
        }));
    // Only while filing is on: the suggestion is part of the filing window.
    if (!plugin.settings.noteFiling) return;
    new Setting(el)
        .setName(t.aiSettingName)
        .setDesc(t.aiSettingDesc)
        .addToggle((tg) => tg.setValue(plugin.settings.filingAiSuggest).onChange(async (value) => {
            plugin.settings.filingAiSuggest = value;
            await plugin.saveSettings();
        }));
    const more = el.createEl('details', { cls: 'ai-organiser-more-options' });
    more.createEl('summary', { text: plugin.t.settingsPages.more.replace('{n}', '1') });
    new Setting(more)
        .setName(t.leftOutName)
        .setDesc(t.leftOutDesc)
        .addTextArea((area) => area.setValue(plugin.settings.filingLeftOutFolders.join('\n')).onChange(async (value) => {
            plugin.settings.filingLeftOutFolders = value.split('\n').map((f) => f.trim()).filter(Boolean);
            await plugin.saveSettings();
        }));
}
