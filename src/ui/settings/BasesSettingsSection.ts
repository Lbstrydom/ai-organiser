/**
 * Bases Settings Section
 * Settings for Obsidian Bases integration
 */

import { Setting } from 'obsidian';
import { BaseSettingSection } from './BaseSettingSection';
import { AiStatusMoveModal } from '../modals/AiStatusMoveModal';

export class BasesSettingsSection extends BaseSettingSection {
    display(): void {
        // === Obsidian Bases (subsection under Integrations) ===
        this.createSectionHeader(this.plugin.t.features.bases.label, 'database', 2);

        // Enable structured metadata
        new Setting(this.containerEl)
            .setName(this.plugin.t.settings.bases.enableStructuredMetadata)
            .setDesc(this.plugin.t.settings.bases.enableStructuredMetadataDesc)
            .addToggle(toggle => {
                toggle
                    .setValue(this.plugin.settings.enableStructuredMetadata)
                    .onChange((value) => {
                        this.plugin.settings.enableStructuredMetadata = value;
                        void this.plugin.saveSettings();
                    });
            });

        // Auto-detect content type
        new Setting(this.containerEl)
            .setName(this.plugin.t.settings.bases.autoDetectContentType)
            .setDesc(this.plugin.t.settings.bases.autoDetectContentTypeDesc)
            .addToggle(toggle => {
                toggle
                    .setValue(this.plugin.settings.autoDetectContentType)
                    .onChange((value) => {
                        this.plugin.settings.autoDetectContentType = value;
                        void this.plugin.saveSettings();
                    });
            });

        // Old AI marks still in `status`, moved after a review
        const t = this.plugin.t.settings.bases;
        new Setting(this.containerEl)
            .setName(t.moveMarksAction)
            .setDesc(t.moveMarksActionDesc)
            .addButton(button => {
                button
                    .setIcon('arrow-right-left')
                    .setButtonText(t.moveMarksButton)
                    .onClick(() => { new AiStatusMoveModal(this.plugin.app, this.plugin).open(); });
            });

        // Migration action
        new Setting(this.containerEl)
            .setName(this.plugin.t.settings.bases.migrateAction)
            .setDesc(this.plugin.t.settings.bases.migrateActionDesc)
            .addButton(button => {
                button
                    .setIcon('database')
                    .setButtonText(this.plugin.t.settings.bases.migrateButton)
                    .onClick(() => {
                        // Trigger migration command
                        (this.plugin.app as import('obsidian').App & { commands: { executeCommandById: (id: string) => void } }).commands.executeCommandById('ai-organiser:upgrade-metadata');
                    });
            });
    }
}
