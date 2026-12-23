/**
 * "Make this a project": pick an existing project or name a new one, and type the first next step. It knows nothing of the meeting record and
 * writes nothing: what was chosen goes to `onUse`, and Send does the rest.
 */
import { App, Modal, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import type { ProjectRef } from '../../services/projects/projectIndex';
import { projectName } from '../../services/projects/projectResult';
import { checkStep, type ProjectPick } from '../../services/meetingPipeline/meetingProjectFiling';
import { isPlainNoteName } from '../../utils/noteName';
import { renderProjectPicker } from '../components/ProjectPicker';

export interface ProjectChoice { project: ProjectPick; name: string; step: string }

export interface MeetingProjectOptions {
    /** The action's words */
    words: string;
    projects: readonly ProjectRef[];
    /** The project the meeting note belongs to */
    suggested?: string;
    /** The folder a new project is made in; null when none is set */
    newRoot: string | null;
    initial?: ProjectChoice;
    onUse(choice: ProjectChoice): void;
    onCancel(): void;
}

export class MeetingProjectModal extends Modal {
    private picked: { pick: ProjectPick; name: string } | null = null;
    private releasePicker: (() => void) | null = null;
    private used = false;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly options: MeetingProjectOptions) {
        super(app);
    }

    onOpen(): void {
        const t = this.plugin.t.meetingPipeline;
        const o = this.options;
        this.used = false;
        this.modalEl.addClass('ai-organiser-meeting-project');
        this.setTitle(t.projectTitle);
        const el = this.contentEl;
        el.createEl('p', { text: o.words });

        const list = el.createDiv();
        const chosen = el.createEl('p', { attr: { role: 'status' } });
        let step = o.initial?.step ?? '';
        let useButton: HTMLButtonElement | null = null;
        const error = el.createDiv({ cls: 'ai-organiser-meeting-error', attr: { 'aria-live': 'polite' } });
        const show = (): void => {
            chosen.setText(this.picked ? t.projectChosen.replace('{name}', () => this.picked?.name ?? '') : '');
            const badStep = step.trim() !== '' && !checkStep(step).ok;
            const badName = this.picked !== null && 'newName' in this.picked.pick && !isPlainNoteName(this.picked.name);
            const code = badName ? 'project-name-invalid' : badStep ? 'meeting-step-invalid' : '';
            error.setText(code === '' ? '' : formatGuidance(describeError(this.plugin.t, code)));
            if (useButton) useButton.disabled = !this.picked || badName || !checkStep(step).ok;
        };

        let newName = o.initial && 'newName' in o.initial.project ? o.initial.project.newName : isPlainNoteName(o.words) ? o.words : '';
        this.releasePicker = renderProjectPicker(list, {
            plugin: this.plugin, projects: o.projects,
            ...(o.suggested ? { suggested: { aioId: o.suggested, reason: t.projectSuggested } } : {}),
            onChoose: (p) => { this.picked = { pick: { aioId: p.aioId }, name: projectName(p.notePath) }; newBox.hidden = true; show(); },
        });

        const newBox = el.createDiv();
        const useNew = (): void => { this.picked = { pick: { newName: newName.trim() }, name: newName.trim() }; show(); };
        if (o.newRoot === null) el.createEl('p', { cls: 'setting-item-description', text: t.projectNoRoot });
        else {
            el.createEl('button', { text: t.projectNew }).addEventListener('click', () => { newBox.hidden = false; useNew(); newBox.querySelector('input')?.focus(); });
            el.append(newBox);
            new Setting(newBox).setName(t.projectNewName).setDesc(t.projectNewIn.replace('{folder}', () => o.newRoot ?? '')).addText((text) => {
                text.inputEl.setAttribute('aria-label', t.projectNewName);
                text.setValue(newName).onChange((v) => { newName = v; useNew(); });
            });
        }
        newBox.hidden = true;

        const field = el.createDiv({ cls: 'ai-organiser-meeting-step' });
        const label = field.createEl('label', { text: t.projectStep });
        const input = field.createEl('input', { type: 'text', attr: { id: 'ai-organiser-meeting-step-input' } });
        label.htmlFor = input.id;
        input.value = step;
        input.addEventListener('input', () => { step = input.value; show(); });
        el.append(error);
        el.createEl('p', { cls: 'setting-item-description', text: t.projectNote });

        const buttons = el.createDiv({ cls: 'ai-organiser-modal-buttons' });
        buttons.createEl('button', { text: t.projectCancel }).addEventListener('click', () => this.close());
        useButton = buttons.createEl('button', { cls: 'mod-cta', text: t.projectUse });
        useButton.addEventListener('click', () => {
            const checked = checkStep(step);
            if (!this.picked || !checked.ok) return;
            this.used = true;
            const choice = { project: this.picked.pick, name: this.picked.name, step: checked.value };
            this.close();
            o.onUse(choice);
        });

        if (o.initial) {
            this.picked = { pick: o.initial.project, name: o.initial.name };
            if ('newName' in o.initial.project) newBox.hidden = false;
        }
        show();
        list.querySelector('input')?.focus();
    }

    onClose(): void {
        this.releasePicker?.();
        this.releasePicker = null;
        this.contentEl.empty();
        if (!this.used) this.options.onCancel();
    }
}
