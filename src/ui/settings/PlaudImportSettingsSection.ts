import { Notice, Platform, Setting } from 'obsidian';
import { renderNoteFilingSetting } from './noteFilingSetting';
import { renderWeeklyRhythmSetting } from './weeklyRhythmSetting';
import type AIOrganiserPlugin from '../../main';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { BaseSettingSection } from './BaseSettingSection';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { isInsideOrEqual, isProtectedPath, normalisePath } from '../../core/protectedPaths';
import { execLayoutNeeds, type ExecLayoutNeed } from '../../services/meetingPipeline/meetingFunctions';
import { checkImportFolder } from '../../services/plaudImport/plaudGate';
import { PLAUD_MAX_DAYS, PLAUD_MIN_DAYS, normaliseImportAs } from '../../services/plaudImport/plaudTypes';
import { importPlaudMeetings } from '../../commands/plaudImportCommands';
import { PlaudAutoProcessConsentModal } from '../modals/PlaudAutoProcessConsentModal';
import { PlaudSetupModal } from '../modals/PlaudSetupModal';
import { MeetingPeopleList } from './meetingPeopleList';
import { confirmWithModal } from '../modals/ConfirmationModal';
import { AUTO_FETCH_INTERVAL_MINS, normaliseAutoFetchMins } from '../../core/intervalOptions';

/** Import Plaud meetings: the vault folder, how far back to look the first time, where the command-line tool is, and a read-only check. */
export class PlaudImportSettingsSection extends BaseSettingSection {
    private unsubscribe: (() => void) | null = null;
    private unsubscribeInbox: (() => void) | null = null;
    private unsubscribeNames: (() => void) | null = null;

    constructor(plugin: AIOrganiserPlugin, containerEl: HTMLElement, settingTab: AIOrganiserSettingTab) {
        super(plugin, containerEl, settingTab);
    }

    display(): void {
        const t = this.plugin.t.plaudImport;
        const s = this.plugin.settings;
        const el = this.containerEl;
        this.createSectionHeader(t.sectionTitle, 'mic', 2);
        el.createEl('p', { cls: 'setting-item-description', text: t.settingsIntro });
        if (Platform.isMobile || !this.plugin.plaudImport) {
            el.createEl('p', { cls: 'setting-item-description', text: this.plugin.t.guidance[Platform.isMobile ? 'plaud-desktop-only' : 'plaud-needs-reload'].message });
        }

        let folderNote: HTMLElement | null = null;
        const showFolder = (): void => {
            if (!folderNote) return;
            folderNote.empty();
            const checked = checkImportFolder(s.plaudImportFolder, (p) => isProtectedPath(s, p), this.plugin.app.vault.configDir);
            if (!checked.ok) { folderNote.setText(formatGuidance(describeError(this.plugin.t, checked.error))); return; }
            const inInbox = s.sweepInboxFolders.map(normalisePath).filter(Boolean).some((f) => isInsideOrEqual(checked.value, f));
            if (!inInbox) folderNote.setText(t.folderNotInbox);
        };
        new Setting(el)
            .setName(t.folderName)
            .setDesc(t.folderDesc)
            .addText((text) => text
                .setValue(s.plaudImportFolder)
                .onChange(async (value) => {
                    s.plaudImportFolder = value.trim();
                    await this.plugin.saveSettings();
                    showFolder();
                }));
        folderNote = el.createDiv({ cls: 'setting-item-description' });
        showFolder();

        new Setting(el)
            .setName(t.importAsName)
            .setDesc(t.importAsDesc)
            .addDropdown((dd) => dd
                .addOption('transcript', t.importAsTranscript)
                .addOption('audio', t.importAsAudio)
                .addOption('auto', t.importAsAuto)
                .setValue(normaliseImportAs(s.plaudImportAs))
                .onChange(async (value) => {
                    s.plaudImportAs = normaliseImportAs(value);
                    await this.plugin.saveSettings();
                }));

        const mp = this.plugin.t.meetingPipeline;
        new Setting(el)
            .setName(mp.setupOpen)
            .setDesc(mp.setupOpenDesc)
            .addButton((btn) => btn.setIcon('wand-sparkles').setButtonText(mp.setupOpenButton).setCta().onClick(() => { new PlaudSetupModal(this.plugin.app, this.plugin).open(); }));
        new Setting(el)
            .setName(mp.autoCheckName)
            .setDesc(mp.autoCheckDesc)
            .addToggle((tg) => tg.setValue(s.plaudAutoCheck).onChange(async (value) => {
                s.plaudAutoCheck = value;
                await this.plugin.saveSettings();
            }));
        let processToggle: { setValue(v: boolean): unknown } | null = null;
        // Programmatic setValue calls must not re-enter the change handler (it would save, or open the consent window, a second time).
        let programmatic = false;
        const show = (v: boolean): void => { programmatic = true; try { processToggle?.setValue(v); } finally { programmatic = false; } };
        new Setting(el)
            .setName(mp.autoProcessName)
            .setDesc(mp.autoProcessDesc)
            .addToggle((tg) => {
                processToggle = tg;
                tg.setValue(s.plaudAutoProcess).onChange(async (value) => {
                    if (programmatic) return;
                    if (!value) {
                        // Turning it off pauses the pipeline: entries keep their stage and their notes stay owned.
                        s.plaudAutoProcess = false;
                        await this.plugin.saveSettings();
                        return;
                    }
                    // Turning it on is the consent: nothing changes until the person confirms the recipients.
                    show(false);
                    // The consent window owns the saved state; the callback only refreshes what the toggle shows.
                    new PlaudAutoProcessConsentModal(this.plugin.app, this.plugin, false, (confirmed) => { show(confirmed); }).open();
                });
            });
        const intervalLabels: Record<number, string> = { 30: mp.interval30, 60: mp.interval60, 120: mp.interval120, 360: mp.interval360, 720: mp.interval720, 1440: mp.interval1440 };
        new Setting(el)
            .setName(mp.autoCheckIntervalName)
            .addDropdown((dd) => {
                for (const mins of AUTO_FETCH_INTERVAL_MINS) dd.addOption(String(mins), intervalLabels[mins]);
                dd.setValue(String(normaliseAutoFetchMins(s.plaudAutoCheckIntervalMins))).onChange(async (value) => {
                    s.plaudAutoCheckIntervalMins = normaliseAutoFetchMins(Number(value));
                    await this.plugin.saveSettings();
                });
            });

        new Setting(el)
            .setName(mp.myNamesName)
            .setDesc(mp.myNamesDesc)
            .addText((text) => text
                .setValue(s.meetingMyNames.join(', '))
                .onChange(async (value) => {
                    s.meetingMyNames = value.split(',').map((n) => n.trim()).filter((n) => n !== '');
                    await this.plugin.saveSettings();
                }));

        new Setting(el)
            .setName(mp.plaudTranscriptName)
            .setDesc(mp.plaudTranscriptDesc)
            .addToggle((toggle) => toggle
                .setValue(s.meetingUsePlaudTranscript)
                .onChange(async (value) => {
                    s.meetingUsePlaudTranscript = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(el)
            .setName(mp.nameSpeakersName)
            .setDesc(mp.nameSpeakersDesc)
            .addToggle((toggle) => toggle
                .setValue(s.meetingNameSpeakers)
                .onChange(async (value) => {
                    s.meetingNameSpeakers = value;
                    await this.plugin.saveSettings();
                }));

        this.renderNames(el);

        if (!Platform.isMobile) {
            new Setting(el)
                .setName(this.plugin.t.meetingDocs.settingName)
                .setDesc(this.plugin.t.meetingDocs.settingDesc)
                .addToggle((toggle) => toggle
                    .setValue(s.meetingDocuments)
                    .onChange(async (value) => {
                        s.meetingDocuments = value;
                        await this.plugin.saveSettings();
                        this.settingTab.display();
                    }));
            if (s.meetingDocuments) {
                new Setting(el)
                    .setName(this.plugin.t.meetingDocs.tasks.settingName)
                    .setDesc(this.plugin.t.meetingDocs.tasks.settingDesc)
                    .addToggle((toggle) => toggle
                        .setValue(s.meetingTaskList)
                        .onChange(async (value) => {
                            s.meetingTaskList = value;
                            await this.plugin.saveSettings();
                        }));
            }
            new Setting(el)
                .setName(this.plugin.t.callTranscript.settingName)
                .setDesc(this.plugin.t.callTranscript.settingDesc)
                .addToggle((toggle) => toggle
                    .setValue(s.meetingAddTranscript)
                    .onChange(async (value) => {
                        s.meetingAddTranscript = value;
                        await this.plugin.saveSettings();
                    }));
            new Setting(el)
                .setName(this.plugin.t.noteChanges.settingName)
                .setDesc(this.plugin.t.noteChanges.settingDesc)
                .addToggle((toggle) => toggle
                    .setValue(s.meetingNoteChanges)
                    .onChange(async (value) => {
                        s.meetingNoteChanges = value;
                        await this.plugin.saveSettings();
                    }));
            const nc = this.plugin.t.noteChanges;
            new Setting(el)
                .setName(nc.partsSettingName)
                .setDesc(nc.partsSettingDesc)
                .addToggle((toggle) => toggle
                    .setValue(s.meetingPartCoverage)
                    .onChange(async (value) => {
                        s.meetingPartCoverage = value;
                        await this.plugin.saveSettings();
                    }));
            // Turned on without what it needs, it does nothing: say so where it is switched on
            if (s.meetingPartCoverage && (!s.meetingNoteChanges || !s.meetingReadWhole || !(s.minutesStyle === undefined || s.minutesStyle === 'standard' || s.minutesStyle === 'guided'))) {
                el.createEl('p', { cls: 'setting-item-description', text: nc.partsSettingNeeds });
            }
        }

        new Setting(el)
            .setName(mp.knownPeopleName)
            .setDesc(mp.knownPeopleDesc)
            .addTextArea((text) => text
                .setValue(s.meetingKnownPeople.join(', '))
                .onChange(async (value) => {
                    s.meetingKnownPeople = value.split(',').map((n) => n.trim()).filter((n) => n !== '');
                    await this.plugin.saveSettings();
                }));

        new Setting(el)
            .setName(mp.correctionsName)
            .setDesc(mp.correctionsDesc)
            .addTextArea((text) => text
                .setPlaceholder('Wrong -> right')
                .setValue(s.meetingTranscriptCorrections.join('\n'))
                .onChange(async (value) => {
                    s.meetingTranscriptCorrections = value.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
                    await this.plugin.saveSettings();
                }));

        new Setting(el)
            .setName(mp.transcriptImportName)
            .setDesc(mp.transcriptImportDesc)
            .addToggle((toggle) => toggle
                .setValue(s.meetingTranscriptImport)
                .onChange(async (value) => {
                    s.meetingTranscriptImport = value;
                    await this.plugin.saveSettings();
                }));

        this.renderInbox(el);

        new Setting(el)
            .setName(mp.summaryStyleName)
            .setDesc(mp.summaryStyleDesc)
            .addDropdown((dd) => dd
                .addOption('classic', mp.summaryStyleClassic)
                .addOption('sections', mp.summaryStyleSections)
                .setValue(s.meetingSummaryStyle)
                .onChange(async (value) => {
                    s.meetingSummaryStyle = value === 'sections' ? 'sections' : 'classic';
                    await this.plugin.saveSettings();
                }));

        // Turned on without what it needs, the brief layout does nothing: say so, and which setting is missing
        let layoutNote: HTMLElement | null = null;
        const needName: Record<ExecLayoutNeed, string> = { 'read-whole': mp.readWholeName, functions: mp.functionsName, 'standard-style': mp.execLayoutNeedsStyle };
        const showLayoutNeeds = (): void => {
            // Both layouts need the same settings
            const needs = s.meetingExecLayout || s.meetingLevelsLayout ? execLayoutNeeds(s) : [];
            layoutNote?.setText(needs.length === 0 ? '' : mp.execLayoutInactive.replace('{needs}', needs.map((n) => needName[n]).join(', ')));
        };
        new Setting(el)
            .setName(mp.readWholeName)
            .setDesc(mp.readWholeDesc)
            .addToggle((toggle) => toggle
                .setValue(s.meetingReadWhole)
                .onChange(async (value) => {
                    s.meetingReadWhole = value;
                    showLayoutNeeds();
                    await this.plugin.saveSettings();
                }));

        new Setting(el)
            .setName(mp.functionsName)
            .setDesc(mp.functionsDesc)
            .addToggle((toggle) => toggle
                .setValue(s.meetingNoteFunctions)
                .onChange(async (value) => {
                    s.meetingNoteFunctions = value;
                    showLayoutNeeds();
                    await this.plugin.saveSettings();
                }));

        new Setting(el)
            .setName(mp.execLayoutName)
            .setDesc(mp.execLayoutDesc)
            .addToggle((toggle) => toggle
                .setValue(s.meetingExecLayout)
                .onChange(async (value) => {
                    s.meetingExecLayout = value;
                    showLayoutNeeds();
                    await this.plugin.saveSettings();
                }));
        new Setting(el)
            .setName(mp.levelsName)
            .setDesc(mp.levelsDesc)
            .addToggle((toggle) => toggle
                .setValue(s.meetingLevelsLayout)
                .onChange(async (value) => {
                    s.meetingLevelsLayout = value;
                    showLayoutNeeds();
                    await this.plugin.saveSettings();
                }));
        layoutNote = el.createEl('p', { cls: 'setting-item-description' });
        showLayoutNeeds();

        const listOptions = (dd: { addOption(value: string, label: string): unknown }): void => {
            dd.addOption('', mp.listAutomatic);
            if (s.tasksListId !== '' && !s.tasksLists.some((l) => l.id === s.tasksListId)) dd.addOption(s.tasksListId, mp.listMain);
            for (const l of s.tasksLists) dd.addOption(l.id, l.title);
        };
        new Setting(el)
            .setName(mp.actionsListName)
            .setDesc(mp.actionsListDesc)
            .addDropdown((dd) => {
                listOptions(dd);
                dd.setValue(s.meetingActionsListId).onChange(async (value) => {
                    s.meetingActionsListId = value;
                    await this.plugin.saveSettings();
                });
            });
        new Setting(el)
            .setName(mp.waitingListName)
            .setDesc(mp.waitingListDesc)
            .addDropdown((dd) => {
                listOptions(dd);
                dd.setValue(s.meetingWaitingListId).onChange(async (value) => {
                    s.meetingWaitingListId = value;
                    await this.plugin.saveSettings();
                });
            });
        new Setting(el)
            .setName(mp.noteLinkName)
            .setDesc(mp.noteLinkDesc)
            .addToggle((tg) => tg.setValue(s.meetingActionsNoteLink).onChange(async (value) => {
                s.meetingActionsNoteLink = value;
                await this.plugin.saveSettings();
            }));
        renderNoteFilingSetting(el, this.plugin);
        renderWeeklyRhythmSetting(el, this.plugin);

        new Setting(el)
            .setName(t.lookbackName)
            .setDesc(t.lookbackDesc)
            .addText((text) => text
                .setValue(String(s.plaudLookbackDays))
                .onChange(async (value) => {
                    const n = Number(value);
                    // An empty or half-typed field is not saved as 1.
                    if (value.trim() === '' || !Number.isFinite(n)) return;
                    s.plaudLookbackDays = Math.min(PLAUD_MAX_DAYS, Math.max(PLAUD_MIN_DAYS, Math.round(n)));
                    await this.plugin.saveSettings();
                }));
        new Setting(el)
            .setName(t.nodeName)
            .setDesc(t.nodeDesc)
            .addText((text) => text.setValue(s.plaudNodePath).onChange(async (value) => {
                s.plaudNodePath = value.trim();
                await this.plugin.saveSettings();
            }));
        new Setting(el)
            .setName(t.entryName)
            .setDesc(t.entryDesc)
            .addText((text) => text.setValue(s.plaudCliEntry).onChange(async (value) => {
                s.plaudCliEntry = value.trim();
                await this.plugin.saveSettings();
            }));

        const result = el.createDiv({ cls: 'setting-item-description' });
        new Setting(el)
            .addButton((b) => b.setButtonText(t.checkCli).onClick(async () => {
                const runtime = this.plugin.plaudImport;
                result.empty();
                if (!runtime) { result.setText(formatGuidance(describeError(this.plugin.t, Platform.isMobile ? 'plaud-desktop-only' : 'plaud-needs-reload'))); return; }
                result.setText(t.cliChecking);
                const res = await runtime.check();
                result.setText(res.ok ? t.cliOk.replace('{count}', String(res.value)) : formatGuidance(describeError(this.plugin.t, res.error)));
            }))
            .addButton((b) => b.setButtonText(t.openPicker).setCta().onClick(() => { void importPlaudMeetings(this.plugin); }));

        this.renderOwnership(el);
    }

    /** "Ask who was there": the switch, what still waits, and the people that were named. */
    private renderNames(el: HTMLElement): void {
        const s = this.plugin.settings;
        const t = this.plugin.t.meetingNames;
        const runtime = this.plugin.plaudImport;
        new Setting(el)
            .setName(t.settingName)
            .setDesc(t.settingDesc)
            .addToggle((toggle) => toggle
                .setValue(s.meetingNamesFirst)
                .onChange(async (value) => {
                    s.meetingNamesFirst = value;
                    await this.plugin.saveSettings();
                    draw();
                }));
        const box = el.createDiv();
        let people: MeetingPeopleList | null = null;
        const draw = (): void => {
            const names = runtime?.names;
            if (!names?.wanted()) { people = null; box.empty(); return; }
            people ??= new MeetingPeopleList(this.plugin, names, box);
            people.draw();
        };
        this.unsubscribeNames?.();
        this.unsubscribeNames = runtime?.subscribe(() => { if (box.isConnected) draw(); else { this.unsubscribeNames?.(); this.unsubscribeNames = null; } }) ?? null;
        draw();
    }

    /** The meeting inbox: its folder, its switch (asks before it turns on), and what is happening there. */
    private renderInbox(el: HTMLElement): void {
        const runtime = this.plugin.plaudImport;
        const mp = this.plugin.t.meetingPipeline;
        const s = this.plugin.settings;
        let toggle: { setValue(v: boolean): unknown } | null = null;
        // Programmatic setValue calls must not re-enter the change handler (it would ask again).
        let programmatic = false;
        const show = (v: boolean): void => { programmatic = true; try { toggle?.setValue(v); } finally { programmatic = false; } };
        new Setting(el)
            .setName(mp.inboxFolderName)
            .setDesc(mp.inboxFolderDesc)
            .addText((text) => text
                .setValue(s.meetingInboxFolder)
                .onChange(async (value) => {
                    // A half-typed path must never become a live folder: any change turns the inbox off.
                    s.meetingInboxFolder = value.trim();
                    s.meetingInboxEnabled = false;
                    runtime?.inboxTouched();
                    show(false);
                    await this.plugin.saveSettings();
                    draw();
                }));
        new Setting(el)
            .setName(mp.inboxName)
            .setDesc(mp.inboxDesc)
            .addToggle((tg) => {
                toggle = tg;
                tg.setValue(s.meetingInboxEnabled).onChange(async (value) => {
                    if (programmatic) return;
                    if (value) {
                        show(false);
                        await this.turnInboxOn();
                        show(s.meetingInboxEnabled);
                    } else {
                        s.meetingInboxEnabled = false;
                        runtime?.inboxTouched();
                        await this.plugin.saveSettings();
                    }
                    draw();
                });
            });
        const status = el.createDiv({ cls: 'setting-item-description' });
        const draw = (): void => {
            status.empty();
            if (!s.meetingInboxEnabled || !runtime) return;
            for (const line of this.inboxStatus()) status.createDiv({ text: line });
        };
        this.unsubscribeInbox?.();
        this.unsubscribeInbox = runtime?.subscribe(() => { if (status.isConnected) draw(); else { this.unsubscribeInbox?.(); this.unsubscribeInbox = null; } }) ?? null;
        draw();
    }

    private inboxStatus(): string[] {
        const runtime = this.plugin.plaudImport;
        if (!runtime) return [];
        const mp = this.plugin.t.meetingPipeline;
        const say = (code: string): string => formatGuidance(describeError(this.plugin.t, code));
        const folder = runtime.processing.inboxFolder();
        if (!folder.ok) return [say(folder.error)];
        if (runtime.ownership() === 'other') return [say('plaud-other-device')];
        if (runtime.processing.store.corruption() !== null) return [say('plaud-process-journal-corrupt')];
        if (!runtime.processing.enabled()) return [mp.inboxNeedsProcessing];
        if (this.plugin.app.vault.getAbstractFileByPath(folder.value) === null) return [mp.inboxMissing.replace('{folder}', () => folder.value)];
        return [
            mp.inboxWatching.replace('{folder}', () => folder.value),
            ...runtime.processing.inboxRefusals().map((r) => `${r.path.slice(r.path.lastIndexOf('/') + 1)}: ${say(r.code)}`),
        ];
    }

    /** Asks first, then turns it on (see `PlaudRuntime.turnInboxOn`). */
    private async turnInboxOn(): Promise<void> {
        const runtime = this.plugin.plaudImport;
        const mp = this.plugin.t.meetingPipeline;
        const refuse = (code: string): void => { new Notice(formatGuidance(describeError(this.plugin.t, code)), 9000); };
        if (!runtime) { refuse(Platform.isMobile ? 'plaud-desktop-only' : 'plaud-needs-reload'); return; }
        const done = await runtime.turnInboxOn((folder, waiting) =>
            confirmWithModal(this.plugin, mp.inboxConfirmTitle, mp.inboxConfirm.replace('{folder}', () => folder).replace('{count}', String(waiting))));
        if (!done.ok) refuse(done.error);
        else if (done.value === 'changed') new Notice(mp.inboxChanged, 9000);
    }

    private renderOwnership(el: HTMLElement): void {
        const runtime = this.plugin.plaudImport;
        if (!runtime) return;
        const t = this.plugin.t.plaudImport;
        const box = el.createDiv();
        const draw = (): void => {
            box.empty();
            if (runtime.ownership() === 'other') {
                const row = new Setting(box).setName(t.otherDevice);
                row.addButton((b) => b.setButtonText(t.useThisDevice).onClick(async () => {
                    const res = await runtime.claim();
                    if (!res.ok) new Notice(formatGuidance(describeError(this.plugin.t, res.error)), 8000);
                    draw();
                }));
            }
            if (runtime.corrupt()) {
                new Setting(box).setName(t.resetName).setDesc(t.resetDesc).addButton((b) => b.setButtonText(t.resetButton).setWarning().onClick(async () => {
                    const res = await runtime.resetRecord();
                    new Notice(res.ok ? t.resetDone : formatGuidance(describeError(this.plugin.t, res.error)), 8000);
                    draw();
                }));
            }
        };
        this.unsubscribe?.();
        this.unsubscribe = runtime.subscribe(() => { if (box.isConnected) draw(); else { this.unsubscribe?.(); this.unsubscribe = null; } });
        draw();
    }
}
