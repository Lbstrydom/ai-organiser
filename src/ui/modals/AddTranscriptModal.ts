/**
 * Choose a transcript of a call: paste its text, or take a file or a note that was made from it. For a meeting that has a recording, and
 * for a new meeting note. It stays open with the reason when a transcript cannot be used; closing it stops what is running.
 */
import { App, Modal } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { ADD_CANCELLED, type SourcePick } from '../../services/meetingPipeline/addedSources';
import type { Candidate } from '../../services/meetingPipeline/callTranscripts';
import { TRANSCRIPT_EXTENSIONS } from '../../services/meetingPipeline/meetingTranscriptParse';
import { logger } from '../../utils/logger';
import { listen } from '../utils/domUtils';
import { tryNativeFilePicker } from '../utils/filePickers';
import { MeetingTranscriptChooserModal } from './MeetingTranscriptChooserModal';

export interface AddTranscriptOptions {
    title: string;
    candidates: Candidate[];
    /** For a new note: a pasted text has no name and no date of its own */
    newNote?: { day: string };
    /** Null when it worked, else the code of what stood in the way */
    run(pick: SourcePick, about: { title: string; day: string }, signal: AbortSignal): Promise<string | null>;
    /** The window is gone. `done`: something was added */
    closed?(done: boolean): void;
}

export class AddTranscriptModal extends Modal {
    private readonly cleanups: Array<() => void> = [];
    private readonly stop = new AbortController();
    private status!: HTMLElement;
    private problem!: HTMLElement;
    private box!: HTMLTextAreaElement;
    private use!: HTMLButtonElement;
    private about: { title: HTMLInputElement; day: HTMLInputElement } | null = null;
    private busy = false;
    private done = false;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly o: AddTranscriptOptions) { super(app); }

    onOpen(): void {
        const t = this.plugin.t.callTranscript;
        const el = this.contentEl;
        this.modalEl.addClass('ai-organiser-names');
        this.setTitle(this.o.title);
        el.createEl('h4', { text: t.paste });
        el.createEl('p', { cls: 'setting-item-description', text: t.pasteSays });
        this.box = el.createEl('textarea', { cls: 'ai-organiser-names-paste', attr: { rows: '6', 'aria-label': t.paste, spellcheck: 'false' } });
        this.cleanups.push(listen(this.box, 'input', () => { this.use.disabled = this.busy || this.box.value.trim() === ''; }));
        if (this.o.newNote) {
            const row = el.createDiv({ cls: 'ai-organiser-names-line' });
            const title = row.createEl('input', { type: 'text', attr: { placeholder: t.noteTitle, 'aria-label': t.noteTitle, maxlength: '120' } });
            const day = row.createEl('input', { type: 'date', attr: { 'aria-label': t.noteDay } });
            day.value = this.o.newNote.day;
            this.about = { title, day };
        }
        this.use = this.button(el.createDiv({ cls: 'ai-organiser-names-buttons' }), this.o.newNote ? t.make : t.usePaste, () => { void this.choose({ paste: this.box.value }); }, true);
        this.use.disabled = true;
        this.status = el.createDiv({ attr: { 'aria-live': 'polite', role: 'status' } });
        this.problem = el.createEl('p', { cls: 'ai-organiser-plaud-error ai-organiser-hidden', attr: { role: 'alert' } });
        this.drawFiles(el);
        this.box.focus();
    }

    private button(row: HTMLElement, text: string, run: () => void, cta = false): HTMLButtonElement {
        const b = row.createEl('button', { text, cls: cta ? 'mod-cta' : '', attr: { type: 'button' } });
        this.cleanups.push(listen(b, 'click', run));
        return b;
    }

    private drawFiles(el: HTMLElement): void {
        const t = this.plugin.t.callTranscript;
        el.createEl('h4', { text: t.orChoose });
        const row = el.createDiv({ cls: 'ai-organiser-names-buttons' });
        // A new note is made from a file in the vault, as before.
        if (!this.o.newNote) this.button(row, t.chooseFile, () => { void this.fromDisk(); });
        this.button(row, t.chooseVault, () => new MeetingTranscriptChooserModal(this.app, this.plugin, (f) => { void this.choose({ vaultPath: f.path }); }).open());
        if (this.o.candidates.length === 0) return;
        el.createEl('p', { cls: 'setting-item-description', text: t.sameDay });
        const list = el.createDiv({ cls: 'ai-organiser-names-chips' });
        for (const c of this.o.candidates) {
            this.button(list, c.kind === 'note' ? `${c.name} (${t.meetingNote})` : c.name, () => { void this.choose(c.kind === 'note' ? { notePath: c.path } : { vaultPath: c.path }); }).setAttribute('title', c.path);
        }
    }

    onClose(): void {
        this.stop.abort();
        for (const c of this.cleanups.splice(0)) c();
        this.contentEl.empty();
        this.o.closed?.(this.done);
    }

    private async fromDisk(): Promise<void> {
        const paths = await tryNativeFilePicker([{ name: this.plugin.t.callTranscript.fileFilter, extensions: [...TRANSCRIPT_EXTENSIONS] }], { multiSelections: false });
        if (this.stop.signal.aborted) return;
        if (paths === null) this.say('meeting-transcript-file-gone'); else if (paths[0] !== undefined) await this.choose({ diskPath: paths[0] });
    }

    private say(code: string | null): void {
        this.problem.setText(code === null ? '' : formatGuidance(describeError(this.plugin.t, code)));
        this.problem.toggleClass('ai-organiser-hidden', code === null);
    }

    private async choose(pick: SourcePick): Promise<void> {
        if (this.busy || this.stop.signal.aborted) return;
        this.busy = true;
        this.say(null);
        const t = this.plugin.t.callTranscript;
        this.status.setText(this.o.newNote ? t.making : t.comparing);
        const controls = Array.from(this.contentEl.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input'));
        for (const c of controls) c.disabled = true;
        const code = await this.o.run(pick, { title: this.about?.title.value.trim() ?? '', day: this.about?.day.value ?? '' }, this.stop.signal).catch((e: unknown) => {
            logger.error('MeetingPipeline', 'A call transcript could not be used', e);
            return 'meeting-transcript-unreadable';
        });
        // Closed meanwhile: there is nobody to tell.
        if (this.stop.signal.aborted) return;
        this.busy = false;
        this.status.setText('');
        if (code === null) { this.done = true; this.close(); return; }
        for (const c of controls) c.disabled = false;
        this.use.disabled = this.box.value.trim() === '';
        if (code !== ADD_CANCELLED) this.say(code);
    }
}
