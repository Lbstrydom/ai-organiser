import { App, Modal } from 'obsidian';
import type { MeetingDocument, Run } from '../../services/meetingPipeline/meetingDocument';
import { takeOutPrivate, type PrivateReason } from '../../services/meetingPipeline/sharePrivacy';
import { rowState, rowsAbove, rowsUnder, selected, toggle, visibleRows, type ShareRow, type ShareSnapshot } from '../../services/meetingPipeline/shareVersion';
import type { Translations } from '../../i18n/types';
import { listen, nameContainer } from '../utils/domUtils';

export type ShareHow = 'copy' | 'word' | 'actions';

export interface ShareMeetingOptions {
    t: Translations;
    snapshot: ShareSnapshot;
    /** The day as the reader will see it; '' when the note has none */
    day: string;
    /** What of the note is not part of it, as a sentence; '' when nothing was left out */
    leftOut: string;
    /** The button that stands out */
    main: 'copy' | 'word';
    /** Sends exactly this document. True closes the window; false (cancelled, failed) leaves it as it is. Never rejects. */
    run: (how: ShareHow, doc: MeetingDocument) => Promise<boolean>;
    /** Lines that start unticked, known at once, and the check that finds more; null from the check: it could not run. Absent: no check. */
    privacy?: { flags: ReadonlyMap<string, PrivateReason>; check: () => Promise<ReadonlyMap<string, PrivateReason> | null> };
}

/**
 * "Share this meeting": every line that goes out, each with a box. A line without its tick stays in place, struck through, so that it can be
 * put back. The window knows no file: it hands over what is left and changes nothing in the note.
 */
export class ShareMeetingModal extends Modal {
    private cleanups: Array<() => void> = [];
    private rowCleanups: Array<() => void> = [];
    private out: ReadonlySet<string> = new Set();
    private details = false;
    private busy = false;
    private checking = false;
    private reasons: ReadonlyMap<string, PrivateReason> = new Map();
    private status: HTMLElement | null = null;
    private closed = false;
    private list!: HTMLElement;
    private detailsBox: HTMLInputElement | null = null;
    private readonly boxes = new Map<string, { box: HTMLInputElement; row: HTMLElement }>();
    private readonly buttons = new Map<ShareHow, HTMLButtonElement>();

    constructor(app: App, private readonly options: ShareMeetingOptions) { super(app); }

    onOpen(): void {
        const { t, snapshot, day, leftOut, main } = this.options;
        const m = t.meetingPipeline;
        const el = this.contentEl;
        this.modalEl.addClass('ai-organiser-share-modal');
        this.setTitle(m.shareTitle);
        el.createEl('p', { text: this.options.privacy ? m.shareCheckMarked : m.shareCheck });
        if (snapshot.unnamed) el.createEl('p', { text: m.shareUnnamedHint, cls: 'setting-item-description' });
        if (leftOut !== '') el.createEl('p', { text: leftOut, cls: 'setting-item-description' });
        if (snapshot.hasDetails) {
            const label = el.createEl('label', { cls: 'ai-organiser-share-details' });
            const box = label.createEl('input', { type: 'checkbox' });
            label.createSpan({ text: m.shareDetails });
            this.detailsBox = box;
            this.cleanups.push(listen(box, 'change', () => { this.details = box.checked; this.draw(); }));
        }
        const { privacy } = this.options;
        if (privacy) {
            this.status = el.createEl('p', { text: m.shareChecking, cls: 'setting-item-description', attr: { 'aria-live': 'polite' } });
            this.takeOut(privacy.flags);
            this.checking = true;
            void this.finishCheck(privacy);
        }
        const page = el.createDiv({ cls: 'ai-organiser-share-page' });
        page.createEl('p', { text: snapshot.doc.title, cls: 'ai-organiser-share-title' });
        if (day !== '') page.createEl('p', { text: day, cls: 'setting-item-description' });
        this.list = page.createDiv({ attr: { role: 'group' } });
        nameContainer(this.list, m.shareTitle);

        const foot = el.createDiv({ cls: 'ai-organiser-modal-buttons ai-organiser-share-buttons' });
        const texts: Record<ShareHow, string> = { copy: m.shareCopyButton, word: m.shareWordButton, actions: m.shareActionsButton };
        for (const how of main === 'word' ? ['word', 'copy', 'actions'] as const : ['copy', 'word', 'actions'] as const) {
            const button = foot.createEl('button', { text: texts[how], ...(how === main ? { cls: 'mod-cta' } : {}) });
            this.buttons.set(how, button);
            this.cleanups.push(listen(button, 'click', () => { void this.send(how); }));
        }
        this.draw();
    }

    onClose(): void {
        this.closed = true;
        for (const c of [...this.rowCleanups.splice(0), ...this.cleanups.splice(0)]) c();
        this.contentEl.empty();
    }

    private takeOut(flags: ReadonlyMap<string, PrivateReason>): void {
        const made = takeOutPrivate(this.options.snapshot, this.out, flags);
        this.out = made.out;
        this.reasons = new Map([...this.reasons, ...made.reasons]);
    }

    /** The buttons wait for the check, so nothing goes out before the private lines are unticked. */
    private async finishCheck(privacy: NonNullable<ShareMeetingOptions['privacy']>): Promise<void> {
        const found = await Promise.resolve().then(() => privacy.check()).catch(() => null);
        if (this.closed) return;
        const m = this.options.t.meetingPipeline;
        this.checking = false;
        // A line already marked by its words keeps that reason, and one the person ticked again stays ticked
        if (found) this.takeOut(new Map([...found].filter(([id]) => !this.reasons.has(id))));
        this.status?.setText(found ? (this.reasons.size > 0 ? m.shareSomeOut : m.shareNoneOut) : m.shareCheckFailed);
        this.draw();
    }

    private draw(): void {
        const m = this.options.t.meetingPipeline;
        for (const c of this.rowCleanups.splice(0)) c();
        this.boxes.clear();
        this.list.empty();
        const rows = visibleRows(this.options.snapshot, this.details);
        if (rows.length === 0) this.list.createEl('p', { text: m.shareNoFirstPage });
        for (const row of rows) {
            this.drawRow(row);
            if (row.section === 'topics') this.list.createEl('p', { text: m.shareFolded, cls: 'setting-item-description ai-organiser-share-folded' });
        }
        this.refresh(rows);
    }

    private drawRow(row: ShareRow): void {
        const label = this.list.createEl('label', { cls: `ai-organiser-share-row is-${row.kind} is-depth-${Math.min(row.depth, 6)}` });
        const box = label.createEl('input', { type: 'checkbox' });
        const text = label.createSpan({ cls: 'ai-organiser-share-text' });
        drawRuns(text, row.runs);
        const reason = this.reasons.get(row.id);
        if (reason) text.createSpan({ text: ` (${this.options.t.meetingPipeline.sharePrivate[reason]})`, cls: 'setting-item-description ai-organiser-share-why' });
        this.boxes.set(row.id, { box, row: label });
        this.rowCleanups.push(listen(box, 'change', () => {
            const { snapshot } = this.options;
            this.out = toggle(snapshot, this.out, row.id, box.checked);
            this.refresh([...rowsUnder(snapshot, row.id), ...rowsAbove(snapshot, row.id)]);
        }));
    }

    /** Brings these rows and the buttons in line with what is taken out. */
    private refresh(rows: readonly ShareRow[]): void {
        for (const r of rows) {
            const at = this.boxes.get(r.id);
            if (!at) continue;
            const state = rowState(this.options.snapshot, this.out, r.id);
            at.box.checked = state !== 'none';
            at.box.indeterminate = state === 'some';
            at.row.toggleClass('is-out', state === 'none');
        }
        this.enable();
    }

    private enable(): void {
        const { sections } = this.chosen();
        for (const [how, button] of this.buttons) button.disabled = this.busy || this.checking || (how === 'actions' ? !sections.some((s) => s.id === 'actions') : sections.length === 0);
        if (this.detailsBox) this.detailsBox.disabled = this.busy;
        for (const { box } of this.boxes.values()) if (box.disabled !== this.busy) box.disabled = this.busy;
    }

    private chosen(): MeetingDocument { return selected(this.options.snapshot, { details: this.details, out: this.out }); }

    private async send(how: ShareHow): Promise<void> {
        if (this.busy) return;
        const doc = this.chosen();
        this.busy = true;
        this.enable();
        let done = false;
        try {
            done = await this.options.run(how, doc);
        } finally {
            this.busy = false;
            if (!this.closed) { if (done) this.close(); else this.enable(); }
        }
    }
}

/** A line's own bold, italics and strike-through, as text: never as Markdown or markup */
function drawRuns(el: HTMLElement, runs: readonly Run[]): void {
    for (const r of runs) {
        if (r.newLine) el.createEl('br');
        const cls = [r.bold ? 'is-bold' : '', r.italic ? 'is-italic' : '', r.strike ? 'is-strike' : ''].filter((c) => c !== '');
        el.createSpan({ text: r.text, cls: cls.join(' ') });
    }
}
