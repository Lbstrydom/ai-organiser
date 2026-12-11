import { Notice, Platform, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { BaseSettingSection } from './BaseSettingSection';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { isInsideOrEqual, isProtectedPath, normalisePath } from '../../core/protectedPaths';
import { checkImportFolder } from '../../services/plaudImport/plaudGate';
import { PLAUD_MAX_DAYS, PLAUD_MIN_DAYS, normaliseImportAs } from '../../services/plaudImport/plaudTypes';
import { importPlaudMeetings } from '../../commands/plaudImportCommands';

/** Import Plaud meetings: the vault folder, how far back to look the first time, where the command-line tool is, and a read-only check. */
export class PlaudImportSettingsSection extends BaseSettingSection {
    private unsubscribe: (() => void) | null = null;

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
            el.createEl('p', { cls: 'setting-item-description', text: this.plugin.t.guidance['plaud-desktop-only'].message });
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
                if (!runtime) { result.setText(formatGuidance(describeError(this.plugin.t, 'plaud-desktop-only'))); return; }
                result.setText(t.cliChecking);
                const res = await runtime.check();
                result.setText(res.ok ? t.cliOk.replace('{count}', String(res.value)) : formatGuidance(describeError(this.plugin.t, res.error)));
            }))
            .addButton((b) => b.setButtonText(t.openPicker).setCta().onClick(() => { void importPlaudMeetings(this.plugin); }));

        this.renderOwnership(el);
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
