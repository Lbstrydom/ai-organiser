import { Setting } from 'obsidian';
import { BaseSettingSection } from './BaseSettingSection';
import { addFolderPicker } from './components/FolderSuggest';

export class SketchSettingsSection extends BaseSettingSection {
    display(): void {
        const t = this.plugin.t.settings.sketch;
        this.createSectionHeader(this.plugin.t.features.sketch.label, 'pencil', 2);

        addFolderPicker(
            new Setting(this.containerEl)
                .setName(t?.outputFolder || 'Sketch output folder')
                .setDesc(t?.outputFolderDesc || 'Where sketch PNG files are saved'),
            this.plugin.app,
            () => this.plugin.settings.sketchOutputFolder,
            (value) => {
                this.plugin.settings.sketchOutputFolder = value.trim() || 'Sketches';
                void this.plugin.saveSettings();
            },
            'Sketches',
        );

        new Setting(this.containerEl)
            .setName(t?.autoDigitise || 'Auto digitise')
            .setDesc(t?.autoDigitiseDesc || 'Automatically run Digitise after saving a sketch')
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.sketchAutoDigitise)
                    .onChange((value) => {
                        this.plugin.settings.sketchAutoDigitise = value;
                        void this.plugin.saveSettings();
                    })
            );
    }
}
