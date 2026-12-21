import { App, Modal, Notice } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { firstFailure, setLater } from '../../services/filing/laterNote';
import { bringBackNow } from '../../services/filing/laterFolder';
import { laterChoices } from '../../services/filing/laterDate';
import { describeDay, readLaterDay } from '../../services/rhythm/bringBackOn';
import { renderLaterChoices } from '../components/LaterChoices';
import { refreshProcessViews } from '../views/processRefresh';
import { listen } from '../utils/domUtils';
import { logger } from '../../utils/logger';

/**
 * "Bring back on…": choose the day a note comes back on the waiting page, or remove its date. The window knows a path and nothing else; the date
 * is read from the note when it opens, the choices are the shared component, and every write is `setLater` / `bringBack` (one frontmatter property,
 * through the write seam). Past days are refused there; a day years ahead is fine.
 */
export class BringBackModal extends Modal {
    private cleanups: Array<() => void> = [];
    private buttons: HTMLButtonElement[] = [];
    private busy = false;
    private closed = false;
    private status: HTMLElement | null = null;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly path: string) {
        super(app);
    }

    onOpen(): void {
        this.titleEl.setText(this.plugin.t.rhythm.windowTitle);
        void readLaterDay(this.plugin, this.path).then((r) => {
            // The window was closed while the note was being read: nothing is drawn (its controls would have no one to clean them up).
            if (this.closed) return;
            // A note that cannot be read is said so, never shown as one without a date.
            this.draw(r.ok ? r.value : null);
            if (!r.ok) this.say(formatGuidance(describeError(this.plugin.t, r.error)));
        });
    }

    onClose(): void {
        this.closed = true;
        for (const c of this.cleanups.splice(0)) c();
        this.buttons = [];
        this.contentEl.empty();
    }

    private button(parent: HTMLElement, label: string, onClick: () => void, cls = ''): HTMLButtonElement {
        const b = parent.createEl('button', { text: label, cls });
        this.cleanups.push(listen(b, 'click', () => { if (!this.busy) onClick(); }));
        this.buttons.push(b);
        return b;
    }

    private lock(on: boolean): void {
        this.busy = on;
        for (const b of this.buttons) b.disabled = on;
        this.status?.setText(on ? this.plugin.t.filing.working : '');
    }

    private draw(day: string | null): void {
        const t = this.plugin.t;
        const el = this.contentEl;
        el.empty();
        for (const c of this.cleanups.splice(0)) c();
        this.buttons = [];
        const now = Date.now();
        this.status = el.createDiv({ cls: 'setting-item-description', attr: { role: 'status', 'aria-live': 'polite' } });
        if (day) {
            el.createDiv({ text: t.rhythm.comesBack.replace('{date}', describeDay(day)), cls: 'ai-organiser-filing-title' });
            this.button(el.createDiv({ cls: 'ai-organiser-filing-row' }), t.rhythm.removeDate, () => { void this.remove(); });
        }
        const tomorrow = laterChoices(now).tomorrow;
        renderLaterChoices(el, {
            text: { later: t.filing.later, tomorrow: t.filing.laterTomorrow, nextWeek: t.filing.laterNextWeek, pick: t.filing.laterPick, pickLabel: t.filing.laterPickLabel, pickConfirm: t.filing.laterPickConfirm },
            choices: laterChoices(now),
            min: tomorrow,
            button: (parent, label, onClick, cls) => this.button(parent, label, onClick, cls),
            onPick: (picked) => { void this.set(picked); },
        });
    }

    private say(text: string): void { this.status?.setText(text); }

    private async set(day: string): Promise<void> {
        this.lock(true);
        try {
            const r = await setLater(this.plugin, this.path, day);
            if (!r.ok) { this.lock(false); this.say(formatGuidance(describeError(this.plugin.t, r.error))); return; }
            new Notice(this.plugin.t.rhythm.setNotice.replace('{date}', describeDay(day)), 6000);
            refreshProcessViews(this.app);
            this.close();
        } catch (e) {
            logger.error('Rhythm', 'The return date could not be set', e);
            this.lock(false);
            this.say(formatGuidance(describeError(this.plugin.t, 'filing-failed')));
        }
    }

    private async remove(): Promise<void> {
        this.lock(true);
        try {
            const r = await bringBackNow(this.plugin, [this.path]);
            const failed = firstFailure(r);
            if (failed !== null) { this.lock(false); this.say(formatGuidance(describeError(this.plugin.t, failed))); return; }
            new Notice(this.plugin.t.rhythm.removed, 6000);
            refreshProcessViews(this.app);
            this.close();
        } catch (e) {
            logger.error('Rhythm', 'The return date could not be removed', e);
            this.lock(false);
            this.say(formatGuidance(describeError(this.plugin.t, 'filing-failed')));
        }
    }
}
