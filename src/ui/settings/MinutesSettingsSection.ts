import { Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { BaseSettingSection } from './BaseSettingSection';
import { isAzureMode } from '../../services/azure/endpointResolver';
import { addFolderPicker } from './components/FolderSuggest';
import type { MinutesStyle } from '../../core/constants';
import { isFeatureEnabled } from '../../services/featureService';
import { renderMeetingNoteLayout } from './meetingNoteLayoutSetting';

export class MinutesSettingsSection extends BaseSettingSection {
    constructor(plugin: AIOrganiserPlugin, containerEl: HTMLElement, settingTab: AIOrganiserSettingTab) {
        super(plugin, containerEl, settingTab);
    }

    display(): void {
        const t = this.plugin.t;
        this.createSectionHeader(t.settings.minutes?.title || 'Meeting minutes', 'clipboard-check');

        if (t.settings.minutes?.description) {
            this.containerEl.createEl('p', {
                text: t.settings.minutes.description,
                cls: 'setting-item-description'
            });
        }

        addFolderPicker(
            new Setting(this.containerEl)
                .setName(t.settings.minutes?.outputFolder || 'Output folder')
                .setDesc(t.settings.minutes?.outputFolderDesc || 'Where to save generated meeting minutes'),
            this.plugin.app,
            () => this.plugin.settings.minutesOutputFolder,
            (value) => {
                this.plugin.settings.minutesOutputFolder = value.trim() || 'Meetings';
                void this.plugin.saveSettings();
            },
            'Meetings',
        );

        new Setting(this.containerEl)
            .setName(t.settings.minutes?.defaultTimezone || 'Default timezone')
            .setDesc(t.settings.minutes?.defaultTimezoneDesc || 'IANA timezone (e.g., America/New_York)')
            .addText(text => {
                const tzPlaceholder = 'America/New_York';
                return text
                    .setPlaceholder(tzPlaceholder)
                    .setValue(this.plugin.settings.minutesDefaultTimezone)
                    .onChange((value) => {
                        this.plugin.settings.minutesDefaultTimezone = value.trim() || this.plugin.settings.minutesDefaultTimezone;
                        void this.plugin.saveSettings();
                    });
            });

        let layoutNeeds: (() => void) | null = null;
        new Setting(this.containerEl)
            .setName(t.settings.minutes?.style || 'Minutes style')
            .setDesc(t.settings.minutes?.styleDesc || 'Default output format for meeting minutes')
            .addDropdown(dropdown => dropdown
                .addOption('smart-brevity', t.settings.minutes?.styleSmartBrevity || 'Smart brevity \u2014 fast executive scan')
                .addOption('standard', t.settings.minutes?.styleStandard || 'Standard \u2014 key points, decisions, actions')
                .addOption('detailed', t.settings.minutes?.styleDetailed || 'Detailed \u2014 formal governance minutes')
                .setValue(this.plugin.settings.minutesStyle)
                .onChange((value) => {
                    this.plugin.settings.minutesStyle = value as MinutesStyle;
                    layoutNeeds?.();
                    void this.plugin.saveSettings();
                }));

        // Notes made from imported recordings: only where that is on
        if (isFeatureEnabled(this.plugin.settings, 'plaud-import')) layoutNeeds = renderMeetingNoteLayout(this.containerEl, this.plugin);

        new Setting(this.containerEl)
            .setName(t.settings.minutes?.obsidianTasks || 'Obsidian tasks format')
            .setDesc(t.settings.minutes?.obsidianTasksDesc || 'Add actions as - [ ] tasks below the minutes')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.minutesObsidianTasksFormat)
                .onChange((value) => {
                    this.plugin.settings.minutesObsidianTasksFormat = value;
                    void this.plugin.saveSettings();
                }));

        new Setting(this.containerEl)
            .setName(t.settings.minutes?.gtdOverlay || 'GTD action classification')
            .setDesc(t.settings.minutes?.gtdOverlayDesc || 'Classify actions by GTD context (@office, @home, @call, etc.)')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.minutesGTDOverlay)
                .onChange(async (value) => {
                    this.plugin.settings.minutesGTDOverlay = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(this.containerEl)
            .setName(t.settings.minutes?.maxDocumentChars || 'Maximum document size')
            .setDesc(t.settings.minutes?.maxDocumentCharsDesc || 'Documents larger than this will trigger truncation options (default: 50000)')
            .addText(text => text
                .setPlaceholder('50000')
                .setValue(String(this.plugin.settings.maxDocumentChars))
                .onChange((value) => {
                    const num = parseInt(value, 10);
                    if (!isNaN(num) && num >= 1000) {
                        this.plugin.settings.maxDocumentChars = num;
                        void this.plugin.saveSettings();
                    }
                }));

        new Setting(this.containerEl)
            .setName(t.settings.minutes?.oversizedBehavior || 'Oversized document handling')
            .setDesc(t.settings.minutes?.oversizedBehaviorDesc || 'What to do when a document exceeds the size limit')
            .addDropdown(dropdown => dropdown
                .addOption('ask', t.settings.minutes?.oversizedAsk || 'Ask for each document')
                .addOption('truncate', t.settings.minutes?.oversizedTruncate || 'Always truncate')
                .addOption('full', t.settings.minutes?.oversizedFull || 'Always use full content')
                .setValue(this.plugin.settings.oversizedDocumentBehavior)
                .onChange((value) => {
                    this.plugin.settings.oversizedDocumentBehavior = value as 'truncate' | 'full' | 'ask';
                    void this.plugin.saveSettings();
                }));

        // Phase 4 TRA: Speaker labelling
        new Setting(this.containerEl)
            .setName(t.settings.minutes?.speakerLabelling || 'Speaker labelling')
            .setDesc(t.settings.minutes?.speakerLabellingDesc || 'Use an LLM pre-pass to label unlabelled transcripts with speaker names')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.enableSpeakerLabelling)
                .onChange(async (value) => {
                    this.plugin.settings.enableSpeakerLabelling = value;
                    await this.plugin.saveSettings();
                }));

        // Diarisation — provider dropdown + (conditional) key input.
        // 'assemblyai' stays in the settings type for stored values but is not offered.
        const diarisationContainer = this.containerEl.createDiv();
        this.renderDiarisationSection(diarisationContainer);
    }

    private renderDiarisationSection(container: HTMLElement): void {
        container.empty();
        const t = this.plugin.t;
        const tDia = t.diarization;

        // In Azure mode the choice lives with the other speech settings; only the key is asked here.
        if (!isAzureMode(this.plugin.settings)) {
            new Setting(container)
                .setName(t.settings.minutes?.diarisationProvider || 'Diarisation provider')
                .setDesc(t.settings.minutes?.diarisationProviderDesc || 'Off by default. Add Deepgram to identify who is speaking.')
                .addDropdown(dropdown => dropdown
                    .addOption('none', t.settings.minutes?.diarisationNone || 'Off')
                    .addOption('deepgram', t.settings.minutes?.diarisationDeepgram || 'Deepgram')
                    .setValue(this.plugin.settings.audioDiarisationProvider === 'deepgram' ? 'deepgram' : 'none')
                    .onChange(async (value) => {
                        this.plugin.settings.audioDiarisationProvider = value as 'none' | 'deepgram';
                        await this.plugin.saveSettings();
                        // Re-render so the key input slot appears/hides for Deepgram.
                        this.renderDiarisationSection(container);
                    }));
        }

        // Conditional Deepgram key input — only when provider === 'deepgram'.
        if (this.plugin.settings.audioDiarisationProvider === 'deepgram') {
            new Setting(container)
                .setName(tDia.apiKeyLabel)
                .setDesc(tDia.apiKeyDescription)
                .addText(text => {
                    text.inputEl.type = 'password';
                    text.setPlaceholder('Token …');
                    text.setValue(this.plugin.settings.deepgramApiKey ?? '');
                    text.onChange(async (value) => {
                        this.plugin.settings.deepgramApiKey = value;
                        await this.plugin.saveSettings();
                    });
                });
        }
    }
}
