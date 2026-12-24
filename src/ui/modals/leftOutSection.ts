/** "Found but not added" in the update window: each found action and decision with Add and Not needed, and one Add all. */
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import type { LeftOutOffer } from '../../services/meetingPipeline/leftOutActions';
import type { ShownItem } from '../../services/meetingPipeline/leftOut';
import { logger } from '../../utils/logger';
import { listen } from '../utils/domUtils';
import { plural } from '../../utils/plural';

const CLS = 'ai-organiser-left-out';

export class LeftOutSection {
    private readonly root: HTMLElement;
    private cleanups: Array<() => void> = [];
    private busy = false;
    private gone = false;

    constructor(parent: HTMLElement, private readonly plugin: AIOrganiserPlugin, private readonly offer: LeftOutOffer) {
        this.root = parent.createDiv({ cls: CLS });
        void this.refresh(null);
    }

    destroy(): void {
        this.gone = true;
        for (const c of this.cleanups.splice(0)) c();
    }

    private async refresh(problem: string | null): Promise<void> {
        const listed = await this.offer.list().catch((e: unknown) => { logger.warn('MeetingPipeline', 'Could not list what was left out', e); return { ok: false as const, error: 'meeting-left-out-unreadable' }; });
        // A list that cannot be read is said, never shown as nothing left out
        if (!this.gone) this.render(listed.ok ? listed.value : [], problem ?? (listed.ok ? null : listed.error));
    }

    private render(items: ShownItem[], problem: string | null): void {
        for (const c of this.cleanups.splice(0)) c();
        this.root.empty();
        const t = this.plugin.t.noteChanges;
        if (problem !== null) this.root.createEl('p', { cls: 'ai-organiser-plaud-error', text: formatGuidance(describeError(this.plugin.t, problem)), attr: { role: 'alert' } });
        if (items.length === 0) return;
        const head = this.root.createDiv({ cls: `${CLS}-head` });
        head.createEl('h4', { text: plural(t.leftOutTitle, items.length) });
        this.button(head, t.leftOutAddAll, () => this.run(() => this.offer.add(items.map((i) => i.id))));
        this.root.createEl('p', { cls: 'setting-item-description', text: t.leftOutHint });
        for (const item of items) {
            const row = this.root.createDiv({ cls: `${CLS}-row` });
            const what = row.createDiv({ cls: `${CLS}-what` });
            what.createDiv({ text: item.text });
            const facts = [item.kind === 'decision' ? t.leftOutDecision : item.person, item.due ? t.leftOutDue.replace('{due}', item.due) : ''].filter((x) => x !== '').join(' · ');
            if (facts !== '') what.createDiv({ cls: 'setting-item-description', text: facts });
            if (item.similar !== undefined) what.createDiv({ cls: 'setting-item-description', text: t.leftOutSimilar.replace('{line}', item.similar) });
            const buttons = row.createDiv({ cls: `${CLS}-buttons` });
            this.button(buttons, t.leftOutAdd, () => this.run(() => this.offer.add([item.id]))).setAttribute('aria-label', `${t.leftOutAdd}: ${item.text}`);
            this.button(buttons, t.leftOutNo, () => this.run(() => this.offer.decline([item.id]))).setAttribute('aria-label', `${t.leftOutNo}: ${item.text}`);
        }
    }

    private button(into: HTMLElement, text: string, click: () => void): HTMLButtonElement {
        const b = into.createEl('button', { text, attr: { type: 'button' } });
        this.cleanups.push(listen(b, 'click', click));
        return b;
    }

    /** One write at a time; a failure says why and keeps the rows */
    private run(step: () => Promise<{ ok: true } | { ok: false; error: string }>): void {
        if (this.busy) return;
        this.busy = true;
        for (const b of Array.from(this.root.querySelectorAll('button'))) b.disabled = true;
        void step()
            .catch((e: unknown) => { logger.warn('MeetingPipeline', 'Could not handle what was left out', e); return { ok: false as const, error: 'plaud-process-note-changed' }; })
            .then((done) => { this.busy = false; return this.gone ? undefined : this.refresh(done.ok ? null : done.error); });
    }
}
