/** "Protect this folder" with an optional end: a date, a project, both or neither. */
import { App, ButtonComponent, Modal, Notice, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { isCalendarDate, localDate } from '../../core/folderHolds';
import { protectWithHold } from '../../services/protection/holdReleaseService';
import { getProjectService } from '../../services/projects/projectService';
import { ProjectPickerModal } from '../components/ProjectPicker';

export class ProtectFolderModal extends Modal {
    private until = '';
    private projectId = '';
    private saving = false;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly folder: string) {
        super(app);
    }

    onOpen(): void {
        const t = this.plugin.t.protectedFolders;
        const el = this.contentEl;
        el.createEl('h3', { text: t.holdTitle.replace('{folder}', this.folder) });
        el.createEl('p', { text: t.holdHelp, cls: 'setting-item-description' });

        new Setting(el).setName(t.holdUntilName).setDesc(t.holdUntilDesc).addText((text) => {
            text.inputEl.type = 'date';
            text.inputEl.setAttribute('aria-label', t.holdUntilName);
            text.inputEl.min = localDate(new Date());
            text.onChange((value) => { this.until = value; });
        });

        const projects = getProjectService(this.plugin);
        if (projects) {
            const row = new Setting(el).setName(t.holdProjectName).setDesc(t.holdProjectDesc);
            row.addButton((button) => {
                button.buttonEl.setAttribute('aria-label', t.holdProjectName);
                button.setButtonText(t.holdProjectChoose).onClick(() => {
                    new ProjectPickerModal(this.app, {
                        plugin: this.plugin,
                        projects: projects.projects(),
                        onChoose: (project) => {
                            this.projectId = project.aioId;
                            const name = project.notePath.replace(/^.*\//, '').replace(/\.md$/i, '');
                            button.setButtonText(name);
                            button.buttonEl.setAttribute('aria-description', name);
                        },
                    }).open();
                });
            });
        }

        let protectButton: ButtonComponent | null = null;
        const submit = async (): Promise<void> => {
            if (this.saving) return;
            if (this.until && (!isCalendarDate(this.until) || this.until < localDate(new Date()))) {
                new Notice(t.holdPastDate, 6000);
                return;
            }
            this.saving = true;
            protectButton?.setDisabled(true);
            const res = await protectWithHold(this.plugin, this.folder, { until: this.until || undefined, projectId: this.projectId || undefined });
            this.saving = false;
            protectButton?.setDisabled(false);
            if (!res.ok) {
                new Notice(res.error, 8000);
                return;
            }
            new Notice(t.holdSaved.replace('{folder}', this.folder), 5000);
            this.close();
        };
        new Setting(el).addButton((b) => {
            protectButton = b;
            b.setButtonText(t.protectAction).setCta().onClick(() => { void submit(); });
        });
        this.scope.register([], 'Enter', () => { void submit(); return false; });
    }

    onClose(): void {
        this.contentEl.empty();
    }
}
