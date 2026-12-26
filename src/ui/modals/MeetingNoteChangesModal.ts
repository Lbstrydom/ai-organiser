/**
 * "Tell this meeting note what changed": one box to type or dictate into, one reading, and a card per proposed change. Nothing changes
 * until a card is accepted and Save is pressed; a name the window could not place waits for a choice, and a line already sent says that
 * its Google task stays as it is. Phases: write, reading, cards, saving, done. Closing the window drops what was said.
 *
 * Once a save has written anything, the window holds that one prepared operation and the steps it finished: the cards, the box and a new
 * reading are locked, and only Try again (for the pending steps, exactly as accepted) or Close is offered. This recovery state lives only
 * while the window is open; it is not kept across closing or a restart (each step that finished is complete and safe on its own).
 */
import { App, Modal, setIcon } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { logger } from '../../utils/logger';
import { plural } from '../../utils/plural';
import { LeftOutSection } from './leftOutSection';
import type { LeftOutOffer } from '../../services/meetingPipeline/leftOutActions';
import { listen, keepFieldsNamed } from '../utils/domUtils';
import { cardReady, type ActionCard, type ChangeCard, type NewCard } from '../../services/meetingPipeline/noteChanges/checkChanges';
import { CHANGES_CANCELLED, CHANGES_SAVE_FAILED, STATUS_CHANGED, cardSent, committed, linesOf, type NoteChangesService, type Prepared, type ReadResult, type Step } from '../../services/meetingPipeline/noteChanges/noteChangesService';
import type { DecisionReceipt } from '../../services/meetingPipeline/meetingActionsService';
import type { BottomKept } from '../../services/meetingPipeline/execBriefFinish';
import { splitNote } from '../../services/meetingPipeline/noteChanges/myNotes';
import { SAID_MAX, type End } from '../../services/meetingPipeline/noteChanges/readChanges';
import { REPAIR_FAILED, repairAvailability, repairLayoutKey } from '../../services/meetingPipeline/layoutRepair';
import { nameContainer } from '../utils/domUtils';
import { MeetingPartsSection, type PartsOffer } from './meetingPartsSection';
import { renderKindSection, type KindOffer } from './meetingKindSection';

type Phase = 'write' | 'reading' | 'cards' | 'saving' | 'done';
type Choice = 'accept' | 'skip';
interface NoteCard { text: string; decision?: boolean; }

export type NoteChangesWindowService = Pick<NoteChangesService, 'read' | 'prepare' | 'save' | 'refresh'>;

/**
 * The remake of the note's summary from its recording, offered in the same window ("Update this meeting note"). `run` is today's remake,
 * started after the window closes; `hasNotes` says whether the person's notes file has entries. Never run on its own.
 */
export interface RemakeOffer {
    /** For a note in levels: its kind, and the remake in the other one */
    kind?: KindOffer;
    run(): void; hasNotes(): Promise<boolean>;
    /** A remake that carries nothing of the note's summary over (a brief note only: its earlier lines are otherwise kept as written) */
    fresh?(): void;
}

const CLS = 'ai-organiser-meeting-changes';

export class MeetingNoteChangesModal extends Modal {
    private readonly cleanups: Array<() => void> = [];
    private cardCleanups: Array<() => void> = [];
    /** The footer's own listeners: let go of at every footer redraw, so typing in a note does not pile them up */
    private footerCleanups: Array<() => void> = [];
    private readonly stop = new AbortController();
    private reading: AbortController | null = null;
    private phase: Phase = 'write';
    private box!: HTMLTextAreaElement;
    private counter!: HTMLElement;
    private readButton!: HTMLButtonElement;
    private cancelButton!: HTMLButtonElement;
    private status!: HTMLElement;
    private problem!: HTMLElement;
    /** Offered only while the note's layout is unclear and the note plainly is a brief one */
    private repairButton!: HTMLButtonElement;
    /** Raised by every say() and at close: an eligibility answer for an earlier message is ignored */
    private repairAsk = 0;
    /** The message shown now */
    private shown: string | null = null;
    private cardsEl!: HTMLElement;
    private footer!: HTMLElement;
    private result: ReadResult | null = null;
    private cards: ChangeCard[] = [];
    private notes: NoteCard[] = [];
    private readonly choices = new Map<object, Choice>();
    /** A note card's text was changed by the person since the cards were made */
    private edited = false;
    /** Read was selected once over decided cards: the next select reads again */
    private confirming = false;
    private plan: Prepared | null = null;
    private done: Step[] = [];
    /** The decisions this operation already wrote: a retry accepts exactly those revisions */
    private written: DecisionReceipt[] = [];
    /** The Bottom line notice of the note step, carried with the steps record for a retry */
    private bottomKept: BottomKept | undefined;
    private message = '';

    private remakeButton: HTMLButtonElement | null = null;
    /** Start fresh and the line that says what it replaces, only when offered */
    private freshButton: HTMLButtonElement | null = null;
    private freshWarning: HTMLElement | null = null;
    /** Full or brief by part, only when offered */
    private partsSection: MeetingPartsSection | null = null;
    private leftOutSection: LeftOutSection | null = null;
    /** The notes file has entries, or this window saved some */
    private notesThere = false;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly service: NoteChangesWindowService, private readonly notePath: string, private readonly remake?: RemakeOffer, private readonly parts?: PartsOffer, private readonly leftOut?: LeftOutOffer) { super(app); }

    private get t(): AIOrganiserPlugin['t']['noteChanges'] { return this.plugin.t.noteChanges; }

    onOpen(): void {
        keepFieldsNamed(this.contentEl);
        const t = this.t;
        const el = this.contentEl;
        this.modalEl.addClass(CLS);
        this.setTitle(t.title);
        // First, so that a window opened after a remake shows it without scrolling
        if (this.leftOut) this.leftOutSection = new LeftOutSection(el, this.plugin, this.leftOut);
        el.createEl('label', { text: t.label, cls: `${CLS}-label`, attr: { for: `${CLS}-said` } });
        el.createEl('p', { cls: 'setting-item-description', text: t.hint });
        this.box = el.createEl('textarea', { cls: `${CLS}-said`, attr: { id: `${CLS}-said`, rows: '7', 'aria-label': t.label, maxlength: String(SAID_MAX), placeholder: t.hint } });
        this.counter = el.createDiv({ cls: `${CLS}-counter setting-item-description` });
        this.cleanups.push(listen(this.box, 'input', () => this.refreshWrite()));
        this.cleanups.push(listen(this.box, 'keydown', (e) => {
            // Only reads, and only what was typed: an empty box does nothing (the remake is a button, never a key)
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (this.box.value.trim() !== '') void this.read(); }
        }));
        const row = el.createDiv({ cls: `${CLS}-buttons` });
        // With the box empty, the main button remakes the summary from the recording instead.
        this.readButton = this.button(row, t.read, () => { if (this.remakeFirst()) this.runRemake(); else void this.read(); }, true);
        if (this.remake) {
            this.remakeButton = this.button(row, t.remakeSummary, () => this.runRemake());
            this.remakeButton.addClass('ai-organiser-hidden');
            // A lookup that fails may hide notes: the button is offered (the remake itself says when the notes cannot be read).
            void this.remake.hasNotes().catch((e: unknown) => { logger.warn('MeetingPipeline', 'Could not tell whether the meeting has notes', e); return true; }).then((there) => { if (there && !this.stop.signal.aborted) { this.notesThere = true; this.refreshWrite(); } });
        }
        const offer = this.remake;
        if (offer?.fresh) {
            this.freshButton = this.button(row, t.startFresh, () => { if (!(this.phase === 'write' || this.phase === 'done')) return; this.close(); offer.fresh?.(); });
            setIcon(this.freshButton.createSpan({ cls: `${CLS}-fresh-icon`, prepend: true }), 'rotate-ccw');
        }
        this.cancelButton = this.button(row, t.cancel, () => this.reading?.abort());
        this.cancelButton.addClass('ai-organiser-hidden');
        if (this.freshButton) this.freshWarning = el.createEl('p', { cls: 'setting-item-description', text: t.startFreshWarning });
        this.status = el.createDiv({ cls: `${CLS}-status`, attr: { 'aria-live': 'polite', role: 'status' } });
        this.problem = el.createEl('p', { cls: 'ai-organiser-plaud-error ai-organiser-hidden', attr: { role: 'alert' } });
        this.repairButton = this.button(el.createDiv({ cls: `${CLS}-buttons` }), t.repairLayout, () => void this.repair());
        this.repairButton.addClass('ai-organiser-hidden');
        if (this.remake?.kind) renderKindSection(el, this.plugin, this.remake.kind, () => this.phase === 'write' || this.phase === 'done', () => this.close());
        if (this.parts) {
            const parts = this.parts;
            const free = (): boolean => this.phase === 'write' || this.phase === 'done';
            this.partsSection = new MeetingPartsSection(el, this.plugin, parts, this.notePath, () => {
                if (!free()) return false;
                this.close();
                parts.remake();
                return true;
            }, free);
        }
        this.cardsEl = el.createDiv({ cls: `${CLS}-cards` });
        this.footer = el.createDiv({ cls: `${CLS}-buttons` });
        this.refreshWrite();
        this.box.focus();
    }

    onClose(): void {
        this.repairAsk++;
        this.reading?.abort();
        this.stop.abort();
        this.leftOutSection?.destroy();
        this.leftOutSection = null;
        this.partsSection?.destroy();
        this.partsSection = null;
        for (const c of this.footerCleanups.splice(0)) c();
        for (const c of this.cardCleanups.splice(0)) c();
        for (const c of this.cleanups.splice(0)) c();
        this.contentEl.empty();
    }

    private button(row: HTMLElement, text: string, run: () => void, cta = false, into = this.cleanups): HTMLButtonElement {
        const b = row.createEl('button', { text, cls: cta ? 'mod-cta' : '', attr: { type: 'button' } });
        into.push(listen(b, 'click', run));
        return b;
    }

    private say(code: string | null): void {
        this.problem.setText(code === null ? '' : formatGuidance(describeError(this.plugin.t, code)));
        this.problem.toggleClass('ai-organiser-hidden', code === null);
        this.repairButton.addClass('ai-organiser-hidden');
        this.shown = code;
        const ask = ++this.repairAsk;
        if (code === 'meeting-note-layout-unclear') void this.offerRepair(ask);
    }

    /** Shows Repair only while the message that asked is still the one shown, and the note can be repaired; a failure keeps it hidden. */
    private async offerRepair(ask: number): Promise<void> {
        const can = await repairAvailability(this.plugin, this.notePath).catch((e: unknown) => {
            logger.warn('MeetingPipeline', 'Could not tell whether the note can be repaired', e);
            return null;
        });
        if (ask !== this.repairAsk || this.stop.signal.aborted || this.shown !== 'meeting-note-layout-unclear') return;
        if (can === null || !can.ok) { if (can && !can.ok) logger.debug('MeetingPipeline', `Repair is not offered (${can.error})`); return; }
        if (can.value) this.repairButton.removeClass('ai-organiser-hidden');
    }

    /** Put the layout property back on the note; nothing else changes. */
    private async repair(): Promise<void> {
        this.repairButton.disabled = true;
        const done = await repairLayoutKey(this.plugin, this.notePath).catch((e: unknown) => { logger.warn('MeetingPipeline', 'Could not repair the layout', e); return { ok: false as const, error: REPAIR_FAILED }; });
        this.repairButton.disabled = false;
        if (this.stop.signal.aborted) return;
        if (!done.ok) { this.say(done.error); return; }
        this.say(null);
        this.status.setText(this.t.repaired);
    }

    private refreshWrite(): void {
        const n = this.box.value.length;
        this.counter.setText(this.t.counter.replace('{count}', String(n)).replace('{max}', String(SAID_MAX)));
        const busy = this.phase === 'reading' || this.phase === 'saving' || this.recovering();
        this.box.disabled = busy;
        const remakeFirst = this.remakeFirst();
        if (!this.confirming) this.readButton.setText(remakeFirst ? this.t.remakeFromRecording : this.t.read);
        this.readButton.disabled = busy || (!remakeFirst && (this.box.value.trim() === '' || n > SAID_MAX));
        // A second way to the remake while the main button reads: when there are notes to work in and no card waits.
        const offer = this.remakeButton !== null && !remakeFirst && this.notesThere && (this.phase === 'write' || this.phase === 'done');
        this.remakeButton?.toggleClass('ai-organiser-hidden', !offer);
        // Start fresh only while nothing is read or saved and no card waits, as the remake
        const free = this.phase === 'write' || this.phase === 'done';
        this.freshButton?.toggleClass('ai-organiser-hidden', !free);
        this.freshWarning?.toggleClass('ai-organiser-hidden', !free);
    }

    /** The box is empty before anything was read: the main button is the remake */
    private remakeFirst(): boolean {
        return this.remake !== undefined && this.phase === 'write' && this.box.value.trim() === '';
    }

    private runRemake(): void {
        // Never while reading or saving, and never with cards that wait for a choice
        if (!this.remake || !(this.phase === 'write' || this.phase === 'done')) return;
        const remake = this.remake;
        this.close();
        remake.run();
    }

    private async read(): Promise<void> {
        if (this.phase === 'reading' || this.phase === 'saving' || this.recovering() || this.readButton.disabled || this.box.value.trim() === '') return;
        // Reading again replaces the cards: what the person decided or typed on them is not thrown away without a word.
        if (this.phase === 'cards' && (this.choices.size > 0 || this.edited) && !this.confirming) {
            this.confirming = true;
            this.readButton.setText(this.t.readAgain);
            this.status.setText(this.t.readAgainHint);
            return;
        }
        this.confirming = false;
        this.readButton.setText(this.t.read);
        this.phase = 'reading';
        this.say(null);
        this.message = '';
        this.status.setText(this.t.reading);
        this.cancelButton.removeClass('ai-organiser-hidden');
        this.refreshWrite();
        const reading = new AbortController();
        this.reading = reading;
        const r = await this.service.read(this.notePath, this.box.value, reading.signal).catch((e: unknown) => {
            logger.error('MeetingPipeline', 'What was said could not be read', e);
            return { ok: false as const, error: 'meeting-changes-read-failed' };
        });
        if (this.stop.signal.aborted) return;
        this.reading = null;
        this.cancelButton.addClass('ai-organiser-hidden');
        this.status.setText('');
        if (!r.ok) {
            this.phase = this.result ? 'cards' : 'write';
            if (r.error !== CHANGES_CANCELLED) this.say(r.error);
            this.refreshWrite();
            this.box.focus();
            return;
        }
        this.result = r.value;
        this.cards = r.value.checked.cards.map((c) => ({ ...c, ...(c.owner ? { owner: { ...c.owner } } : {}) }));
        this.notes = r.value.checked.notes.map((text) => ({ text }));
        this.choices.clear();
        this.edited = false;
        this.plan = null;
        this.done = []; this.written = []; this.bottomKept = undefined;
        this.phase = 'cards';
        this.refreshWrite();
        this.render();
    }

    // ---- cards ---------------------------------------------------------------------------------------------------------------------

    private accepted<T extends object>(list: readonly T[]): T[] { return list.filter((c) => this.choices.get(c) === 'accept'); }

    private render(): void {
        for (const c of this.footerCleanups.splice(0)) c();
        for (const c of this.cardCleanups.splice(0)) c();
        this.cardsEl.empty();
        this.footer.empty();
        const t = this.t;
        if (!this.result) return;
        const { checked, snapshot } = this.result;
        const info = this.cardsEl.createDiv({ cls: `${CLS}-info setting-item-description` });
        if (checked.unknown > 0) info.createEl('p', { text: plural(t.unknown, checked.unknown) });
        if (snapshot.leftOut > 0) info.createEl('p', { text: plural(t.leftOut, snapshot.leftOut) });
        if (checked.dropped > 0) info.createEl('p', { text: plural(t.dropped, checked.dropped) });
        if (checked.more === true) info.createEl('p', { cls: `${CLS}-more`, text: t.more });
        // When saved, the result line is the status line under the box: shown once.
        if (this.message !== '' && this.phase !== 'done') info.createEl('p', { text: this.message });

        if (this.cards.length === 0 && this.notes.length === 0) {
            this.cardsEl.createEl('p', { text: t.nothing });
            const row = this.cardsEl.createDiv({ cls: `${CLS}-buttons` });
            this.button(row, t.saveAsNote, () => {
                // A note holds at most 400 characters: a longer text becomes several, split where it reads naturally, none dropped.
                for (const text of splitNote(this.box.value)) {
                    const note = { text };
                    this.notes.push(note);
                    this.choices.set(note, 'accept');
                }
                this.render();
            }, false, this.cardCleanups);
            return;
        }

        if (this.cards.length > 0) {
            const group = this.group(t.changesGroup);
            // No bulk accept for anything that touches a task already in Google Tasks.
            const sent = this.cards.some((c) => c.kind === 'action' && c.sent);
            if (!sent) this.acceptAll(group.head, this.cards);
            for (const card of this.cards) this.drawCard(group.list, card);
        }
        if (this.notes.length > 0) {
            const group = this.group(t.notesGroup);
            this.acceptAll(group.head, this.notes);
            for (const note of this.notes) this.drawNote(group.list, note);
        }
        this.drawFooter();
    }

    private group(title: string): { head: HTMLElement; list: HTMLElement } {
        const section = this.cardsEl.createDiv({ cls: `${CLS}-group`, attr: { role: 'group' } });
        nameContainer(section, title);
        const head = section.createDiv({ cls: `${CLS}-group-head` });
        head.createEl('h4', { text: title });
        return { head, list: section.createDiv({ cls: `${CLS}-list` }) };
    }

    private acceptAll(head: HTMLElement, list: readonly object[]): void {
        const b = this.button(head, this.t.acceptAll, () => {
            if (this.recovering()) return;
            for (const c of list) if (!('kind' in c) || cardReady(c as ChangeCard)) this.choices.set(c, 'accept');
            this.plan = null;
            this.done = []; this.written = []; this.bottomKept = undefined;
            this.render();
        }, false, this.cardCleanups);
        b.disabled = this.busy();
    }

    /** A save wrote part of its operation: only that operation may be saved now. */
    private recovering(): boolean { return this.plan !== null && committed(this.plan, this.done); }

    /** Nothing on the cards can be changed: busy, done, or holding a half-saved operation. */
    private busy(): boolean { return this.phase === 'saving' || this.phase === 'done' || this.phase === 'reading' || this.recovering(); }

    private describe(c: ChangeCard): string {
        const t = this.t;
        if (c.kind === 'new') {
            return [t.newAction.replace('{text}', c.text), c.owner?.chosen && c.owner.chosen !== 'Unassigned' ? t.newFor.replace('{owner}', c.owner.chosen) : '', c.due ? t.dueTo.replace('{due}', c.due) : ''].filter((x) => x !== '').join(', ');
        }
        const parts: string[] = [];
        if (c.owner) parts.push(t.ownerTo.replace('{from}', c.expect.heading || 'Unassigned').replace('{to}', c.owner.chosen ?? c.owner.typed));
        if (c.due !== undefined) parts.push(c.due === null ? t.dueRemoved : t.dueTo.replace('{due}', c.due));
        const end = c.ends.length === 1 ? c.ends[0] : c.end;
        // "Not mine" with a named owner is the move: the move says it all.
        if (end && !(end === 'not-mine' && c.owner)) parts.push(this.endName(end));
        return `${c.expect.text}: ${parts.join(', ')}`;
    }

    private endName(end: End): string {
        return end === 'done' ? this.t.endDone : end === 'cancel' ? this.t.endCancel : this.t.endNotMine;
    }

    private choiceButtons(card: HTMLElement, item: object, ready: boolean): void {
        const row = card.createDiv({ cls: `${CLS}-buttons` });
        const now = this.choices.get(item);
        const accept = this.button(row, this.t.accept, () => { this.choose(item, 'accept'); }, now === 'accept', this.cardCleanups);
        accept.setAttribute('aria-pressed', String(now === 'accept'));
        accept.disabled = !ready || this.busy();
        const skip = this.button(row, this.t.skip, () => { this.choose(item, 'skip'); }, false, this.cardCleanups);
        skip.setAttribute('aria-pressed', String(now === 'skip'));
        skip.disabled = this.busy();
        card.setAttribute('data-choice', now ?? '');
    }

    /** What is accepted changed: the next Save makes a new plan (every step is safe to repeat). */
    private choose(item: object, choice: Choice): void {
        if (this.recovering()) return;
        this.choices.set(item, choice);
        this.plan = null;
        this.done = []; this.written = []; this.bottomKept = undefined;
        this.render();
    }

    private drawCard(list: HTMLElement, c: ChangeCard | NewCard): void {
        const t = this.t;
        const card = list.createDiv({ cls: `${CLS}-card` });
        card.createEl('p', { cls: `${CLS}-what`, text: this.describe(c) });
        if (c.kind === 'action' && c.twice) card.createEl('p', { cls: 'setting-item-description', text: t.twice });
        if (c.kind === 'action' && c.sent) card.createEl('p', { cls: `${CLS}-effect`, text: t.sentStays });
        if (c.owner && c.owner.chosen === null) {
            const owner = c.owner;
            const ask = card.createDiv({ cls: `${CLS}-pick` });
            const label = t.whoIs.replace('{name}', owner.typed);
            ask.createEl('p', { text: label });
            if (owner.options.length > 0) {
                const pick = ask.createEl('select', { attr: { size: String(Math.max(2, owner.options.length)), 'aria-label': label } });
                for (const o of owner.options) pick.createEl('option', { text: o, value: o });
                pick.disabled = this.busy();
                this.cardCleanups.push(listen(pick, 'change', () => { if (pick.value !== '' && !this.busy()) { owner.chosen = pick.value; this.render(); } }));
            }
            const keep = this.button(ask, t.keepTyped, () => { if (!this.busy()) { owner.chosen = owner.typed; this.render(); } }, false, this.cardCleanups);
            keep.disabled = this.busy() || owner.typed === '';
        }
        if (c.kind === 'action' && c.ends.length > 1 && c.end === undefined) {
            const ask = card.createDiv({ cls: `${CLS}-pick` });
            ask.createEl('p', { text: t.whichEnd });
            const pick = ask.createEl('select', { attr: { size: String(c.ends.length), 'aria-label': t.whichEnd } });
            for (const e of c.ends) pick.createEl('option', { text: this.endName(e), value: e });
            pick.disabled = this.busy();
            this.cardCleanups.push(listen(pick, 'change', () => { const end = c.ends.find((e) => e === pick.value); if (end && !this.busy()) { c.end = end; this.render(); } }));
        }
        this.choiceButtons(card, c, cardReady(c));
    }

    private drawNote(list: HTMLElement, note: NoteCard): void {
        const card = list.createDiv({ cls: `${CLS}-card` });
        const area = card.createEl('textarea', { cls: `${CLS}-note`, attr: { rows: '2', 'aria-label': this.t.noteLabel, maxlength: '400' } });
        area.value = note.text;
        const as = card.createEl('label', { cls: `${CLS}-as-decision` });
        const box = as.createEl('input', { attr: { type: 'checkbox' } });
        box.checked = note.decision === true;
        box.disabled = this.busy();
        as.createSpan({ text: this.t.addAsDecision });
        this.cardCleanups.push(listen(box, 'change', () => { if (this.busy()) return; note.decision = box.checked; this.plan = null; this.done = []; this.written = []; this.bottomKept = undefined; }));
        area.disabled = this.busy();
        this.cardCleanups.push(listen(area, 'input', () => { if (this.busy()) return; note.text = area.value; this.edited = true; this.plan = null; this.done = []; this.written = []; this.bottomKept = undefined; this.drawFooter(); }));
        this.choiceButtons(card, note, true);
    }

    private drawFooter(): void {
        for (const c of this.footerCleanups.splice(0)) c();
        this.footer.empty();
        const t = this.t;
        if (this.phase === 'done') { this.button(this.footer, t.close, () => this.close(), true, this.footerCleanups); return; }
        if (this.recovering()) {
            const retry = this.button(this.footer, t.retry, () => { void this.save(); }, true, this.footerCleanups);
            retry.disabled = this.phase === 'saving';
            const leave = this.button(this.footer, t.closePartly, () => this.close(), false, this.footerCleanups);
            leave.disabled = this.phase === 'saving';
            return;
        }
        const any = this.accepted(this.cards).length + this.accepted(this.notes).filter((n) => n.text.trim() !== '').length > 0;
        const open = this.undecided();
        const label = this.done.length > 0 ? t.retry : open > 0 ? plural(t.saveUndecided, open) : t.save;
        const save = this.button(this.footer, label, () => { void this.save(); }, true, this.footerCleanups);
        save.disabled = !any || this.busy();
    }

    /** Cards with neither Accept nor Skip: Save says how many, and they are named as not saved afterwards */
    private undecided(): number {
        return [...this.cards, ...this.notes].filter((c) => !this.choices.has(c)).length;
    }

    // ---- saving --------------------------------------------------------------------------------------------------------------------

    private async save(): Promise<void> {
        if (!this.result || (this.busy() && !this.recovering()) || this.phase === 'saving') return;
        const t = this.t;
        if (!this.plan) {
            const cards = this.accepted(this.cards);
            const prepared = this.service.prepare(this.result.snapshot, cards.filter((c): c is ActionCard => c.kind === 'action'), cards.filter((c): c is NewCard => c.kind === 'new'), this.accepted(this.notes).filter((n) => !n.decision).map((n) => n.text), this.accepted(this.notes).filter((n) => n.decision).map((n) => n.text));
            if (!prepared.ok) { this.say(prepared.error); return; }
            this.plan = prepared.value;
            this.done = [];
            this.written = [];
            this.bottomKept = undefined;
        }
        this.phase = 'saving';
        this.say(null);
        this.status.setText(t.saving);
        this.refreshWrite();
        this.render();
        const r = await this.service.save(this.plan, this.done, this.written, this.bottomKept).catch((e: unknown) => {
            logger.error('MeetingPipeline', 'The changes could not be saved', e);
            return { ok: false as const, error: CHANGES_SAVE_FAILED };
        });
        if (this.stop.signal.aborted) return;
        this.status.setText('');
        if (!r.ok) { this.phase = 'cards'; this.say(r.error); this.refreshWrite(); this.render(); return; }
        const out = r.value;
        this.done = out.done;
        this.written = out.written;
        this.bottomKept = out.bottomKept;
        if (out.pending.length === 0) {
            this.phase = 'done';
            const changes = this.plan.patches.length + this.plan.news.length;
            const changesLeft = this.cards.length - this.accepted(this.cards).length;
            const notesLeft = this.notes.length - this.accepted(this.notes).filter((n) => n.text.trim() !== '').length;
            const said = [changes > 0 ? plural(t.saved, changes) : '', out.added > 0 || this.plan.entries.length > 0 ? t.savedNotes : ''].filter((x) => x !== '');
            const left = [changesLeft > 0 ? plural(t.changesLeft, changesLeft) : '', notesLeft > 0 ? plural(t.notesLeft, notesLeft) : ''].filter((x) => x !== '');
            if (this.plan.entries.length > 0) this.notesThere = true;
            const offer = this.remake && this.plan.entries.length > 0 ? [t.remakeOffer] : [];
            const mp = this.plugin.t.meetingPipeline;
            const bottom = out.bottomKept === 'edited' ? [mp.bottomLineEdited] : out.bottomKept === 'unchecked' ? [mp.bottomLineUnchecked] : [];
            this.message = [...(said.length > 0 ? said : [t.nothingSaved]), ...left, ...bottom, ...offer].join(' ');
            this.status.setText(this.message);
            const path = out.notesPath;
            if (path !== undefined && this.plan.entries.length > 0) {
                const link = this.status.createEl('a', { text: t.openNotes, cls: `${CLS}-open-notes`, attr: { href: '#' } });
                this.cleanups.push(listen(link, 'click', (e) => { e.preventDefault(); void this.app.workspace.openLinkText(path, '', true); }));
            }
            this.refreshWrite();
            this.render();
            return;
        }
        this.phase = 'cards';
        if (out.code === STATUS_CHANGED && !committed(this.plan, out.done)) { await this.refreshCards(); return; }
        this.say(out.code ?? null);
        if (committed(this.plan, out.done)) this.message = t.partly;
        this.refreshWrite();
        this.render();
    }

    /** Some lines were sent or decided on meanwhile: their cards get the new wording and wait to be accepted again. */
    private async refreshCards(): Promise<void> {
        if (!this.result) return;
        const fresh = await this.service.refresh(this.result.snapshot);
        if (this.stop.signal.aborted) return;
        this.plan = null;
        this.done = []; this.written = []; this.bottomKept = undefined;
        if (!fresh.ok) { this.say(fresh.error); this.render(); return; }
        const old = this.result.snapshot;
        this.result = { ...this.result, snapshot: fresh.value };
        for (const c of this.cards) {
            if (c.kind !== 'action') continue;
            // A card any of whose lines (its own, and those inside a block it removes) moved on in the record is asked again, with its new wording.
            const moved = linesOf(old, c).some((id) => {
                const was = old.statuses.get(id);
                const now = fresh.value.statuses.get(id);
                return now?.rev !== was?.rev || now?.state !== was?.state || now?.sent !== was?.sent;
            });
            if (moved) this.choices.delete(c);
            c.sent = cardSent(fresh.value, c);
        }
        this.message = this.t.refreshed;
        this.refreshWrite();
        this.render();
    }
}

/** Open the window for a meeting note. */
export function openMeetingNoteChanges(plugin: AIOrganiserPlugin, service: NoteChangesWindowService, notePath: string, remake?: RemakeOffer, parts?: PartsOffer, leftOut?: LeftOutOffer): void {
    new MeetingNoteChangesModal(plugin.app, plugin, service, notePath, remake, parts, leftOut).open();
}
