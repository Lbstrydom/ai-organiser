import { ButtonComponent, Component, Modal, Notice, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { NoteTarget } from '../../services/noteEdit/applyNoteEdit';
import { additionText, isWhole, settle, thingTitle, type Addition, type Answer, type ReadKept, type SentKept } from '../../services/keptForLater/workInText';
import { asEntryBody, hasPlace } from '../../utils/keptSection';
import { getTodayDate, sourcesOfEntry } from '../../utils/noteStructure';
import { oneLine } from '../../utils/smallHelpers';
import { plural } from '../../utils/plural';
import { copyText, textOf, writeSteps } from '../resultWindow';
import { listen, mainFirstOnPhone } from '../utils/domUtils';
import { drawDraft } from '../components/draftPreview';
import { confirmWithModal } from './ConfirmationModal';

export interface WorkInProposal {
    /** What was sent, in the order of the numbers in `additions`; then what could not be read at all. */
    readonly things: readonly SentKept[];
    readonly additions: readonly Addition[];
    /** An answer that is not in the agreed form. It belongs to no kept thing. */
    readonly loose: string | null;
    readonly tooLong: readonly ReadKept[];
}

/** What the AI proposes for every kept thing, with the place it goes to. Nothing is in the note before "Add to my note". */
export class WorkInReviewModal extends Modal {
    private cleanups: (() => void)[] = [];
    private readonly answers: { add: boolean; takeOut: boolean; question: string }[];
    private addLoose = true;
    private additions: readonly Addition[];
    private problem!: HTMLElement;
    /** What was drawn from Markdown; it goes with the window, and with each new drawing. */
    private drawn: Component | null = null;
    private write!: ButtonComponent;
    private busy = false;
    private asking = false;
    private leaving = false;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly into: NoteTarget, private readonly proposal: WorkInProposal, private readonly then: () => Promise<void>) {
        super(plugin.app);
        this.additions = proposal.additions;
        this.answers = proposal.things.map(() => ({ add: true, takeOut: false, question: '' }));
    }

    onOpen(): void {
        this.setTitle(this.plugin.t.modals.workIn.reviewTitle);
        this.modalEl.addClass('ai-organiser-keep');
        this.draw('');
    }

    onClose(): void { this.clear(); }

    private clear(): void {
        for (const done of this.cleanups) done();
        this.cleanups = [];
        this.drawn?.unload();
        this.drawn = null;
        this.contentEl.empty();
    }

    private preview(parent: HTMLElement, text: string): void {
        if (!this.drawn) { this.drawn = new Component(); this.drawn.load(); }
        drawDraft(this.app, this.drawn, parent.createDiv({ cls: 'ai-organiser-work-in-text' }), text, this.into.file.path);
    }

    private tick(parent: HTMLElement, text: string, on: boolean, set: (on: boolean) => void): void {
        const label = parent.createEl('label', { cls: 'ai-organiser-keep-tick' });
        const box = label.createEl('input', { type: 'checkbox' });
        box.checked = on;
        label.createSpan({ text });
        this.cleanups.push(listen(box, 'change', () => { set(box.checked); this.problem.setText(''); }));
    }

    private draw(problem: string): void {
        this.clear();
        const t = this.plugin.t.modals.workIn;
        const { contentEl, proposal } = this;
        contentEl.createEl('p', { cls: 'ai-organiser-keep-old', text: t.reviewIntro.replace('{note}', () => this.into.file.basename) });
        if (proposal.loose !== null) {
            const box = contentEl.createEl('section', { cls: 'ai-organiser-work-in-thing' });
            box.createEl('p', { text: t.loose });
            this.tick(box, t.addThis, this.addLoose, (on) => { this.addLoose = on; });
            this.preview(box, proposal.loose);
        }
        proposal.things.forEach((thing, i) => this.thing(contentEl, thing, i));
        if (proposal.tooLong.length) {
            const box = contentEl.createEl('section', { cls: 'ai-organiser-work-in-thing' });
            box.createEl('p', { text: t.tooLong });
            const list = box.createEl('ul');
            for (const { entry } of proposal.tooLong) list.createEl('li', { text: thingTitle(entry) });
        }
        this.problem = contentEl.createEl('p', { cls: 'ai-organiser-keep-problem', text: problem, attr: { role: 'alert' } });
        let cancel: HTMLElement | undefined;
        new Setting(contentEl)
            .addButton((b) => { cancel = b.setButtonText(this.plugin.t.modals.cancel).onClick(() => this.leave()).buttonEl; })
            .addButton((b) => b.setButtonText(t.copy).onClick(() => void copyText(this.plugin, this.allText())))
            .addButton((b) => { this.write = b.setButtonText(t.add).setCta().onClick(() => void this.save()); });
        mainFirstOnPhone(cancel);
    }

    private thing(parent: HTMLElement, thing: SentKept, i: number): void {
        const t = this.plugin.t.modals.workIn;
        const answer = this.answers[i];
        const own = this.additions.filter((a) => a.item === i);
        const title = thingTitle(thing.entry);
        const box = parent.createEl('section', { cls: 'ai-organiser-work-in-thing', attr: { 'aria-label': title } });
        box.createEl('h3', { text: title });
        if (own.length) {
            this.tick(box, t.addThis, answer.add, (on) => { answer.add = on; });
            for (const a of own) {
                box.createEl('p', { cls: 'ai-organiser-keep-old', text: a.after === null ? [a.contradicts ? t.saysOtherThanYou : '', t.atEnd].filter(Boolean).join(' ') : (a.contradicts ? t.against : t.below).replace('{words}', () => oneLine(a.after ?? '')) });
                this.preview(box, a.text);
            }
        } else if (thing.text && this.proposal.loose === null) box.createEl('p', { text: t.nothingNew });
        for (const { name, reason } of thing.unread) box.createEl('p', { cls: 'ai-organiser-keep-old', text: t.unread[reason].replace('{name}', () => name) });
        if (thing.cut) box.createEl('p', { cls: 'ai-organiser-keep-old', text: t.cut });
        // It leaves by itself only when all of it was worked in
        if (!own.length || !isWhole(thing)) this.tick(box, t.takeOut, answer.takeOut, (on) => { answer.takeOut = on; });
        const field = box.createEl('input', { type: 'text', cls: 'ai-organiser-work-in-question', attr: { 'aria-label': t.questionOf.replace('{title}', () => title), placeholder: t.question } });
        field.value = answer.question;
        this.cleanups.push(listen(field, 'input', () => { answer.question = field.value; this.problem.setText(''); }));
    }

    private allText(): string {
        const { loose, things } = this.proposal;
        return loose ?? this.additions.map((a) => this.asWritten(a, things[a.item])).join('\n\n');
    }

    private asWritten(a: Addition, thing: SentKept): string { return additionText(a, thing.entry, this.plugin.t.modals.workIn.saysOther); }

    /** Every way out comes through here (the X, Escape, a click beside the window), so a stray click cannot lose the answer, the ticks and the questions. */
    close(): void {
        // Not while it writes: what could not be written must still be here
        if (this.busy || this.asking) return;
        if (this.leaving) { super.close(); return; }
        this.asking = true;
        const { modals, meetingPipeline } = this.plugin.t;
        void confirmWithModal(this.plugin, modals.workIn.leaveTitle, modals.workIn.leaveText, { confirm: meetingPipeline.choiceLeaveYes, cancel: meetingPipeline.choiceLeaveNo })
            .then((leave) => { this.asking = false; if (leave) this.leave(); });
    }

    private leave(): void { this.leaving = true; this.close(); }

    private async save(): Promise<void> {
        const { plugin, into, proposal } = this;
        const t = plugin.t.modals.workIn;
        if (this.busy) return;
        const settled = settle(proposal.things, this.additions, this.answers as readonly Answer[]);
        const texts = [
            ...settled.additions.map((a) => ({ after: a.after, text: this.asWritten(a, proposal.things[a.item]) })),
            ...(proposal.loose !== null && this.addLoose ? [{ after: null, text: asEntryBody(proposal.loose) }] : []),
        ];
        if (!texts.length && !settled.used.length && !settled.questions.length) { this.problem.setText(t.nothingChosen); return; }
        this.busy = true;
        this.contentEl.toggleAttribute('inert', true);
        this.write.setDisabled(true);
        try {
            const done = await writeSteps(plugin, into, (m) => {
                m.addBelow(texts).settlePending(settled.used, settled.sources);
                for (const { entry, question } of [...settled.questions].reverse()) {
                    m.addPending({ type: 'manual', title: t.questionAbout.replace('{title}', () => thingTitle(entry)), date: getTodayDate(), content: question, link: entry.link ?? sourcesOfEntry(entry)[0]?.link });
                }
                return m;
            });
            this.busy = false;
            if (done.ok) {
                const stay = proposal.things.length + proposal.tooLong.length - settled.used.length;
                new Notice([plural(t.done, settled.used.length), stay > 0 ? plural(t.stay, stay) : ''].filter(Boolean).join(' '), 5000);
                this.leave();
                await this.then();
                return;
            }
            if (done.error !== 'place-moved') { this.problem.setText(t.notWritten); return; }
            // The note was changed meanwhile: show where the texts would go now, and wait for another click
            const now = await textOf(plugin, into);
            this.additions = this.additions.map((a) => (a.after !== null && !hasPlace(now, a.after) ? { ...a, after: null } : a));
            this.draw(t.moved);
        } finally {
            this.busy = false;
            this.contentEl.toggleAttribute('inert', false);
            this.write.setDisabled(false);
        }
    }
}
