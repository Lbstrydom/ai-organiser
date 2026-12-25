import { Setting } from 'obsidian';
import { BaseSettingSection } from './BaseSettingSection';
import { LanguageUtils } from '../../utils/languageUtils';
import { COMMON_LANGUAGES, getLanguageDisplayName } from '../../services/languages';

export class InterfaceSettingsSection extends BaseSettingSection {
    display(): void {
        this.createSectionHeader(this.plugin.t.settings.interface.title, 'languages', 2);

        // === Output Language Settings ===
        this.containerEl.createEl('h2', { text: this.plugin.t.settings.interface.outputLanguage || 'Output language' });

        this.containerEl.createEl('p', {
            cls: 'setting-item-description',
            text: this.plugin.t.settings.interface.outputLanguageDesc || 'Language for AI-generated content. Each feature can use this or have its own override.'
        });

        // Tag output language
        new Setting(this.containerEl)
            .setName(this.plugin.t.settings.tagging.outputLanguage || 'Tag generation language')
            .setDesc(this.plugin.t.settings.tagging.outputLanguageDesc || 'Language for generated tags')
            .addDropdown(dropdown => {
                const options: Record<string, string> = LanguageUtils.getLanguageOptions();

                return dropdown
                    .addOptions(options)
                    .setValue(this.plugin.settings.language)
                    .onChange((value) => {
                        this.plugin.settings.language = value as typeof this.plugin.settings.language;
                        void this.plugin.saveSettings();
                    });
            });

        // Summary output language
        new Setting(this.containerEl)
            .setName(this.plugin.t.settings.summarization?.language || 'Summary language')
            .setDesc(this.plugin.t.settings.summarization?.languageDesc || 'Language for generated summaries')
            .addDropdown(dropdown => {
                for (const lang of COMMON_LANGUAGES) {
                    dropdown.addOption(lang.code, getLanguageDisplayName(lang));
                }
                dropdown.setValue(this.plugin.settings.summaryLanguage || 'auto');
                dropdown.onChange(value => {
                    this.plugin.settings.summaryLanguage = value === 'auto' ? '' : value;
                    void this.plugin.saveSettings();
                });
            });

        // === Review Edits ===
        const re = this.plugin.t.modals.reviewEdits;
        new Setting(this.containerEl)
            .setName(re.settingName)
            .setDesc(re.settingDesc)
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.enableReviewedEdits)
                .onChange(value => {
                    this.plugin.settings.enableReviewedEdits = value;
                    void this.plugin.saveSettings();
                }));

        // Quick commands (configurable Pinned) moved to its own collapsible
        // sub-section under Preferences — see QuickCommandsSettingsSection.
    }

}
