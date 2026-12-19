import { App, Modal, Notice, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { fileNote, undoMove, type FileRequest, type Receipt } from '../../services/filing/fileNote';
import { planFiling, type FilingPlan } from '../../services/filing/filingChoices';
import { planInputFor } from '../../services/filing/filingContext';
import { bringBack, setLater } from '../../services/filing/laterNote';
import { filingFoldersFor } from '../../services/inboxSweep/sweepFiling';
import { buildSnapshot } from '../../services/inboxSweep/noteSnapshot';
import { refreshProcessViews } from '../views/processRefresh';
import { startsWithDate } from '../../utils/dateInTitle';
import { listen } from '../utils/domUtils';
import { logger } from '../../utils/logger';

export interface FileNoteOptions {
    /** Opened from the waiting page: the notice offers Next */
    next?: () => void;
}

const MAX_LISTED = 8;
const leaf = (folder: string): string => folder.slice(folder.lastIndexOf('/') + 1) || folder;

/** Tell the person what was done, with Undo (and Next on the page). The notice stays long enough to use. */
function doneNotice(text: string, undo: (() => Promise<void>) | null, undoLabel: string, next: (() => void) | undefined, nextLabel: string): void {
    const doc = activeDocument;
    const frag = doc.createDocumentFragment();
    const line = doc.createElement('div');
    line.textContent = text;
    const row = doc.createElement('div');
    row.className = 'ai-organiser-filing-notice';
    frag.append(line, row);
    const notice = new Notice(frag, 12000);
    const button = (label: string, cls = ''): HTMLButtonElement => { const b = doc.createElement('button'); b.textContent = label; if (cls) b.className = cls; row.appendChild(b); return b; };
    if (undo) {
        const b = button(undoLabel);
        b.addEventListener('click', () => { b.disabled = true; void undo().finally(() => notice.hide()); });
    }
    if (next) {
        const b = button(nextLabel, 'mod-cta');
        b.addEventListener('click', () => { notice.hide(); next(); });
    }
}

/**
 * The filing window for one note: suggested folders with the reason, the archive, Later, Other folder, and Trash (only with no action
 * undecided, and only after asking). Every choice starts at once and the window is locked while it runs, so one window is one operation.
 */
export class FileNoteModal extends Modal {
    private cleanups: Array<() => void> = [];
    private busy = false;
    private plan: FilingPlan | null = null;
    private status: HTMLElement | null = null;
    private buttons: HTMLButtonElement[] = [];
    private path: string;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, path: string, private readonly opts: FileNoteOptions = {}) {
        super(app);
        this.path = path;
    }

    onOpen(): void {
        const file = this.app.vault.getAbstractFileByPath(this.path);
        const t = this.plugin.t.filing;
        this.titleEl.setText(t.windowTitle);
        if (!(file instanceof TFile)) { this.contentEl.createDiv({ text: formatGuidance(describeError(this.plugin.t, 'filing-gone')) }); return; }
        this.plan = planFiling(planInputFor(this.plugin, file));
        this.draw(file);
    }

    onClose(): void {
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

    private draw(file: TFile): void {
        const t = this.plugin.t.filing;
        const plan = this.plan!;
        const el = this.contentEl;
        el.empty();
        this.buttons = [];
        el.createDiv({ text: file.basename, cls: 'ai-organiser-filing-title' });
        this.status = el.createDiv({ cls: 'setting-item-description', attr: { role: 'status', 'aria-live': 'polite' } });
        if (plan.waitedSince && !startsWithDate(file.basename, plan.waitedSince)) el.createDiv({ text: t.waited.replace('{date}', plan.waitedSince), cls: 'setting-item-description' });
        if (plan.chooseFoldersHint) el.createDiv({ text: t.noFolders, cls: 'setting-item-description' });

        const archiveButton = (parent: HTMLElement): void => {
            if (plan.archive) this.button(parent, t.archive, () => { void this.moveTo(file, plan.archive!); }, plan.archiveFirst ? 'mod-cta' : '');
        };
        if (plan.archiveFirst) archiveButton(el.createDiv({ cls: 'ai-organiser-filing-row' }));

        if (plan.suggestions.length > 0) {
            el.createEl('h4', { text: t.suggestedHeading });
            const list = el.createEl('ul', { cls: 'ai-organiser-action-rows', attr: { 'aria-label': t.suggestedHeading } });
            for (const s of plan.suggestions) {
                const row = list.createEl('li', { cls: 'ai-organiser-action-row' });
                const text = row.createDiv({ cls: 'ai-organiser-action-row-text' });
                text.createDiv({ text: leaf(s.folder), cls: 'ai-organiser-action-row-title' });
                text.createDiv({ text: `${s.folder} · ${s.reason === 'project' ? t.reasonProject : s.reason === 'earlier' ? t.reasonEarlier : t.reasonTitle}`, cls: 'setting-item-description' });
                this.button(row.createDiv({ cls: 'ai-organiser-action-row-buttons' }), leaf(s.folder), () => { void this.moveTo(file, s.folder); }, 'mod-cta');
            }
        }

        const row = el.createDiv({ cls: 'ai-organiser-filing-row' });
        if (!plan.archiveFirst) archiveButton(row);
        const laterRow = el.createDiv({ cls: 'ai-organiser-filing-row' });
        laterRow.createSpan({ text: t.later });
        this.button(laterRow, t.laterTomorrow, () => { void this.later(file, plan.later.tomorrow); });
        this.button(laterRow, t.laterNextWeek, () => { void this.later(file, plan.later.nextWeek); });
        this.button(laterRow, t.laterPick, () => this.pickDate(file));

        this.folderSearch(file, el.createDiv({ cls: 'ai-organiser-filing-search' }));
        if (plan.chooseFoldersHint) this.button(el.createDiv({ cls: 'ai-organiser-filing-row' }), t.chooseFolders, () => { this.close(); (this.app as App & { setting?: { open(): void; openTabById(id: string): void } }).setting?.open(); });

        const danger = el.createDiv({ cls: 'ai-organiser-filing-row' });
        if (plan.trashOffered) this.button(danger, t.trash, () => { void this.askTrash(file); }, 'mod-warning');
        else danger.createDiv({ text: t.trashUndecided, cls: 'setting-item-description' });
    }

    private folderSearch(file: TFile, host: HTMLElement): void {
        const t = this.plugin.t.filing;
        host.createEl('h4', { text: t.otherFolder });
        const input = host.createEl('input', { type: 'text', attr: { placeholder: t.otherFolderPlaceholder, 'aria-label': t.otherFolder } });
        const list = host.createEl('ul', { cls: 'ai-organiser-action-rows' });
        const all = filingFoldersFor(this.plugin);
        const show = (): void => {
            list.empty();
            const q = input.value.trim().toLowerCase();
            const hits = (q === '' ? [] : all.filter((f) => f.toLowerCase().includes(q))).slice(0, MAX_LISTED);
            for (const folder of hits) {
                const li = list.createEl('li', { cls: 'ai-organiser-action-row' });
                li.createDiv({ text: folder, cls: 'ai-organiser-action-row-title' });
                this.button(li.createDiv({ cls: 'ai-organiser-action-row-buttons' }), t.otherFolder, () => { void this.moveTo(file, folder); });
            }
        };
        this.cleanups.push(listen(input, 'input', show));
    }

    private pickDate(file: TFile): void {
        const t = this.plugin.t.filing;
        const host = this.contentEl.createDiv({ cls: 'ai-organiser-filing-row' });
        host.createSpan({ text: t.laterPickLabel });
        const input = host.createEl('input', { type: 'date', attr: { 'aria-label': t.laterPickLabel } });
        this.button(host, t.laterPickConfirm, () => { if (input.value) void this.later(file, input.value); }, 'mod-cta');
        input.focus();
    }

    private async run<T>(job: () => Promise<{ ok: true; value: T } | { ok: false; error: string }>, success: (value: T) => void): Promise<void> {
        this.lock(true);
        try {
            const r = await job();
            if (r.ok) { success(r.value); return; }
            this.lock(false);
            this.status?.setText(formatGuidance(describeError(this.plugin.t, r.error)));
        } catch (e) {
            logger.error('Filing', 'The filing window failed', e);
            this.lock(false);
            this.status?.setText(formatGuidance(describeError(this.plugin.t, 'filing-failed')));
        }
    }

    private finish(): void {
        refreshProcessViews(this.app);
        this.close();
    }

    private async moveTo(file: TFile, folder: string): Promise<void> {
        const t = this.plugin.t.filing;
        const req: FileRequest = { path: file.path, to: { type: 'move', folder } };
        await this.run(() => fileNote(this.plugin, req), (filed) => {
            this.finish();
            if (filed.kind !== 'moved') return;
            const receipt: Receipt = filed.receipt;
            doneNotice(t.filedIn.replace('{folder}', folder), async () => {
                const u = await undoMove(this.plugin, receipt);
                new Notice(u.ok ? t.undone : formatGuidance(describeError(this.plugin.t, u.error)), 6000);
                refreshProcessViews(this.app);
            }, t.undo, this.opts.next, t.next);
        });
    }

    private async later(file: TFile, day: string): Promise<void> {
        const t = this.plugin.t.filing;
        await this.run(() => setLater(this.plugin, file.path, day), (before) => {
            this.finish();
            doneNotice(t.filedLater.replace('{date}', day), async () => {
                await bringBack(this.plugin, [file.path], before);
                new Notice(t.undone, 6000);
                refreshProcessViews(this.app);
            }, t.undo, this.opts.next, t.next);
        });
    }

    /** Asks first; the hash is taken when the question is shown and rechecked when the person says yes. */
    private async askTrash(file: TFile): Promise<void> {
        const t = this.plugin.t.filing;
        this.lock(true);
        let hash: string;
        try {
            hash = (await buildSnapshot(file.path, await this.app.vault.read(file), '')).contentHash;
        } catch {
            this.lock(false);
            this.status?.setText(formatGuidance(describeError(this.plugin.t, 'filing-failed')));
            return;
        }
        this.lock(false);
        const el = this.contentEl;
        el.empty();
        this.buttons = [];
        el.createDiv({ text: t.trashAsk, attr: { role: 'alert' } });
        this.status = el.createDiv({ cls: 'setting-item-description', attr: { role: 'status', 'aria-live': 'polite' } });
        const row = el.createDiv({ cls: 'ai-organiser-filing-row' });
        const confirm = this.button(row, t.trashConfirm, () => {
            void this.run(() => fileNote(this.plugin, { path: file.path, to: { type: 'trash', expectedHash: hash } }), () => {
                this.finish();
                new Notice(t.trashed, 8000);
                this.opts.next?.();
            });
        }, 'mod-warning');
        this.button(row, t.cancel, () => this.draw(file));
        confirm.focus();
    }
}
