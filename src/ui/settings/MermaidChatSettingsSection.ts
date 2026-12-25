import { Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { BaseSettingSection } from './BaseSettingSection';
import { drawQuestion, switchRow } from './combinedQuestion';

export class MermaidChatSettingsSection extends BaseSettingSection {
    constructor(
        plugin: AIOrganiserPlugin,
        containerEl: HTMLElement,
        settingTab: AIOrganiserSettingTab,
    ) {
        super(plugin, containerEl, settingTab);
    }

    display(): void {
        const t = this.plugin.t.modals.mermaidChat;

        this.createSectionHeader(this.plugin.t.features['mermaid-chat'].label, 'share-2', 2);
        this.containerEl.createEl('p', {
            text: t.settingsDescription,
            cls: 'setting-item-description',
        });

        const { plugin, settingTab: tab } = this;
        drawQuestion(this.containerEl, plugin, tab, 'diagram', (box) => {
            switchRow(box, plugin, tab, 'mermaidChatIncludeNoteContext', t.includeNoteContext, t.includeNoteContextDesc);
            switchRow(box, plugin, tab, 'mermaidChatIncludeBacklinks', t.includeBacklinks, t.includeBacklinksDesc);
            switchRow(box, plugin, tab, 'mermaidChatIncludeRAG', t.includeRAG, t.includeRAGDesc);
        });
        // The number of pieces counts only while the search is used
        const pieces = this.containerEl.createDiv();
        const showPieces = (): void => {
            if (!this.plugin.settings.mermaidChatIncludeRAG) pieces.empty();
            else if (!pieces.hasChildNodes()) this.drawPieces(pieces);
        };
        this.settingTab.watch(pieces, showPieces);
        showPieces();

        new Setting(this.containerEl)
            .setName(t.exportTheme)
            .setDesc(t.exportThemeDesc)
            .addDropdown(drop =>
                drop
                    .addOption('default', t.exportThemeDefault)
                    .addOption('dark', t.exportThemeDark)
                    .addOption('forest', t.exportThemeForest)
                    .addOption('neutral', t.exportThemeNeutral)
                    .setValue(this.plugin.settings.mermaidChatExportTheme)
                    .onChange(value => {
                        this.plugin.settings.mermaidChatExportTheme = value as 'default' | 'dark' | 'forest' | 'neutral';
                        void this.plugin.saveSettings();
                    }),
            );

        drawQuestion(this.containerEl, plugin, tab, 'outdated', (box) => {
            switchRow(box, plugin, tab, 'mermaidChatStalenessNotice', t.stalenessNoticeSetting, t.stalenessNoticeDesc);
            switchRow(box, plugin, tab, 'mermaidChatStalenessGutter', t.stalenessGutter, t.stalenessGutterDesc);
        });
        switchRow(this.containerEl, plugin, tab, 'mermaidChatGenerateAltText', t.generateAltText, t.generateAltTextDesc);
    }

    private drawPieces(el: HTMLElement): void {
        const t = this.plugin.t.modals.mermaidChat;
        new Setting(el)
            .setName(t.ragChunks)
            .setDesc(t.ragChunksDesc)
            .addSlider(slider =>
                slider
                    .setLimits(1, 10, 1)
                    .setValue(this.plugin.settings.mermaidChatRAGChunks)
                    .setDynamicTooltip()
                    .onChange(value => {
                        this.plugin.settings.mermaidChatRAGChunks = value;
                        void this.plugin.saveSettings();
                    }),
            );
    }
}
