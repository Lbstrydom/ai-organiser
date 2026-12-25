import { Setting } from 'obsidian';
import { BaseSettingSection } from './BaseSettingSection';
import { drawQuestion, switchRow } from './combinedQuestion';
import { ExcludedFilesModal } from '../modals/ExcludedFilesModal';

export class TaggingSettingsSection extends BaseSettingSection {

    display(): void {
        this.createSectionHeader(this.plugin.t.features.tagging.label, 'tag');

        // Max Tags Setting
        new Setting(this.containerEl)
            .setName(this.plugin.t.settings.tagging.maxTags || 'Maximum tags')
            .setDesc(this.plugin.t.settings.tagging.maxTagsDesc || 'Maximum number of tags to generate per note (1-10)')
            .addSlider(slider => {
                const container = slider.sliderEl.parentElement;
                if (container) {
                    const numberDisplay = container.createSpan({ cls: 'ai-organiser-value-display' });
                    numberDisplay.addClass('ai-organiser-ml-10');
                    numberDisplay.setText(String(this.plugin.settings.maxTags));

                    slider.setLimits(1, 10, 1)
                        .setValue(this.plugin.settings.maxTags)
                        .setDynamicTooltip()
                        .onChange((value) => {
                            numberDisplay.setText(String(value));
                            this.plugin.settings.maxTags = value;
                            void this.plugin.saveSettings();
                        });
                }
                return slider;
            });

        // Ensure note structure after commands
        new Setting(this.containerEl)
            .setName(this.plugin.t.settings.tagging.autoEnsureNoteStructure.name)
            .setDesc(this.plugin.t.settings.tagging.autoEnsureNoteStructure.description)
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.autoEnsureNoteStructure)
                .onChange((value) => {
                    this.plugin.settings.autoEnsureNoteStructure = value;
                    void this.plugin.saveSettings();
                }));

        const words = this.plugin.t.settings.tagging;
        drawQuestion(this.containerEl, this.plugin, this.settingTab, 'themes', (box) => {
            switchRow(box, this.plugin, this.settingTab, 'enableTaxonomyGuardrail', words.enableGuardrail, words.enableGuardrailDesc);
            switchRow(box, this.plugin, this.settingTab, 'autoAddNovelDisciplines', words.autoAddNovel, words.autoAddNovelDesc);
        });

        // File exclusion Setting
        this.containerEl.createEl('h3', { text: this.plugin.t.settings.tagging.fileExclusion });

        const excludedFoldersSetting = new Setting(this.containerEl)
            .setName(this.plugin.t.settings.tagging.excludedFiles)
            .setDesc(this.plugin.t.settings.tagging.excludedFilesDesc);

        const excludedInfo = excludedFoldersSetting.descEl.createDiv({
            cls: 'ai-organiser-excluded-info'
        });

        const updateExcludedInfo = () => {
            excludedInfo.empty();

            if (this.plugin.settings.excludedFolders.length === 0) {
                excludedInfo.createSpan({
                    text: this.plugin.t.settings.tagging.noExclusions,
                    cls: 'ai-organiser-excluded-info-text muted'
                });
            } else {
                excludedInfo.createSpan({
                    text: `${this.plugin.settings.excludedFolders.length} ${this.plugin.t.settings.tagging.patternsConfigured}`,
                    cls: 'ai-organiser-excluded-info-text'
                });
            }
        };

        updateExcludedInfo();

        excludedFoldersSetting.addButton(button =>
            button
                .setButtonText(this.plugin.t.settings.tagging.manage)
                .setCta()
                .onClick(() => {
                    const modal = new ExcludedFilesModal(
                        this.plugin.app,
                        this.plugin,
                        (excludedFolders: string[]) => { void (async () => {
                            this.plugin.settings.excludedFolders = excludedFolders;
                            await this.plugin.saveSettings();
                            updateExcludedInfo();
                        })(); }
                    );
                    modal.open();
                })
        );
    }
}
