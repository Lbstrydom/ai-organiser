import { jobNotice, markJob } from '../components/jobNotice';
import { ButtonComponent, Modal, Setting, type TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { noteOfFile, type NoteTarget } from '../../services/noteEdit/applyNoteEdit';
import { nextStepOf } from '../../utils/keptSection';
import { sourceOfTyped } from '../../utils/noteStructure';
import { listen, mainFirstOnPhone } from '../utils/domUtils';
import { openVaultFilePicker } from '../utils/filePickers';
import { readNote, writeSteps } from '../resultWindow';
import { confirmWithModal } from './ConfirmationModal';
import { KeepTargetPicker } from './KeepTargetPicker';

/**
 * "Keep for later": one text goes to one note, under "Kept for later", or as the next step to its top. The window says where before it goes there,
 * and stays open with the text when it could not be written.
 */
export class KeepForLaterModal extends Modal {
    private cleanups: (() => void)[] = [];
    private field!: HTMLTextAreaElement;
    private step!: HTMLInputElement;
    private oldStep!: HTMLElement;
    private goesTo!: HTMLElement;
    private problem!: HTMLElement;
    private keep!: ButtonComponent;
    private busy = false;
    private asking = false;
    private leaving = false;
    /** The next step the person was shown, of the note that is chosen. */
    private shown: string | null = null;
    private looked = 0;

    constructor(private readonly plugin: AIOrganiserPlugin, private into: NoteTarget | null, private readonly marked = '') { super(plugin.app); }

    onOpen(): void {
        const t = this.plugin.t.modals.keepForLater;
        const { contentEl } = this;
        this.setTitle(t.title);
        markJob(this.titleEl, 'keep');
        this.modalEl.addClass('ai-organiser-keep');
        this.field = contentEl.createEl('textarea', { cls: 'ai-organiser-keep-text', attr: { rows: '6', 'aria-label': t.text, placeholder: t.placeholder } });
        this.field.value = this.marked;
        this.cleanups.push(listen(this.field, 'input', () => this.say('')));
        this.cleanups.push(listen(contentEl, 'keydown', (e: KeyboardEvent) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void this.save(); }
        }));
        new Setting(contentEl).addButton((b) => b.setButtonText(t.chooseFile).onClick(() => this.addFile()));

        const tick = contentEl.createEl('label', { cls: 'ai-organiser-keep-tick' });
        this.step = tick.createEl('input', { type: 'checkbox' });
        tick.createSpan({ text: t.nextStep });
        this.oldStep = contentEl.createEl('p', { cls: 'ai-organiser-keep-old' });
        this.cleanups.push(listen(this.step, 'change', () => { this.say(''); this.draw(); void this.look(); }));

        const where = contentEl.createDiv({ cls: 'ai-organiser-keep-where' });
        this.goesTo = where.createSpan();
        new ButtonComponent(where).setButtonText(t.anotherNote).onClick(() => new KeepTargetPicker(this.app, this.plugin, (file) => this.choose(file)).open());

        this.problem = contentEl.createEl('p', { cls: 'ai-organiser-keep-problem', attr: { role: 'alert' } });
        let cancel: HTMLElement | undefined;
        new Setting(contentEl)
            .addButton((b) => { cancel = b.setButtonText(this.plugin.t.modals.cancel).onClick(() => this.leave()).buttonEl; })
            .addButton((b) => { this.keep = b.setButtonText(t.keep).setCta().onClick(() => void this.save()); });
        mainFirstOnPhone(cancel);
        this.draw();
        this.field.focus();
        this.field.setSelectionRange(this.field.value.length, this.field.value.length);
    }

    onClose(): void {
        this.looked++;
        for (const done of this.cleanups) done();
        this.cleanups = [];
        this.contentEl.empty();
    }

    private say(problem: string): void { this.problem.setText(problem); }

    private draw(): void {
        const t = this.plugin.t.modals.keepForLater;
        const { into } = this;
        this.goesTo.setText(into ? (this.step.checked ? t.goesToTop : t.goesTo).replace('{note}', () => into.file.basename) : t.noNote);
        this.oldStep.setText(this.step.checked && this.shown !== null ? t.oldStep.replace('{step}', () => this.shown ?? '') : '');
    }

    /** See which next step stands in the chosen note. */
    private async look(): Promise<void> {
        const turn = ++this.looked;
        const { into } = this;
        const text = into && this.step.checked ? await readNote(this.plugin, into) : null;
        if (turn !== this.looked) return;
        this.shown = text?.ok ? nextStepOf(text.value) : null;
        this.draw();
        if (text && !text.ok) this.say(this.plugin.t.messages.noteUnreadable);
    }

    private choose(file: TFile): void {
        this.field.focus();
        if (this.into?.file === file) return;
        this.into = noteOfFile(file);
        this.shown = null;
        this.say('');
        this.draw();
        void this.look();
    }

    private addFile(): void {
        openVaultFilePicker(this.app, {
            placeholder: this.plugin.t.modals.keepForLater.findFile,
            onChoose: (file) => {
                const at = this.field.selectionStart ?? this.field.value.length;
                this.field.setRangeText(`[[${file.extension === 'md' ? file.path.slice(0, -3) : file.path}]]`, at, this.field.selectionEnd ?? at, 'end');
                this.say('');
                this.field.focus();
            },
        });
    }

    /** Every way out comes through here (the X, Escape, a click beside the window), so a stray click cannot lose what was typed. */
    close(): void {
        // Not while it writes: what could not be written must still be here
        if (this.busy || this.asking) return;
        if (this.leaving || !this.typed()) { super.close(); return; }
        this.asking = true;
        const { modals, meetingPipeline } = this.plugin.t;
        void confirmWithModal(this.plugin, modals.keepForLater.leaveTitle, modals.keepForLater.leaveText, { confirm: meetingPipeline.choiceLeaveYes, cancel: meetingPipeline.choiceLeaveNo })
            .then((leave) => { this.asking = false; if (leave) this.leave(); });
    }

    private leave(): void { this.leaving = true; this.close(); }

    /** The marked words are still in the note, so they alone are nothing to lose. */
    private typed(): boolean {
        const now = this.field.value.trim();
        return now !== '' && now !== this.marked.trim();
    }

    private async save(): Promise<void> {
        const { plugin, into } = this;
        const t = plugin.t.modals.keepForLater;
        const text = this.field.value.trim();
        if (this.busy) return;
        if (!text) { this.say(t.empty); this.field.focus(); return; }
        if (!into) { this.say(t.chooseFirst); return; }
        const asStep = this.step.checked;
        if (asStep && text.includes('\n')) { this.say(t.oneLine); this.field.focus(); return; }
        // Nothing more can be typed or chosen now: the window closes with what is being written
        this.busy = true;
        this.contentEl.toggleAttribute('inert', true);
        this.keep.setDisabled(true);
        try {
            const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            const { shown } = this;
            const done = await writeSteps(plugin, into, (m) => (asStep ? m.nextStep(text, shown) : m.addPending(sourceOfTyped(text, plugin.t.messages.addedTimestamp.replace('{time}', time)))));
            this.busy = false;
            if (done.ok) {
                jobNotice('keep', (asStep ? t.savedTop : t.saved).replace('{note}', () => into.file.basename), 4000);
                this.leave();
                return;
            }
            if (done.error === 'next-step-changed') await this.look();
            this.say(done.error === 'next-step-changed' ? t.stepChanged : t.notSaved);
            this.contentEl.toggleAttribute('inert', false);
            this.field.focus();
        } finally {
            this.busy = false;
            this.contentEl.toggleAttribute('inert', false);
            this.keep.setDisabled(false);
        }
    }
}
