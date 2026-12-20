import { App, Modal, Notice } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { earlierMeetingRows, linkEarlierMeetings, type EarlierRow } from '../../services/rhythm/earlierMeetings';
import { describeShortDay } from '../../services/rhythm/bringBackOn';
import { dropMeetingIndex } from '../../services/rhythm/personMeetings';
import { listen } from '../utils/domUtils';
import { logger } from '../../utils/logger';
import { plural } from '../../utils/plural';
import { titleWithoutDay } from '../../utils/dateInTitle';

/**
 * "Link earlier meetings": a list of meeting notes whose confirmed attendees have a note of their own and no link yet. Opens only when the
 * person asks (the command, or the question after a person's note was made); nothing is linked until the button is pressed, and each ticked
 * meeting is one edit. A box starts ticked only when the name is the note's own, in two words or more.
 */
export class LinkEarlierMeetingsModal extends Modal {
    private cleanups: Array<() => void> = [];
    private rows: EarlierRow[] = [];
    private ticked = new Set<number>();
    private busy = false;

    /** `only`: the path of one person's note, when the question came from making that note */
    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly only?: string) { super(app); }

    onOpen(): void {
        this.titleEl.setText(this.plugin.t.rhythm.linkEarlierTitle);
        const found = earlierMeetingRows(this.plugin, this.only);
        if (!found.ok) { this.contentEl.createEl('p', { text: formatGuidance(describeError(this.plugin.t, found.error)) }); return; }
        this.rows = found.value;
        this.rows.forEach((r, i) => { if (r.ticked) this.ticked.add(i); });
        this.draw();
    }

    onClose(): void {
        for (const c of this.cleanups.splice(0)) c();
        this.contentEl.empty();
    }

    private draw(): void {
        const t = this.plugin.t.rhythm;
        const el = this.contentEl;
        for (const c of this.cleanups.splice(0)) c();
        el.empty();
        if (this.rows.length === 0) { el.createEl('p', { text: t.linkEarlierNone }); return; }
        el.createEl('p', { text: t.linkEarlierIntro, cls: 'setting-item-description' });
        const list = el.createDiv({ cls: 'ai-organiser-link-earlier-list' });
        this.rows.forEach((r, i) => {
            const label = list.createEl('label', { cls: 'ai-organiser-link-earlier-row' });
            const box = label.createEl('input', { type: 'checkbox' });
            box.checked = this.ticked.has(i);
            this.cleanups.push(listen(box, 'change', () => { if (box.checked) this.ticked.add(i); else this.ticked.delete(i); this.footer(foot); }));
            label.createSpan({ text: `${r.day ? `${describeShortDay(r.day, Date.now())}: ` : ''}${titleWithoutDay(r.title, r.day)} — ${r.person.name}` });
        });
        const foot = el.createDiv({ cls: 'ai-organiser-modal-buttons' });
        this.footer(foot);
    }

    private footer(foot: HTMLElement): void {
        const t = this.plugin.t.rhythm;
        foot.empty();
        const go = foot.createEl('button', { cls: 'mod-cta', text: t.linkEarlierButton.replace('{n}', String(this.ticked.size)) });
        go.disabled = this.ticked.size === 0 || this.busy;
        this.cleanups.push(listen(go, 'click', () => { void this.link(); }));
        const cancel = foot.createEl('button', { text: this.plugin.t.modals.cancel });
        this.cleanups.push(listen(cancel, 'click', () => this.close()));
    }

    private async link(): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        const t = this.plugin.t.rhythm;
        try {
            const chosen = this.rows.filter((_, i) => this.ticked.has(i));
            const done = await linkEarlierMeetings(this.plugin, chosen);
            dropMeetingIndex(this.plugin);
            const protectedN = done.failed.filter((f) => /protected/.test(f.error)).length;
            const other = done.failed.length - protectedN;
            const lines = [t.linkEarlierDone.replace('{n}', String(done.linked))];
            if (protectedN > 0) lines.push(plural(t.linkEarlierFailedProtected, protectedN));
            if (other > 0) lines.push(plural(t.linkEarlierFailed, other));
            new Notice(lines.join(' '), 9000);
            this.close();
        } catch (e) {
            logger.error('Rhythm', 'Earlier meetings could not be linked', e);
            new Notice(formatGuidance(describeError(this.plugin.t, 'unknown')), 8000);
            this.busy = false;
        }
    }
}
