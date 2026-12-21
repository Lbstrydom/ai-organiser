import { Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { BaseSettingSection } from './BaseSettingSection';
import { GlobalMemoryService } from '../../services/chat/globalMemoryService';
import { GlobalMemoryModal } from '../modals/GlobalMemoryModal';
import { plural } from '../../utils/plural';

export class AIChatSettingsSection extends BaseSettingSection {
    constructor(plugin: AIOrganiserPlugin, containerEl: HTMLElement, settingTab: AIOrganiserSettingTab) {
        super(plugin, containerEl, settingTab);
    }

    async display(): Promise<void> {
        const { containerEl, plugin } = this;
        const t = plugin.t.settings.aichat;

        this.createSectionHeader(t.chatRootFolderTitle, 'message-square');

        // Chat root folder
        new Setting(containerEl)
            .setName(t.chatRootFolderTitle)
            .setDesc(t.chatRootFolderDesc)
            .addText(text => text
                .setPlaceholder('AI chat')
                .setValue(plugin.settings.chatRootFolder || 'AI Chat')
                .onChange(value => {
                    plugin.settings.chatRootFolder = value.trim() || 'AI Chat';
                    void plugin.saveSettings();
                }));

        // Enable persistence
        new Setting(containerEl)
            .setName(t.enablePersistenceTitle)
            .setDesc(t.enablePersistenceDesc)
            .addToggle(toggle => toggle
                .setValue(plugin.settings.enableChatPersistence)
                .onChange(value => {
                    plugin.settings.enableChatPersistence = value;
                    void plugin.saveSettings();
                }));

        // Smart compaction
        new Setting(containerEl)
            .setName(t.enableCompactionTitle)
            .setDesc(t.enableCompactionDesc)
            .addToggle(toggle => toggle
                .setValue(plugin.settings.chatAutoCompaction)
                .onChange(value => {
                    plugin.settings.chatAutoCompaction = value;
                    void plugin.saveSettings();
                }));

        // Retention days
        new Setting(containerEl)
            .setName(t.chatRetentionTitle)
            .setDesc(t.chatRetentionDesc)
            .addText(text => {
                text
                    .setPlaceholder('90')
                    .setValue(String(plugin.settings.chatRetentionDays));
                text.inputEl.type = 'number';
                text.inputEl.min = '0';
                text.onChange(value => {
                    const days = parseInt(value, 10);
                    plugin.settings.chatRetentionDays = isNaN(days) || days < 0 ? 0 : days;
                    void plugin.saveSettings();
                });
            });

        // Global memory
        const service = new GlobalMemoryService(plugin.app, plugin.settings);
        const items = await service.loadMemory();
        const countDesc = items.length > 0
            ? plural(t.globalMemoryCount, items.length)
            : t.globalMemoryCountEmpty;

        new Setting(containerEl)
            .setName(t.globalMemoryTitle)
            .setDesc(`${t.globalMemoryDesc} — ${countDesc}`)
            .addButton(btn => btn
                .setButtonText(t.globalMemoryEdit)
                .onClick(() => {
                    const memSvc = new GlobalMemoryService(plugin.app, plugin.settings);
                    new GlobalMemoryModal(
                        plugin.app,
                        memSvc,
                        plugin.t.modals.unifiedChat,
                        () => { void this.display(); },
                    ).open();
                }));
    }
}
