import { App, ItemView, Notice, TFile, WorkspaceLeaf } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance, isGuidanceCode } from '../../core/friendlyErrors';
import { openHandbackReview } from '../../commands/aiWorkspaceCommands';
import { openMeetingNames } from '../modals/MeetingNamesModal';
import { PROCESS_GROUPS, type ProcessAction, type ProcessGroup, type ProcessItem } from '../../services/process/processProjection';
import { sliceRows, WAITING_PAGE_SIZE, type WaitingSnapshot } from '../../services/process/waitingModel';
import { PROCESS_VIEW_TYPE } from './processRefresh';
import { FileNoteModal } from '../modals/FileNoteModal';
import { startsWithDate } from '../../utils/dateInTitle';
import { nextToFile } from '../../services/filing/nextNote';
import { bringBack } from '../../services/filing/laterNote';
import { renderActionRow } from '../components/ActionRow';
import { listen } from '../utils/domUtils';
import { plural } from '../../utils/plural';
import { logger } from '../../utils/logger';

export { PROCESS_VIEW_TYPE };

/**
 * "What's waiting for me": one list of what waits, grouped, drawn from the waiting store's snapshot (the same one the status item
 * shows). The view keeps only what is its own: how many rows of each group are drawn. Opening it reads and draws; it starts no provider
 * call and no Google call, and never claims the reviewing computer.
 */
export class ProcessView extends ItemView {
    private cleanups: Array<() => void> = [];
    private unsubscribe: (() => void) | null = null;
    private closed = false;
    private snapshot: WaitingSnapshot | null = null;
    /** How many rows of each group are drawn; "Show more" raises it */
    private readonly limits = new Map<ProcessGroup, number>();

    constructor(leaf: WorkspaceLeaf, private readonly plugin: AIOrganiserPlugin) {
        super(leaf);
    }

    getViewType(): string { return PROCESS_VIEW_TYPE; }
    getDisplayText(): string { return this.plugin.t.process.title; }
    getIcon(): string { return 'list-todo'; }

    onOpen(): Promise<void> {
        this.contentEl.addClass('ai-organiser-process');
        const store = this.plugin.waitingStore;
        if (!store) { this.draw(null); return Promise.resolve(); }
        this.snapshot = store.snapshot();
        this.draw(this.snapshot);
        this.unsubscribe = store.subscribe((s) => { this.snapshot = s; if (!this.closed) this.draw(s); });
        // Opening the page reads now, not after the coalescing delay.
        store.request({ immediate: true });
        return Promise.resolve();
    }

    onClose(): Promise<void> {
        this.closed = true;
        this.unsubscribe?.();
        this.unsubscribe = null;
        this.release();
        return Promise.resolve();
    }

    private release(): void {
        for (const c of this.cleanups.splice(0)) c();
    }

    /** Read again now (used when something this view lists has just changed elsewhere). */
    refresh(): void {
        this.plugin.waitingStore?.request({ immediate: true });
    }

    private draw(snap: WaitingSnapshot | null, focusItem?: { group: ProcessGroup; from: number }): void {
        const t = this.plugin.t.process;
        // A snapshot that arrives while a button has the focus keeps it on the same row and button (read before the page is emptied).
        const focused = activeDocument.activeElement as HTMLElement | null;
        const held = focused && this.contentEl.contains(focused) ? focused.dataset?.waitingKey : undefined;
        this.release();
        const el = this.contentEl;
        el.empty();
        // The tab already shows the title; the heading here would say it twice.
        const head = el.createDiv({ cls: 'ai-organiser-process-head' });
        const refresh = head.createEl('button', { text: t.refresh });
        this.cleanups.push(listen(refresh, 'click', () => this.refresh()));

        if (!this.plugin.waitingStore) { el.createDiv({ text: t.nothingEnabled, cls: 'setting-item-description' }); return; }
        if (!snap) { el.createDiv({ text: t.looking, cls: 'setting-item-description', attr: { role: 'status' } }); return; }
        if (snap.groups.length === 0) { el.createDiv({ text: t.nothingEnabled, cls: 'setting-item-description' }); return; }
        if (snap.count === 0 && snap.complete) el.createDiv({ text: t.allClear, cls: 'setting-item-description' });
        if (snap.processing > 0) el.createDiv({ text: plural(t.processingLine, snap.processing), cls: 'setting-item-description ai-organiser-process-muted' });

        let focusTarget: HTMLElement | null = null;
        for (const group of PROCESS_GROUPS) {
            const found = snap.groups.find((g) => g.group === group);
            if (!found) continue;
            if (found.items.length === 0 && !found.error) continue;
            const total = group === 'recordings' ? snap.parts.recordings : found.items.length;
            el.createEl('h4', { text: `${t.groups[group]}${total > 0 && !found.error ? ` (${total})` : ''}` });
            if (found.error) {
                el.createDiv({ text: `${t.groupFailed} ${formatGuidance(describeError(this.plugin.t, found.error))}`, cls: 'setting-item-description ai-organiser-capture-warning' });
                continue;
            }
            const limit = this.limits.get(group) ?? WAITING_PAGE_SIZE;
            const { shown, more } = sliceRows(found.items, limit);
            const list = el.createEl('ul', { cls: 'ai-organiser-action-rows', attr: { 'aria-label': t.groups[group] } });
            shown.forEach((item, i) => {
                this.cleanups.push(this.row(list, item));
                list.lastElementChild?.querySelectorAll('button').forEach((b, bi) => { (b as HTMLElement).dataset.waitingKey = `${group}|${item.sourceId}|${bi}`; });
                if (held && !focusItem) { const again = list.lastElementChild?.querySelector(`button[data-waiting-key="${held.replace(/"/g, '')}"]`); if (again) focusTarget = again as HTMLElement; }
                if (focusItem?.group === group && i === focusItem.from) focusTarget = list.lastElementChild?.querySelector('button') ?? null;
            });
            if (more > 0) {
                const btn = el.createEl('button', { text: t.showMore.replace('{count}', String(Math.min(WAITING_PAGE_SIZE, more))), cls: 'ai-organiser-process-more' });
                this.cleanups.push(listen(btn, 'click', () => {
                    this.limits.set(group, limit + WAITING_PAGE_SIZE);
                    this.draw(this.snapshot, { group, from: limit });
                }));
            }
        }
        if (snap.setAside.length > 0) this.drawSetAside(el, snap);
        (focusTarget as HTMLElement | null)?.focus();
    }

    /** Notes set aside until a later day: one muted line with their dates, never counted, and a way to bring them back now. */
    private drawSetAside(el: HTMLElement, snap: WaitingSnapshot): void {
        const t = this.plugin.t.filing;
        const box = el.createDiv({ cls: 'ai-organiser-process-muted' });
        box.createDiv({ text: t.setAside.replace('{count}', String(snap.setAside.length)), cls: 'setting-item-description', attr: { role: 'status' } });
        const list = box.createEl('ul', { cls: 'ai-organiser-filing-aside' });
        for (const s of snap.setAside.slice(0, 20)) list.createEl('li', { text: startsWithDate(s.title, s.until) ? s.title : `${s.title} · ${s.until}`, cls: 'setting-item-description' });
        const btn = box.createEl('button', { text: t.bringBack });
        this.cleanups.push(listen(btn, 'click', () => {
            btn.disabled = true;
            void bringBack(this.plugin, snap.setAside.map((s) => s.path)).then((r) => { if (!r.ok) new Notice(formatGuidance(describeError(this.plugin.t, r.error)), 8000); }).finally(() => this.refresh());
        }));
    }

    private row(list: HTMLElement, item: ProcessItem): () => void {
        const t = this.plugin.t.process;
        const label: Record<ProcessAction, string> = { review: t.actions.review, retry: t.actions.retry, open: t.actions.open, name: t.actions.name, reviewActions: t.actions.reviewActions, choose: t.actions.choose, setup: t.actions.setup, file: t.actions.file };
        const detail = item.group === 'handbacks' && item.detail ? (item.detail === 'new' ? t.handbackNew : plural(t.handbackWaiting, Number(item.detail))) : item.detail;
        return renderActionRow(list, {
            title: item.title,
            ...(detail ? { detail } : {}),
            ...(item.heldReason ? { held: this.heldText(item.heldReason) } : {}),
            actions: item.actions.map((a) => ({ label: label[a], onClick: () => { void this.go(item, a); } })),
        });
    }

    private heldText(code: string): string {
        const t = this.plugin.t.process;
        if (code === 'handback-item-failed') return t.handbackFailed;
        // A guidance code says what to do; any other stable code is the export's own "the last attempt failed".
        return isGuidanceCode(code) ? formatGuidance(describeError(this.plugin.t, code)) : t.heldGeneric;
    }

    private async go(item: ProcessItem, action: ProcessAction): Promise<void> {
        const route = item.route;
        try {
            if (action === 'open' && item.path) { await this.openNote(item.path); return; }
            if (action === 'file' && item.path) { this.fileNote(item.path); return; }
            if (route.type === 'names') { openMeetingNames(this.plugin, route.meetingId); return; }
            if (route.type === 'command') { (this.app as App & { commands: { executeCommandById: (id: string) => void } }).commands.executeCommandById(`ai-organiser:${route.id}`); return; }
            if (route.type === 'recordings') { const m = await import('../../commands/plaudImportCommands'); await m.importPlaudMeetings(this.plugin); return; }
            if (route.type === 'plaud-setup') { const m = await import('../modals/PlaudSetupModal'); new m.PlaudSetupModal(this.app, this.plugin).open(); return; }
            if (route.type === 'meeting-review') { const m = await import('../../commands/plaudImportCommands'); m.reviewMeetingActions(this.plugin, route.path); return; }
            const file = this.app.vault.getAbstractFileByPath(route.path);
            if (!(file instanceof TFile)) { new Notice(this.plugin.t.process.noteMissing, 6000); return; }
            if (route.type === 'handback' && action !== 'open') { await openHandbackReview(this.plugin, file); return; }
            await this.app.workspace.getLeaf(false).openFile(file);
        } catch (e) {
            logger.error('Process', 'Could not open the row', e);
            new Notice(formatGuidance(describeError(this.plugin.t, 'unknown')), 8000);
        } finally {
            this.refresh();
        }
    }

    /** The filing window; after a filing the notice offers Next, which follows the page's whole list. */
    private fileNote(path: string): void {
        const next = (): void => {
            const target = nextToFile(this.snapshot?.groups ?? [], path);
            if (target) this.fileNote(target);
        };
        new FileNoteModal(this.app, this.plugin, path, { next }).open();
    }

    private async openNote(path: string): Promise<void> {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) { new Notice(this.plugin.t.process.noteMissing, 6000); return; }
        await this.app.workspace.getLeaf(false).openFile(file);
    }
}
