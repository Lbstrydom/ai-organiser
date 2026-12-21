/**
 * The parts of the meeting in "Update this meeting note": one Full / Brief switch per part, "Focus on these…" to tick the parts that
 * matter (the rest become Brief), and the remake that applies the choices. Collapsed by default, below the box. The choices are saved
 * in the note, then the window closes and the remake runs; a failed save keeps the window and the choices as they were set.
 */
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { logger } from '../../utils/logger';
import { listen, nameContainer } from '../utils/domUtils';
import { formatClock } from '../../services/meetingPipeline/transcriptFile';
import type { PartChoice, ReconciledPart } from '../../services/meetingPipeline/meetingParts';
import { PARTS_SAVE_FAILED, PARTS_UNREADABLE, type PartChoices, type PartsView } from '../../services/meetingPipeline/noteChanges/partChoices';

/** What the window needs to offer the parts: the service, and the remake with the saved choices. */
export interface PartsOffer { service: Pick<PartChoices, 'load' | 'save' | 'startOver'>; remake(): void }

const CLS = 'ai-organiser-meeting-parts';

const timesOf = (p: ReconciledPart): string => p.spans.map(([a, b]) => `${formatClock(a)}–${formatClock(b)}`).join(', ');

export class MeetingPartsSection {
    private readonly cleanups: Array<() => void> = [];
    private bodyCleanups: Array<() => void> = [];
    private readonly root: HTMLDetailsElement;
    private readonly body: HTMLElement;
    private readonly problem: HTMLElement;
    private view: PartsView | null = null;
    /** The choices as set in the window, by part id */
    private readonly draft = new Map<string, PartChoice>();
    private focus = false;
    private busy = false;
    private gone = false;

    /**
     * `remake`: closes the window and runs the remake; false when the window cannot run it now (a reading or a save of its own is going
     * on). The choices are not saved while `ready` is false; ones saved just before stay in the note and the button applies them later.
     */
    constructor(parent: HTMLElement, private readonly plugin: AIOrganiserPlugin, private readonly offer: PartsOffer, private readonly notePath: string, private readonly remake: () => boolean, private readonly ready: () => boolean) {
        const t = this.t;
        this.root = parent.createEl('details', { cls: CLS, attr: { 'aria-label': t.partsTitle } });
        this.root.createEl('summary', { text: t.partsTitle, cls: `${CLS}-title` });
        this.root.createEl('p', { cls: 'setting-item-description', text: t.partsHint });
        this.problem = this.root.createEl('p', { cls: 'ai-organiser-plaud-error ai-organiser-hidden', attr: { role: 'alert' } });
        this.body = this.root.createDiv({ cls: `${CLS}-body` });
        void this.load();
    }

    private get t(): AIOrganiserPlugin['t']['noteChanges'] { return this.plugin.t.noteChanges; }

    destroy(): void {
        this.gone = true;
        for (const c of this.bodyCleanups.splice(0)) c();
        for (const c of this.cleanups.splice(0)) c();
    }

    private say(code: string | null): void {
        this.problem.setText(code === null ? '' : formatGuidance(describeError(this.plugin.t, code)));
        this.problem.toggleClass('ai-organiser-hidden', code === null);
    }

    private clear(): HTMLElement {
        for (const c of this.bodyCleanups.splice(0)) c();
        this.body.empty();
        return this.body;
    }

    private button(row: HTMLElement, text: string, run: () => void): HTMLButtonElement {
        const b = row.createEl('button', { text, attr: { type: 'button' } });
        this.bodyCleanups.push(listen(b, 'click', run));
        return b;
    }

    private async load(): Promise<void> {
        this.say(null);
        this.clear().createDiv({ cls: 'setting-item-description', text: this.t.partsLoading });
        const r = await this.offer.service.load(this.notePath).catch((e: unknown) => {
            logger.warn('MeetingPipeline', 'Could not list the parts', e);
            return { ok: false as const, error: PARTS_UNREADABLE };
        });
        if (this.gone) return;
        if (!r.ok) {
            this.say(r.error);
            this.button(this.clear().createDiv({ cls: 'ai-organiser-meeting-changes-buttons' }), this.t.partsTryAgain, () => void this.load());
            return;
        }
        this.view = r.value;
        this.draft.clear();
        for (const p of r.value.parts) this.draft.set(p.id, p.choice);
        this.focus = false;
        this.render();
    }

    /** The level a part is told at with the draft: a part without a short version is told in full. */
    private levelOf(p: ReconciledPart): PartChoice { return p.briefable ? (this.draft.get(p.id) ?? p.choice) : 'full'; }

    private render(): void {
        const view = this.view;
        const el = this.clear();
        if (!view) return;
        if (view.source === 'invalid') {
            this.say('meeting-parts-invalid');
            this.button(el.createDiv({ cls: 'ai-organiser-meeting-changes-buttons' }), this.t.partsStartOver, () => void this.startOver());
            return;
        }
        if (view.parts.length === 0) { el.createEl('p', { text: this.t.partsEmpty }); return; }
        if (this.focus) this.renderFocus(el, view.parts); else this.renderSwitches(el, view.parts);
    }

    private renderSwitches(el: HTMLElement, parts: readonly ReconciledPart[]): void {
        const t = this.t;
        const list = el.createDiv({ cls: `${CLS}-list` });
        parts.forEach((p, i) => {
            const row = list.createDiv({ cls: `${CLS}-row`, attr: { role: 'radiogroup' } });
            nameContainer(row, p.title);
            const head = row.createDiv({ cls: `${CLS}-head` });
            head.createSpan({ text: p.title, cls: `${CLS}-name` });
            head.createSpan({ text: timesOf(p), cls: `${CLS}-times` });
            const options = row.createDiv({ cls: `${CLS}-options` });
            for (const [choice, label] of [['full', t.partsFull], ['brief', t.partsBrief]] as const) {
                const id = `${CLS}-${i}-${choice}`;
                const option = options.createEl('label', { cls: `${CLS}-option`, attr: { for: id } });
                const radio = option.createEl('input', { attr: { type: 'radio', id, name: `${CLS}-${i}`, value: choice } });
                option.createSpan({ text: label });
                radio.checked = this.levelOf(p) === choice;
                radio.disabled = this.busy || (choice === 'brief' && !p.briefable);
                this.bodyCleanups.push(listen(radio, 'change', () => { if (radio.checked) this.draft.set(p.id, choice); }));
            }
            if (!p.briefable) row.createDiv({ cls: 'setting-item-description', text: t.partsNoShort });
        });
        const row = el.createDiv({ cls: 'ai-organiser-meeting-changes-buttons' });
        // One part can be brief, but there is nothing to focus on
        if (parts.length > 1) this.button(row, t.partsFocus, () => { this.focus = true; this.render(); }).disabled = this.busy;
        this.button(row, t.partsRemake, () => void this.apply()).disabled = this.busy;
    }

    private renderFocus(el: HTMLElement, parts: readonly ReconciledPart[]): void {
        const t = this.t;
        el.createEl('p', { cls: 'setting-item-description', text: t.partsFocusHint });
        const ticks = new Map<string, HTMLInputElement>();
        const list = el.createDiv({ cls: `${CLS}-list` });
        parts.forEach((p, i) => {
            const id = `${CLS}-focus-${i}`;
            const row = list.createDiv({ cls: `${CLS}-row` });
            const label = row.createEl('label', { cls: `${CLS}-option`, attr: { for: id } });
            const box = label.createEl('input', { attr: { type: 'checkbox', id } });
            label.createSpan({ text: `${p.title} (${timesOf(p)})` });
            box.checked = this.levelOf(p) === 'full';
            // A part without a short version stays full
            box.disabled = !p.briefable;
            if (!p.briefable) row.createDiv({ cls: 'setting-item-description', text: t.partsNoShort });
            ticks.set(p.id, box);
        });
        const row = el.createDiv({ cls: 'ai-organiser-meeting-changes-buttons' });
        this.button(row, t.partsUse, () => {
            for (const p of parts) if (p.briefable) this.draft.set(p.id, ticks.get(p.id)?.checked ? 'full' : 'brief');
            this.focus = false;
            this.render();
        });
        this.button(row, t.partsBack, () => { this.focus = false; this.render(); });
    }

    private async apply(): Promise<void> {
        const view = this.view;
        if (!view || this.busy || !this.ready()) return;
        this.busy = true;
        this.say(null);
        this.render();
        this.body.createDiv({ cls: 'setting-item-description', text: this.t.partsSaving, attr: { role: 'status' } });
        const saved = await this.offer.service.save(this.notePath, view, this.draft).catch((e: unknown) => {
            logger.warn('MeetingPipeline', 'Could not save the choices for the parts', e);
            return { ok: false as const, error: PARTS_SAVE_FAILED };
        });
        if (this.gone) return;
        this.busy = false;
        if (!saved.ok) { this.render(); this.say(saved.error); return; }
        if (!this.remake()) this.render();
    }

    private async startOver(): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        const done = await this.offer.service.startOver(this.notePath).catch((e: unknown) => {
            logger.warn('MeetingPipeline', 'Could not start the parts over', e);
            return { ok: false as const, error: PARTS_SAVE_FAILED };
        });
        if (this.gone) return;
        this.busy = false;
        if (!done.ok) { this.say(done.error); return; }
        await this.load();
    }
}
