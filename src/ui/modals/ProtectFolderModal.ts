/** "Protect this folder", or change a protected one: an optional end by date, project, both or neither. */
import { App, ButtonComponent, Modal, Notice, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { holdKey, isCalendarDate, localDate } from '../../core/folderHolds';
import { holdEndText, holdProjectName, protectWithHold } from '../../services/protection/holdReleaseService';
import { getProjectService } from '../../services/projects/projectService';
import { ProjectPickerModal } from '../components/ProjectPicker';

export class ProtectFolderModal extends Modal {
    private until = '';
    private projectId = '';
    private saving = false;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly folder: string, private readonly onSaved?: () => void) {
        super(app);
    }

    onOpen(): void {
        const t = this.plugin.t.protectedFolders;
        const el = this.contentEl;
        const key = holdKey(this.folder);
        const changing = this.plugin.settings.protectedFolders.some((f) => holdKey(f) === key);
        const existing = changing ? this.plugin.settings.folderHolds[key] : undefined;
        this.until = existing?.until ?? '';
        this.projectId = existing?.projectId ?? '';
        el.createEl('h3', { text: (changing ? t.changeTitle : t.holdTitle).replace('{folder}', () => this.folder) });
        el.createEl('p', { text: t.holdHelp, cls: 'setting-item-description' });

        let dateInput: HTMLInputElement | null = null;
        const dateRow = new Setting(el).setName(t.holdUntilName).setDesc(t.holdUntilDesc);
        const dateError = el.createDiv({ cls: 'ai-organiser-field-error', attr: { role: 'alert', id: 'ai-organiser-hold-date-error' } });
        const showDateError = (message: string): void => {
            dateError.setText(message);
            dateInput?.setAttribute('aria-invalid', message ? 'true' : 'false');
        };
        dateRow.addText((text) => {
            dateInput = text.inputEl;
            text.inputEl.type = 'date';
            text.inputEl.setAttribute('aria-label', t.holdUntilName);
            text.inputEl.setAttribute('aria-describedby', 'ai-organiser-hold-date-error');
            text.inputEl.min = localDate(new Date());
            text.setValue(this.until);
            text.onChange((value) => { this.until = value; showDateError(''); });
        });

        const projects = getProjectService(this.plugin);
        if (projects) {
            const row = new Setting(el).setName(t.holdProjectName).setDesc(t.holdProjectDesc);
            let choose: ButtonComponent | null = null;
            let clear: HTMLElement | null = null;
            const showProject = (): void => {
                const name = this.projectId ? holdProjectName(this.plugin, this.projectId) : '';
                choose?.setButtonText(name || t.holdProjectChoose);
                if (name) choose?.buttonEl.setAttribute('aria-description', name);
                else choose?.buttonEl.removeAttribute('aria-description');
                if (clear) clear.hidden = !this.projectId;
            };
            row.addButton((button) => {
                choose = button;
                button.buttonEl.setAttribute('aria-label', t.holdProjectName);
                button.onClick(() => {
                    new ProjectPickerModal(this.app, {
                        plugin: this.plugin,
                        projects: projects.projects(),
                        onChoose: (project) => { this.projectId = project.aioId; showProject(); },
                    }).open();
                });
            });
            row.addExtraButton((button) => {
                clear = button.extraSettingsEl;
                button.setIcon('x').setTooltip(t.holdProjectClear).onClick(() => { this.projectId = ''; showProject(); });
                button.extraSettingsEl.setAttribute('aria-label', t.holdProjectClear);
            });
            showProject();
        }

        let protectButton: ButtonComponent | null = null;
        const submit = async (): Promise<void> => {
            if (this.saving) return;
            if (this.until && (!isCalendarDate(this.until) || this.until < localDate(new Date()))) {
                showDateError(t.holdPastDate);
                dateInput?.focus();
                return;
            }
            this.saving = true;
            protectButton?.setDisabled(true);
            const res = await protectWithHold(this.plugin, this.folder, { until: this.until || undefined, projectId: this.projectId || undefined }, new Date(), changing ? existing?.revision ?? '' : undefined);
            this.saving = false;
            protectButton?.setDisabled(false);
            if (!res.ok) {
                new Notice(res.error, 8000);
                // Retrying would be refused again: the window shows what the hold was, so it closes.
                if (res.error === t.holdChanged) { this.close(); this.onSaved?.(); }
                return;
            }
            const end = holdEndText(this.plugin, { until: this.until, projectId: this.projectId }, t.untilReleased);
            new Notice(t.holdSaved.replace('{folder}', () => this.folder).replace('{end}', () => end), 6000);
            this.close();
            this.onSaved?.();
        };
        new Setting(el).addButton((b) => {
            protectButton = b;
            b.setButtonText(changing ? t.saveChange : t.protectAction).setCta().onClick(() => { void submit(); });
        });
        this.scope.register([], 'Enter', () => { void submit(); return false; });
    }

    onClose(): void {
        this.contentEl.empty();
    }
}
