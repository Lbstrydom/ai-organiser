import { Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { BaseSettingSection } from './BaseSettingSection';
import { isAzureMode } from '../../services/azure/endpointResolver';
import { addFolderPicker } from './components/FolderSuggest';
import type { MinutesStyle } from '../../core/constants';
import { isFeatureEnabled } from '../../services/featureService';
import { drawQuestion, switchRow, type SwitchKey } from './combinedQuestion';
import { renderMeetingNoteLayout } from './meetingNoteLayoutSetting';
import { meetingPeopleRows } from './meetingRows';

export class MinutesSettingsSection extends BaseSettingSection {
    constructor(plugin: AIOrganiserPlugin, containerEl: HTMLElement, settingTab: AIOrganiserSettingTab) {
        super(plugin, containerEl, settingTab);
    }

    display(): void {
        const t = this.plugin.t;
        this.createSectionHeader(this.plugin.t.features.minutes.label, 'clipboard-check');

        if (t.settings.minutes?.description) {
            this.containerEl.createEl('p', {
                text: t.settings.minutes.description,
                cls: 'setting-item-description'
            });
        }

        const el = this.containerEl;
        const mp = t.meetingPipeline;
        // Notes made from imported recordings: only where that is on
        const recordings = isFeatureEnabled(this.plugin.settings, 'plaud-import');
        const row = (box: HTMLElement, key: SwitchKey, name: string, desc: string): void => switchRow(box, this.plugin, this.settingTab, key, name, desc);
        drawQuestion(el, this.plugin, this.settingTab, 'speaking', (box) => {
            if (recordings) {
                row(box, 'meetingNameSpeakers', mp.nameSpeakersName, mp.nameSpeakersDesc);
                row(box, 'meetingNamesFirst', t.meetingNames.settingName, t.meetingNames.settingDesc);
            }
            row(box, 'enableSpeakerLabelling', t.settings.minutes.speakerLabelling, t.settings.minutes.speakerLabellingDesc);
            row(box, 'suggestSpeakerNamesFromConversation', t.settings.audioTranscription.suggestNames, t.settings.audioTranscription.suggestNamesDesc);
        });
        if (recordings) meetingPeopleRows(el, this.plugin);
        // Diarisation — provider dropdown + (conditional) key input.
        // 'assemblyai' stays in the settings type for stored values but is not offered.
        const diarisationContainer = this.containerEl.createDiv();
        this.renderDiarisationSection(diarisationContainer);

        drawQuestion(el, this.plugin, this.settingTab, 'look', (box) => {
            new Setting(box).setName(t.settings.minutes.style).setDesc(t.settings.minutes.styleDesc).addDropdown((dropdown) => dropdown
                .addOption('smart-brevity', t.settings.minutes.styleSmartBrevity)
                .addOption('standard', t.settings.minutes.styleStandard)
                .addOption('detailed', t.settings.minutes.styleDetailed)
                .setValue(this.plugin.settings.minutesStyle)
                .onChange((value) => {
                    this.plugin.settings.minutesStyle = value as MinutesStyle;
                    void this.plugin.saveSettings();
                    this.settingTab.changed();
                }));
            if (!recordings) return;
            row(box, 'meetingNoteFunctions', mp.functionsName, mp.functionsDesc);
            renderMeetingNoteLayout(box, this.plugin, this.settingTab);
        });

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
