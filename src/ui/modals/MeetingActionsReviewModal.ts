/**
 * Review meeting actions: one window across every meeting and voice note with actions to decide. Nothing is ticked for you, nothing
 * is sent without Send selected, and the ledger decides what is still on offer. Opened from a note, that meeting comes first and is the
 * only one unfolded.
 */
import { meetingActionsDestination } from '../../services/meetingPipeline/meetingDestination';
import { App, Modal, Notice } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { startsWithDate } from '../../utils/dateInTitle';
import { plural } from '../../utils/plural';
import { logger } from '../../utils/logger';
import { runSendApproved } from '../../commands/inboxSweepCommands';
import { ACTIONS_CHANGED, type MeetingActionsService, type Selection } from '../../services/meetingPipeline/meetingActionsService';
import type { ReviewMeeting, ReviewModel, ReviewRow, RowState } from '../../services/meetingPipeline/reviewModel';
import { plainLine } from '../../services/meetingPipeline/meetingNoteFormat';
import type { ActionKind } from '../../services/meetingPipeline/meetingActionsLedger';

export class MeetingActionsReviewModal extends Modal {
    private model: ReviewModel | null = null;
    private readonly ticked = new Set<string>();
    private readonly claimed = new Set<string>();
    private readonly waiting = new Set<string>();
    private error: string | null = null;
    private busy = false;
    /** Meetings the person folded or unfolded, kept when the window is drawn again */
    private readonly unfolded = new Map<string, boolean>();
    /** The meetings drawn now, with the part of their heading that counts ticks, so one ticked line updates its meeting without a redraw */
    private drawn: { m: ReviewMeeting; details: HTMLDetailsElement; ticks: HTMLElement }[] = [];

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly service: MeetingActionsService, private readonly focusPath?: string) {
        super(app);
    }

    onOpen(): void {
        this.modalEl.addClass('ai-organiser-meeting-review');
        this.setTitle(this.plugin.t.meetingPipeline.reviewTitle);
        void this.refresh();
    }

    onClose(): void { this.contentEl.empty(); }

    private async refresh(): Promise<void> {
        try {
            let res = await this.service.open();
            // Nobody has claimed review yet, so no other device can conflict: the first window to open on this one claims it, with no extra step.
            if (res.ok && this.service.reviewer() === 'none') { await this.service.claimReviewer(); res = await this.service.open(); }
            if (res.ok) { this.model = res.value; this.error = null; } else this.error = res.error;
        } catch (e) {
            // refresh() runs voided from onOpen: a throw must still end in a rendered, explained window.
            logger.warn('MeetingPipeline', 'Could not open the review', e);
            this.error = 'unknown';
        }
        this.render();
    }

    private stateLabel(state: RowState): string {
        const t = this.plugin.t.meetingPipeline;
        const map: Partial<Record<RowState, string>> = { queued: t.stateQueued, sent: t.stateSent, failed: t.stateFailed, unknown: t.stateUnknown, changed: t.stateChanged, quarantined: t.stateQuarantined, done: t.stateDone, 'other-person': t.stateOther, 'needs-id': t.needsIdLine };
        return map[state] ?? '';
    }

    private selections(): Selection[] {
        const out: Selection[] = [];
        for (const meeting of this.model?.meetings ?? []) {
            for (const row of meeting.rows) {
                if (!this.ticked.has(row.key)) continue;
                const kind: ActionKind = this.waiting.has(row.key) ? 'waiting_for' : 'next_action';
                out.push({ meeting, row, kind, claimed: this.claimed.has(row.key) });
            }
        }
        return out;
    }

    private render(): void {
        const t = this.plugin.t.meetingPipeline;
        this.contentEl.empty();
        this.drawn = [];
        this.footer = null;
        // Everything but the buttons scrolls; the buttons stay at the bottom of the window.
        const el = this.contentEl.createDiv({ cls: 'ai-organiser-meeting-scroll' });
        if (this.error) { el.createEl('p', { cls: 'ai-organiser-meeting-error', text: formatGuidance(describeError(this.plugin.t, this.error)) }); return; }
        if (!this.model) { el.createEl('p', { text: '…' }); return; }
        const reviewer = this.service.reviewer();
        el.createEl('p', { cls: 'setting-item-description', text: t.reviewIntro });
        if (reviewer !== 'this') {
            el.createEl('p', { cls: 'ai-organiser-meeting-warning', text: reviewer === 'none' ? t.reviewNoneYet : t.reviewOtherDevice });
            el.createEl('button', { text: t.reviewHere }).addEventListener('click', () => { void this.service.claimReviewer().then(() => this.refresh()); });
        }
        if (!this.service.canSend()) el.createEl('p', { cls: 'ai-organiser-meeting-warning', text: t.sendNeedsTasks });
        else {
            const dest = meetingActionsDestination(this.plugin.settings);
            el.createEl('p', { cls: 'setting-item-description', text: t.reviewSendingTo.replace('{list}', dest.title || this.plugin.t.meetingPipeline.listMain) });
        }
        if (this.model.meetings.length === 0) { el.createEl('p', { text: t.reviewEmpty }); return; }
        const here = this.model.meetings.filter((m) => m.notePath === this.focusPath);
        if (this.focusPath !== undefined && here.length === 0) el.createEl('p', { text: t.reviewNoneHere });
        [...here, ...this.model.meetings.filter((x) => x.notePath !== this.focusPath)].forEach((m, i) => this.renderMeeting(el, m, reviewer === 'this', i));
        this.renderFooter(this.contentEl, reviewer === 'this');
    }

    private renderMeeting(el: HTMLElement, m: ReviewMeeting, canAct: boolean, index: number): void {
        const t = this.plugin.t.meetingPipeline;
        const details = el.createEl('details', { cls: 'ai-organiser-meeting-group' });
        // One meeting is open at a time: the first (or the one asked for), and opening another folds the rest. Ticks are kept in this window, not in the folds.
        details.open = this.unfolded.get(m.notePath) ?? (this.focusPath === undefined || !this.model?.meetings.some((x) => x.notePath === this.focusPath) ? index === 0 : m.notePath === this.focusPath);
        details.addEventListener('toggle', () => {
            this.unfolded.set(m.notePath, details.open);
            if (!details.open) return;
            for (const other of this.drawn) if (other.details !== details && other.details.open) { other.details.open = false; this.unfolded.set(other.m.notePath, false); }
        });
        const summary = details.createEl('summary');
        summary.createSpan({ text: m.title });
        if (m.recorded && !startsWithDate(m.title, m.recorded)) summary.createSpan({ cls: 'ai-organiser-meeting-date', text: ` · ${m.recorded}` });
        summary.createSpan({ cls: 'ai-organiser-meeting-count', text: ` · ${t.reviewMeetingCount.replace('{count}', String(m.pending))}` });
        const ticks = summary.createSpan({ cls: 'ai-organiser-meeting-count ai-organiser-meeting-ticked' });
        this.drawn.push({ m, details, ticks });
        this.showTicks();
        const mine = m.rows.filter((r) => r.state === 'open' && (r.ownerKind === 'mine' || this.claimed.has(r.key)));
        if (canAct && mine.length > 0) {
            const all = details.createEl('label', { cls: 'ai-organiser-meeting-all' });
            const box = all.createEl('input', { type: 'checkbox' });
            box.checked = mine.every((r) => this.ticked.has(r.key));
            box.addEventListener('change', () => { for (const r of mine) { if (box.checked) this.ticked.add(r.key); else this.ticked.delete(r.key); } this.render(); });
            all.createSpan({ text: ` ${t.selectAllMine}` });
        }
        // A note whose actions could not be read says why, and what to do, instead of showing no rows
        if (m.blocked) details.createEl('p', { cls: 'ai-organiser-meeting-error', text: formatGuidance(describeError(this.plugin.t, m.blocked)) });
        const list = details.createEl('ul', { cls: 'ai-organiser-meeting-rows' });
        for (const row of m.rows) this.renderRow(list, m, row, canAct);
    }

    private renderRow(list: HTMLElement, m: ReviewMeeting, row: ReviewRow, canAct: boolean): void {
        const t = this.plugin.t.meetingPipeline;
        const li = list.createEl('li', { cls: `ai-organiser-meeting-row ai-organiser-meeting-row-${row.state}` });
        const claimable = canAct && row.state === 'open' && row.ownerKind === 'unassigned';
        // An unassigned line becomes tickable only once it is claimed; claiming and waiting-for never tick it for the person.
        const tickable = row.selectable && !(claimable && !this.claimed.has(row.key));
        if (canAct && tickable) {
            const box = li.createEl('input', { type: 'checkbox' });
            box.checked = this.ticked.has(row.key);
            box.addEventListener('change', () => { if (box.checked) this.ticked.add(row.key); else this.ticked.delete(row.key); this.renderFooterOnly(); });
        }
        // The tick box stands apart; the text, date, state and buttons are one body beside it, so what follows the text lines up under it.
        const body = li.createDiv({ cls: 'ai-organiser-meeting-body' });
        const text = body.createSpan({ cls: 'ai-organiser-meeting-text', text: row.line.text });
        if (row.line.due) body.createSpan({ cls: 'ai-organiser-meeting-due', text: ` (${row.line.due})` });
        // Whose it is stays to be read when it is tracked or was sent.
        const owner = row.ownerKind === 'other' ? plainLine(row.line.heading).trim() : '';
        if (owner !== '') body.createSpan({ cls: 'ai-organiser-meeting-state', text: ` · ${t.forOwner.replace('{name}', () => owner)}` });
        const label = row.state === 'other-person' && owner !== '' ? '' : this.stateLabel(row.state);
        if (label !== '') body.createSpan({ cls: 'ai-organiser-meeting-state', text: ` · ${label}` });
        if (row.inList) body.createSpan({ cls: 'ai-organiser-meeting-in-list', text: ` · ${(row.inList.tool === 'planner' ? t.inPlanner : t.inSharedList).replace('{task}', () => row.inList?.task ?? '')}` });
        if (row.code) body.createDiv({ cls: 'ai-organiser-meeting-error', text: formatGuidance(describeError(this.plugin.t, row.code)) });
        if (row.state === 'other-person') text.addClass('ai-organiser-meeting-muted');
        if (!canAct) return;
        const actions = body.createSpan({ cls: 'ai-organiser-meeting-row-actions' });
        const act = (label2: string, fn: () => void): void => { actions.createEl('button', { cls: 'clickable-icon', text: label2 }).addEventListener('click', fn); };
        if (claimable) {
            if (this.claimed.has(row.key)) actions.createSpan({ cls: 'ai-organiser-meeting-state', text: t.claimedLabel });
            else act(t.claimAction, () => { this.claimed.add(row.key); this.render(); });
        }
        if (row.state === 'other-person' && row.key !== '') act(t.trackWaiting, () => { this.waiting.add(row.key); row.selectable = true; row.state = 'open'; this.render(); });
        if (row.state === 'open' && this.waiting.has(row.key)) actions.createSpan({ cls: 'ai-organiser-meeting-state', text: t.waitingLabel });
        if (row.state === 'needs-id') act(t.giveId, () => { void this.service.giveId(m.notePath, row.line.text).then((r) => { if (!r.ok) new Notice(formatGuidance(describeError(this.plugin.t, r.error)), 8000); else new Notice(t.idStamped, 3000); return this.refresh(); }); });
        if (row.state === 'changed') {
            act(t.sendAsNew, () => { void this.run([{ meeting: m, row, kind: 'next_action' }], 'send'); });
            act(t.dismissChange, () => { void this.run([{ meeting: m, row }], 'dismiss'); });
        }
        if (row.state === 'quarantined') {
            act(t.notSentButton, () => { void this.run([{ meeting: m, row }], 'dismiss'); });
        }
        if (row.state === 'failed') act(t.sendAsNew, () => { void this.run([{ meeting: m, row, kind: 'next_action' }], 'send'); });
    }

    private footer: HTMLElement | null = null;

    /** Each meeting's own ticked count, shown when it has any (it may be folded while its ticks stay). */
    private showTicks(): void {
        const t = this.plugin.t.meetingPipeline;
        for (const d of this.drawn) {
            const n = d.m.rows.filter((r) => this.ticked.has(r.key)).length;
            d.ticks.setText(n > 0 ? ` · ${t.reviewTickedCount.replace('{count}', String(n))}` : '');
        }
    }

    private renderFooter(el: HTMLElement, canAct: boolean): void {
        this.footer = el.createDiv({ cls: 'ai-organiser-meeting-footer' });
        this.renderFooterOnly(canAct);
    }

    private renderFooterOnly(canAct = this.service.reviewer() === 'this'): void {
        if (!this.footer) return;
        const t = this.plugin.t.meetingPipeline;
        this.showTicks();
        this.footer.empty();
        const sel = this.selections();
        const send = this.footer.createEl('button', { cls: 'mod-cta', text: `${t.sendSelected} (${sel.length})` });
        send.disabled = !canAct || sel.length === 0 || !this.service.canSend() || this.busy;
        send.addEventListener('click', () => { void this.run(sel, 'send'); });
        const dismiss = this.footer.createEl('button', { text: t.dismissSelected });
        dismiss.disabled = !canAct || sel.length === 0 || this.busy;
        dismiss.addEventListener('click', () => { void this.run(sel, 'dismiss'); });
        const notMine = this.footer.createEl('button', { text: t.notMineSelected });
        notMine.disabled = !canAct || sel.length === 0 || this.busy || sel.some((s) => s.row.ownerKind === 'other');
        notMine.addEventListener('click', () => { void this.run(sel, 'not-mine'); });
    }

    private async run(sel: Selection[], what: 'send' | 'dismiss' | 'not-mine'): Promise<void> {
        const t = this.plugin.t.meetingPipeline;
        if (this.busy || sel.length === 0) return;
        // The choices stay, unless the actions moved to other people since this window read them: then it reads them again.
        const refused = (code: string): boolean => { new Notice(formatGuidance(describeError(this.plugin.t, code)), 9000); return code !== ACTIONS_CHANGED; };
        this.busy = true;
        try {
            if (what === 'send') {
                const res = await this.service.send(sel);
                if (!res.ok) { if (refused(res.error)) return; } else {
                    new Notice(plural(t.sentNotice, res.value.sent), 5000);
                    await runSendApproved(this.plugin);
                    await this.service.afterSend();
                }
            } else {
                const res = await this.service.settle(sel, what);
                if (!res.ok) { if (refused(res.error)) return; } else new Notice(plural(t.settledNotice, sel.length), 4000);
            }
            this.ticked.clear();
            this.claimed.clear();
            this.waiting.clear();
        } finally {
            this.busy = false;
        }
        await this.refresh();
    }
}
