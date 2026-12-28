/**
 * Review meeting actions: one window across every meeting and voice note with actions to decide. The person's own actions of the open
 * meeting come first and are ticked; the others are folded with their count. Nothing is sent without Send, Send never takes a tick that is
 * folded out of sight, and the ledger decides what is still on offer. Opened from a note, that meeting comes first and is the
 * only one unfolded.
 */
import { markJob } from '../components/jobNotice';
import { meetingActionsDestination } from '../../services/meetingPipeline/meetingDestination';
import { App, Modal, Notice } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance, isGuidanceCode } from '../../core/friendlyErrors';
import { drawDoneFold } from '../components/doneFold';
import { titleWithoutDay } from '../../utils/dateInTitle';
import { plural } from '../../utils/plural';
import { logger } from '../../utils/logger';
import { runSendApproved } from '../../commands/inboxSweepCommands';
import { ACTIONS_CHANGED, STATUS_CHANGED, type Dismissed, type MeetingActionsService, type Selection } from '../../services/meetingPipeline/meetingActionsService';
import { groupRows, openByOwner, type ReviewMeeting, type ReviewModel, type ReviewRow, type RowState } from '../../services/meetingPipeline/reviewModel';
import { plainLine } from '../../services/meetingPipeline/meetingNoteFormat';
import type { ActionKind } from '../../services/meetingPipeline/meetingActionsLedger';
import { RaiseHost, agendaOffersNext } from '../raiseHost';
import { MeetingChoices } from '../meetingChoices';
import { meetingRowChoice, presentOthers } from '../../services/rhythm/raiseChoices';
import { raiseMeetingAction, undoRaise } from '../../services/rhythm/raiseFlow';
import { agendaFactsFor, peopleForNames, type AgendaFacts } from '../../services/rhythm/agendaRows';
import { personIndex } from '../../services/rhythm/personNotes';
import { readLaterDay, describeShortDay } from '../../services/rhythm/bringBackOn';
import { setLater } from '../../services/filing/laterNote';
import { laterChoices, dayString } from '../../services/filing/laterDate';
import { tickReportItem } from '../../services/rhythm/reportItems';
import { renderPersonAgendaRow } from '../components/PersonAgendaRow';
import { normaliseName, type PersonEntry } from '../../services/rhythm/personNotes';
import { attendeeNames, linkAttendees } from '../../services/rhythm/attendeeLinks';
import { earlierMeetingRows } from '../../services/rhythm/earlierMeetings';
import { LinkEarlierMeetingsModal } from './LinkEarlierMeetingsModal';
import { ConfirmationModal } from './ConfirmationModal';
import { openExistingNote, openLinkedNote } from '../utils/openExistingNote';
import { openMeetingNames } from './MeetingNamesModal';
import { inInboxFolder, openFileNote } from '../../commands/filingCommands';
import { noteFilingOn } from '../../services/filing/filingGate';
import { noticeWithAction } from '../../utils/noticeUtils';

/** Meetings whose agendas are read together; the first batch is what opening waits for, the others follow */
const AGENDA_BATCH = 20;

export class MeetingActionsReviewModal extends Modal {
    private model: ReviewModel | null = null;
    private readonly ticked = new Set<string>();
    /** The ticks the window made itself for the unfolded meeting, the lines the person unticked, and each line's box */
    private readonly autoTicked = new Set<string>();
    private readonly declined = new Set<string>();
    private readonly boxes = new Map<string, HTMLInputElement>();
    private readonly waiting = new Set<string>();
    private error: string | null = null;
    private busy = false;
    /** Meetings the person folded or unfolded, kept when the window is drawn again */
    private readonly unfolded = new Map<string, boolean>();
    /** The same for the groups inside a meeting, by note path and owner */
    private readonly groupsOpen = new Map<string, boolean>();
    /** Meetings opened by {@link showHidden}: that folds no other meeting and ticks nothing */
    private readonly opening = new Set<HTMLDetailsElement>();
    private status: HTMLElement | null = null;
    /** The meetings drawn now, with the part of their heading that counts ticks, so one ticked line updates its meeting without a redraw */
    private drawn: { m: ReviewMeeting; details: HTMLDetailsElement; ticks: HTMLElement; all?: { box: HTMLInputElement; keys: string[] }; folds: { owner: ReviewRow['ownerKind']; ticks: HTMLElement }[] }[] = [];

    /** "Raise with…": the window's id, the picker and the raised rows. Nothing exists while the rhythm is off or no people folder is set. */
    private readonly raise: RaiseHost;
    /** Meetings whose `reviewed` mark waits for this window to close */
    private readonly heldPaths = new Set<string>();
    /** Meetings the person said need no tracking, in this window, with what that dismissed: each can be undone until it closes. By note path. */
    private readonly cleared = new Map<string, Dismissed[]>();
    /** Where the keyboard goes for a meeting after it was cleared, or brought back */
    private readonly stands = new Map<string, HTMLElement>();
    /** The "Done" list at the bottom: closed until the person opens it */
    private doneOpen: boolean | null = null;
    /** The agenda of the people at each meeting, read after the window is drawn */
    private agendas = new Map<string, Array<AgendaFacts & { offerNext: boolean }>>();
    private closed = false;
    /** This device is not connected to the person's Google script: nothing can be sent from it */
    private noSecret = false;
    /** Meetings, by note path, in which someone who speaks has no name yet: an owner there may be wrong, so nothing is ticked beforehand */
    private unnamed = new Set<string>();
    private refreshRun = 0;
    private agendaRun = 0;

    /** "Someday" and "Project…": the marks on rows, held until Send. */
    private readonly choices: MeetingChoices;
    private leaving = false;
    private dropped = false;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly service: MeetingActionsService, private readonly focusPath?: string) {
        super(app);
        this.choices = new MeetingChoices({
            app, plugin,
            tickState: (key) => ({ ticked: this.ticked.has(key), auto: this.autoTicked.has(key), declined: this.declined.has(key) }),
            tickFor: (key) => this.tick(key, true),
            restoreTick: (key, s) => {
                for (const [set, on] of [[this.ticked, s.ticked], [this.autoTicked, s.auto], [this.declined, s.declined]] as const) { if (on) set.add(key); else set.delete(key); }
            },
            redraw: () => this.render(),
        });
        this.raise = new RaiseHost(plugin, () => { void this.refresh(); }, () => { void this.readAgendas(); });
    }

    onOpen(): void {
        this.modalEl.addClass('ai-organiser-meeting-review');
        this.setTitle(this.plugin.t.meetingPipeline.reviewTitle);
        markJob(this.titleEl, 'reviewActions');
        void this.refresh();
    }

    /** Typed steps would be lost: asked once before the window closes with a project chosen and not sent. */
    close(): void {
        if (this.leaving || !this.choices.hasProject()) { super.close(); return; }
        const t = this.plugin.t.meetingPipeline;
        new ConfirmationModal(this.app, t.choiceLeaveTitle, t.choiceLeaveText, () => { this.leaving = true; super.close(); }, this.plugin, { confirm: t.choiceLeaveYes, cancel: t.choiceLeaveNo }).open();
    }

    onClose(): void {
        this.closed = true;
        this.contentEl.empty();
        // Its raises are final now; only then may a meeting with a raised row be marked reviewed.
        const paths = [...this.heldPaths];
        void this.raise.close().then(() => (paths.length > 0 ? this.service.releaseReviewed(paths) : undefined)).catch((e: unknown) => logger.warn('MeetingPipeline', 'Could not release the review mark', e));
    }

    private async refresh(): Promise<void> {
        // The newest read is drawn; an older one that finishes later, or one after the window closed, is dropped.
        const run = ++this.refreshRun;
        const old = (): boolean => run !== this.refreshRun || this.closed;
        try {
            let res = await this.service.open();
            // Nobody has claimed review yet, so no other device can conflict: the first window to open on this one claims it, with no extra step.
            if (res.ok && this.service.reviewer() === 'none') { await this.service.claimReviewer(); res = await this.service.open(); }
            const noSecret = this.service.canSend() && !(await this.service.hasSecret());
            const names = this.plugin.plaudImport?.names;
            if (names) await names.lookForMissing();
            if (old()) return;
            this.unnamed = new Set(res.ok && names ? res.value.meetings.filter((m) => names.namesWaitFor(m.notePath)).map((m) => m.notePath) : []);
            this.noSecret = noSecret;
            if (res.ok) {
                this.model = res.value; this.error = null;
                if (this.choices.reconcile(new Map(res.value.meetings.flatMap((x) => x.rows.map((r) => [r.key, r] as const))), true)) this.dropped = true;
            } else this.error = res.error;
        } catch (e) {
            if (old()) return;
            // refresh() runs voided from onOpen: a throw must still end in a rendered, explained window.
            logger.warn('MeetingPipeline', 'Could not open the review', e);
            this.error = 'unknown';
        }
        this.render();
        void this.readAgendas();
    }

    /**
     * Anna's agenda under the meeting she was at: one exact note, something to say. Read after the window is drawn, so opening it does not wait:
     * the first meetings at once, the rest in later batches. Each batch is put into the meetings already on screen; the window is never drawn
     * again for it, so an open picker, an unfolded meeting and the focus stay as they are.
     */
    private present(m: ReviewMeeting): string[] {
        if (!m.meetingId) return [];
        // On a phone, where nothing is imported, the note itself says who was there
        return this.plugin.plaudImport?.names.presentNames(m.meetingId) ?? attendeeNames(this.plugin, m.notePath);
    }

    private async readAgendas(): Promise<void> {
        if (!this.raise.available() || !this.model) return;
        // The newest read wins: an older one that finishes later is dropped.
        const run = ++this.agendaRun;
        try {
            const index = personIndex(this.plugin);
            if (!index.ok) return;
            const all = this.model.meetings;
            for (let from = 0; from < all.length; from += AGENDA_BATCH) {
                const slice = all.slice(from, from + AGENDA_BATCH);
                const found = new Map<string, Array<AgendaFacts & { offerNext: boolean }>>();
                for (const m of slice) {
                    const there = this.present(m);
                    const owners = m.rows.filter((r) => r.ownerKind === 'other').map((r) => plainLine(r.line.heading).trim());
                    const people = peopleForNames(index.value, presentOthers([...there, ...owners], this.plugin.settings.meetingMyNames));
                    if (people.length === 0) continue;
                    const facts = await agendaFactsFor(this.plugin, index.value, people, this.plugin.t.rhythm);
                    const today = dayString(new Date());
                    const withNext: Array<AgendaFacts & { offerNext: boolean }> = [];
                    for (const f of facts) { const d = await readLaterDay(this.plugin, f.path); withNext.push({ ...f, offerNext: d.ok && (d.value === null || d.value <= today) }); }
                    if (withNext.length > 0) found.set(m.notePath, withNext);
                }
                if (this.closed || run !== this.agendaRun) return;
                for (const m of slice) {
                    const now = found.get(m.notePath);
                    // Nothing changed for this meeting: its rows are left as they are, with whatever the person has opened in them.
                    if (JSON.stringify(now ?? null) === JSON.stringify(this.agendas.get(m.notePath) ?? null)) continue;
                    if (now) this.agendas.set(m.notePath, now); else this.agendas.delete(m.notePath);
                    this.redrawAgenda(m.notePath);
                }
            }
        } catch (e) {
            logger.warn('MeetingPipeline', 'Could not read the agendas', e);
        }
    }

    /** One meeting's agenda rows put in again, in the meeting as it is drawn; a meeting that is not drawn takes them when it is. */
    private redrawAgenda(notePath: string): void {
        const shown = this.drawn.find((d) => d.m.notePath === notePath);
        if (!shown) return;
        for (const child of Array.from(shown.details.children)) if (child.classList.contains('ai-organiser-person-agenda')) child.remove();
        for (const facts of this.agendas.get(notePath) ?? []) this.renderAgenda(shown.details, facts);
    }

    private stateLabel(state: RowState, unsent?: true): string {
        const t = this.plugin.t.meetingPipeline;
        const map: Partial<Record<RowState, string>> = { queued: t.stateQueued, sent: t.stateSent, failed: t.stateFailed, unknown: t.stateUnknown, changed: unsent ? t.stateChangedDecided : t.stateChanged, quarantined: t.stateQuarantined, done: t.stateDone, 'other-person': t.stateOther, 'needs-id': t.needsIdLine };
        return map[state] ?? '';
    }

    /** The person's own tick or untick, which the window never undoes */
    private tick(key: string, on: boolean): void {
        this.status?.setText('');
        this.autoTicked.delete(key);
        if (on) { this.ticked.add(key); this.declined.delete(key); } else { this.ticked.delete(key); this.declined.add(key); }
    }

    /**
     * An unfolded meeting has the person's own open actions ticked, unless they unticked one; folding takes back the ticks the window
     * made, because Send takes every tick. True when a tick changed.
     */
    private autoTick(m: ReviewMeeting, open: boolean): boolean {
        let changed = false;
        for (const r of m.rows) {
            const add = open && !this.unnamed.has(m.notePath) && r.ownerKind === 'mine' && r.state === 'open' && r.selectable && r.key !== '' && !this.ticked.has(r.key) && !this.declined.has(r.key);
            const remove = (!open || this.unnamed.has(m.notePath)) && this.autoTicked.has(r.key);
            if (!add && !remove) continue;
            if (add) { this.ticked.add(r.key); this.autoTicked.add(r.key); } else { this.ticked.delete(r.key); this.autoTicked.delete(r.key); }
            const box = this.boxes.get(r.key);
            if (box) box.checked = add;
            changed = true;
        }
        return changed;
    }

    private maySend(): boolean { return this.service.canSend() && !this.noSecret; }

    private selections(): Selection[] {
        const out: Selection[] = [];
        for (const meeting of this.model?.meetings ?? []) {
            for (const row of meeting.rows) {
                // A line without a tick box on screen is not something the person can see is selected
                if (!this.ticked.has(row.key) || !this.boxes.has(row.key)) continue;
                const kind: ActionKind = this.waiting.has(row.key) ? 'waiting_for' : 'next_action';
                out.push({ meeting, row, kind, ...this.choices.selectionPart(row.key) });
            }
        }
        return out;
    }

    private render(): void {
        const t = this.plugin.t.meetingPipeline;
        // Drawn again where the person was reading
        const top = this.contentEl.querySelector('.ai-organiser-meeting-scroll')?.scrollTop ?? 0;
        this.contentEl.empty();
        this.raise.reset();
        this.drawn = [];
        this.stands.clear();
        this.boxes.clear();
        this.opening.clear();
        this.footer = null;
        this.status = null;
        // Everything but the buttons scrolls; the buttons stay at the bottom of the window.
        const el = this.contentEl.createDiv({ cls: 'ai-organiser-meeting-scroll' });
        if (this.error) { el.createEl('p', { cls: 'ai-organiser-meeting-error', text: formatGuidance(describeError(this.plugin.t, this.error)) }); return; }
        if (!this.model) { el.createEl('p', { text: '…' }); return; }
        const reviewer = this.service.reviewer();
        if (reviewer !== 'this') {
            el.createEl('p', { cls: 'ai-organiser-meeting-warning', text: reviewer === 'none' ? t.reviewNoneYet : t.reviewOtherDevice });
            el.createEl('button', { text: t.reviewHere }).addEventListener('click', () => { void this.service.claimReviewer().then(() => this.refresh()); });
        }
        if (!this.service.canSend()) el.createEl('p', { cls: 'ai-organiser-meeting-warning', text: t.sendNeedsTasks });
        const warn = (text: string): void => { el.createEl('p', { cls: 'ai-organiser-meeting-warning', text }); };
        if (this.noSecret) warn(formatGuidance(describeError(this.plugin.t, 'tasks-no-secret')));
        if (reviewer === 'this' && this.service.files.unreadable > 0) warn(t.reviewFilesUnreadable);
        if (reviewer === 'this' && this.service.files.unshared !== null) warn(formatGuidance(describeError(this.plugin.t, this.service.files.unshared)));
        const toReview = this.model.meetings.filter((m) => !m.done);
        const done = this.model.meetings.filter((m) => m.done);
        const focus = this.model.meetings.find((m) => m.notePath === this.focusPath);
        if (this.focusPath !== undefined && !focus) el.createEl('p', { text: t.reviewNoneHere });
        if (toReview.length === 0) el.createEl('p', { text: t.reviewEmpty });
        else el.createEl('h4', { cls: 'ai-organiser-meeting-heading', text: t.toReviewHeading.replace('{count}', String(toReview.length)) });
        // Asked for and already done: shown where it is. One the person just cleared stays folded away.
        const showDone = focus?.done === true && !this.cleared.has(focus.notePath);
        const first = focus && !focus.done ? focus.notePath : toReview[0]?.notePath;
        const inOrder = (list: ReviewMeeting[]): ReviewMeeting[] => [...list.filter((m) => m === focus), ...list.filter((m) => m !== focus)];
        // One just cleared leaves a line where it stood, with its Undo
        for (const m of inOrder(this.model.meetings.filter((m) => !m.done || this.cleared.has(m.notePath)))) {
            if (m.done) this.renderCleared(el, m, reviewer === 'this');
            else this.renderMeeting(el, m, reviewer === 'this', m.notePath === first);
        }
        if (done.length > 0) {
            const fold = drawDoneFold(el, this.plugin.t, done.length, this.doneOpen ?? showDone, (open) => { this.doneOpen = open; });
            for (const m of inOrder(done)) this.renderMeeting(fold, m, reviewer === 'this', showDone && m === focus);
        }
        // Nothing to review and nothing marked for tracking: no buttons to explain or press
        if (toReview.length > 0 || this.waiting.size > 0) {
            if (reviewer === 'this') this.renderChoices(this.contentEl);
            this.renderFooter(this.contentEl, reviewer === 'this');
        }
        el.scrollTop = top;
        if (this.dropped) { this.dropped = false; (this.status as HTMLElement | null)?.setText(t.choiceDropped); }
    }

    /** A meeting cleared in this window: it counts as done, and Undo stays where the person was. */
    private renderCleared(el: HTMLElement, m: ReviewMeeting, canAct: boolean): void {
        const t = this.plugin.t.meetingPipeline;
        const line = el.createDiv({ cls: 'ai-organiser-meeting-cleared' });
        line.createSpan({ cls: 'ai-organiser-meeting-title', text: titleWithoutDay(m.title, m.recorded) });
        line.createSpan({ cls: 'ai-organiser-meeting-count', text: t.movedToDone });
        const cleared = this.cleared.get(m.notePath);
        if (!canAct || !cleared) return;
        const undo = line.createEl('button', { cls: 'clickable-icon ai-organiser-meeting-undo', text: t.clearedUndo });
        undo.addEventListener('click', () => { void this.undoCleared(m.notePath, cleared); });
        this.stands.set(m.notePath, undo);
    }

    /** One line for each button at the bottom, so nobody has to guess what it does */
    private renderChoices(el: HTMLElement): void {
        const t = this.plugin.t.meetingPipeline;
        const box = el.createDiv({ cls: 'ai-organiser-meeting-legend setting-item-description' });
        const line = (word: string, says: string, id: string): void => {
            const p = box.createEl('p', { attr: { id: `ai-organiser-meeting-says-${id}` } });
            p.createEl('strong', { text: word });
            p.createSpan({ text: `: ${says}` });
        };
        if (this.maySend()) line(t.sendWord, t.sendSays.replace('{list}', () => meetingActionsDestination(this.plugin.settings).title || t.listMain), 'send');
        line(t.notMineSelected, t.notMineSays, 'not-mine');
        line(t.dismissSelected, t.dismissSays, 'dismiss');
    }

    private renderMeeting(el: HTMLElement, m: ReviewMeeting, canAct: boolean, openByDefault: boolean): void {
        const t = this.plugin.t.meetingPipeline;
        const details = el.createEl('details', { cls: 'ai-organiser-meeting-group' });
        // One meeting is open at a time: the first (or the one asked for), and opening another folds the rest. Ticks are kept in this window, not in the folds.
        details.open = this.unfolded.get(m.notePath) ?? openByDefault;
        // A meeting drawn folded takes back the ticks the window made: a redraw folds it with no toggle to do so
        if (canAct) this.autoTick(m, details.open);
        details.addEventListener('toggle', () => {
            this.unfolded.set(m.notePath, details.open);
            if (this.opening.delete(details)) return;
            if (canAct && this.autoTick(m, details.open)) this.renderFooterOnly();
            if (!details.open) return;
            for (const other of this.drawn) if (other.details !== details && other.details.open) { other.details.open = false; this.unfolded.set(other.m.notePath, false); }
        });
        const summary = details.createEl('summary', { cls: 'ai-organiser-meeting-line' });
        // The day in its own column, so titles and counts line up; a title that begins with that day does not say it twice
        summary.createSpan({ cls: 'ai-organiser-meeting-date', text: m.recorded ? describeShortDay(m.recorded, Date.now()) : '' });
        const head = summary.createSpan({ cls: 'ai-organiser-meeting-head' });
        head.createSpan({ cls: 'ai-organiser-meeting-title', text: titleWithoutDay(m.title, m.recorded) });
        const cleared = this.cleared.get(m.notePath);
        const counts = head.createSpan({ cls: 'ai-organiser-meeting-count' });
        if (!m.done) this.drawCounts(counts, m);
        const ticks = counts.createSpan({ cls: 'ai-organiser-meeting-ticked' });
        this.drawn.push({ m, details, ticks, folds: [] });
        // What waits for a decision here, another person's tracked action left out
        const open = m.rows.filter((r) => r.state === 'open' && r.ownerKind !== 'other');
        const bar = details.createDiv({ cls: 'ai-organiser-meeting-all' });
        if (canAct && open.length > 0) {
            // The person's own; a line with no owner is ticked by hand, unless the meeting has nothing of theirs
            const own = open.filter((r) => r.ownerKind === 'mine');
            const whole = own.length > 0 ? own : open;
            const all = bar.createEl('label');
            const box = all.createEl('input', { type: 'checkbox' });
            box.addEventListener('change', () => { for (const r of whole) this.tick(r.key, box.checked); this.render(); });
            // The heading already says how many: the box says "All", and its full wording is for the tooltip and a screen reader
            box.setAttribute('aria-label', (own.length > 0 ? t.tickAllYours : t.tickAll).replace('{count}', String(whole.length)));
            all.createSpan({ text: ` ${t.tickAllShort}` });
            this.drawn[this.drawn.length - 1].all = { box, keys: whole.map((r) => r.key) };
        }
        if (canAct && (open.length > 0 || m.unchosen)) {
            // What it does is on the button's tooltip: it moves the meeting to Done in front of the person, with Undo
            const clear = bar.createEl('button', { text: t.nothingToTrack, attr: { 'aria-label': `${t.nothingToTrack}. ${t.nothingToTrackHint}` } });
            clear.addEventListener('click', () => { void this.clearMeeting(m, open); });
            this.stands.set(m.notePath, clear);
        }
        // A meeting that still has something to decide keeps its Undo inside; a cleared one has it on its line above
        if (canAct && cleared && !m.done) {
            const undo = bar.createEl('button', { cls: 'clickable-icon ai-organiser-meeting-undo', text: t.clearedUndo });
            undo.addEventListener('click', (e) => { e.preventDefault(); void this.undoCleared(m.notePath, cleared); });
            this.stands.set(m.notePath, undo);
        }
        bar.createEl('button', { cls: 'clickable-icon', text: t.openNote }).addEventListener('click', () => {
            void openExistingNote(this.app, m.notePath, this.plugin.t.process.noteMissing).then((opened) => { if (opened) this.close(); });
        });
        // A note whose actions could not be read says why, and what to do, instead of showing no rows
        if (m.blocked) details.createEl('p', { cls: 'ai-organiser-meeting-error', text: m.blocked === 'meeting-note-layout-unclear' ? t.noteUnclear : formatGuidance(describeError(this.plugin.t, m.blocked)) });
        const meetingId = m.meetingId;
        if (canAct && meetingId && this.unnamed.has(m.notePath) && m.rows.some((r) => r.state === 'open')) {
            const line = details.createDiv({ cls: 'ai-organiser-meeting-names-first' });
            line.createSpan({ text: t.namesFirst });
            const nameButton = line.createEl('button', { cls: 'mod-cta', text: this.plugin.t.meetingNames.missingName });
            markJob(nameButton, 'nameSpeakers');
            nameButton.addEventListener('click', () => {
                // The names window offers the way back here. With a project chosen and not sent, this window stays under it.
                if (!this.choices.hasProject()) this.close();
                openMeetingNames(this.plugin, meetingId);
            });
        }
        const groups = groupRows(m.rows);
        // Folded only below something that is the person's: a meeting without that has nothing to put first.
        const own = groups[0]?.owner === 'mine';
        if (own && groups.length > 1) details.createEl('h5', { cls: 'ai-organiser-meeting-group-title', text: t.groupYours });
        const list = details.createEl('ul', { cls: 'ai-organiser-meeting-rows' });
        for (const g of groups) {
            const into = own && g.owner !== 'mine' ? this.renderFold(details, m, g.owner) : list;
            for (const row of g.rows) this.renderRow(into, m, row, canAct);
        }
        this.showTicks();
        // Raised rows whose action is no longer in the list (it was decided for the agenda) stay, so Undo is there until the window closes.
        for (const [key, e] of this.raise.entries) {
            if (e.raised.how.kind !== 'meeting' || e.raised.how.sel.meeting.notePath !== m.notePath || m.rows.some((r) => r.key === key)) continue;
            this.renderRaisedItem(list, key, e.raised.how.sel.row.line.text);
        }
        for (const facts of this.agendas.get(m.notePath) ?? []) this.renderAgenda(details, facts);
    }

    /** Whose the open actions are, then why it needs the person when an action did not go as meant: readable with the meeting folded */
    private drawCounts(counts: HTMLElement, m: ReviewMeeting): void {
        const t = this.plugin.t.meetingPipeline;
        const n = openByOwner(m.rows);
        const rows = (...states: RowState[]): number => m.rows.filter((r) => states.includes(r.state)).length;
        const of = (list: ReadonlyArray<readonly [number, string]>): string => list.flatMap(([count, text]) => (count > 0 ? [text.replace('{count}', String(count))] : [])).join(' · ');
        const whose = of([[n.mine, t.countYou], [n.other, t.countOthers], [n.unassigned, t.countNoOwner]]);
        const wrong = m.blocked ? t.countUnreadable : of([[rows('failed'), t.countNotSent], [rows('unknown', 'changed', 'quarantined', 'needs-id'), t.countToCheck]]);
        if (whose !== '') counts.createSpan({ text: whose });
        if (wrong !== '') counts.createSpan({ cls: 'ai-organiser-meeting-problem', text: whose === '' ? wrong : ` · ${wrong}` });
    }

    /** The folded list of one owner group, with how many of it are ticked */
    private renderFold(details: HTMLElement, m: ReviewMeeting, owner: ReviewRow['ownerKind']): HTMLElement {
        const t = this.plugin.t.meetingPipeline;
        const key = `${m.notePath}\n${owner}`;
        const fold = details.createEl('details', { cls: 'ai-organiser-meeting-fold' });
        fold.open = this.groupsOpen.get(key) ?? false;
        fold.addEventListener('toggle', () => { this.groupsOpen.set(key, fold.open); });
        const summary = fold.createEl('summary');
        summary.createSpan({ text: owner === 'other' ? t.groupOthers : t.groupNoOwner });
        const ticks = summary.createSpan({ cls: 'ai-organiser-meeting-count ai-organiser-meeting-ticked' });
        this.drawn[this.drawn.length - 1].folds.push({ owner, ticks });
        return fold.createEl('ul', { cls: 'ai-organiser-meeting-rows' });
    }

    /** A person's note was made or an alias ticked from a meeting's window: link them in this meeting (when they were there), then ask about earlier ones. */
    private async afterPersonNote(notePath: string, personPath: string, name: string, there: readonly string[]): Promise<void> {
        try {
            if (!there.some((n) => n.trim().toLowerCase() === name.trim().toLowerCase())) return;
            // The person is known here already: the cache may not show the new note or alias yet.
            const base = personPath.slice(personPath.lastIndexOf('/') + 1).replace(/\.md$/i, '');
            const entry: PersonEntry = { path: personPath, name: base, aliases: [name], folder: personPath.includes('/') ? personPath.slice(0, personPath.lastIndexOf('/')) : '' };
            const known = new Map([[normaliseName(name), entry]]);
            const linked = await linkAttendees(this.plugin, notePath, { add: [name], known }).catch((e: unknown) => { logger.warn('MeetingPipeline', 'The attendee link failed', e); return null; });
            if (linked === null) return;
            const rows = earlierMeetingRows(this.plugin, personPath, known);
            if (!rows.ok || rows.value.length === 0) return;
            const t = this.plugin.t.rhythm;
            new ConfirmationModal(this.app, t.linkEarlierTitle, t.linkEarlierAsk.replace('{name}', () => name), () => new LinkEarlierMeetingsModal(this.app, this.plugin, personPath).open(), this.plugin, { confirm: t.linkEarlierAskYes, cancel: t.linkEarlierAskNo }).open();
        } catch (e) {
            logger.warn('MeetingPipeline', 'The meeting could not be linked to the person', e);
        }
    }

    private renderRaisedItem(list: HTMLElement, key: string, text: string): void {
        const li = list.createEl('li', { cls: 'ai-organiser-meeting-row ai-organiser-meeting-row-raised' });
        const body = li.createDiv({ cls: 'ai-organiser-meeting-body' });
        body.createSpan({ cls: 'ai-organiser-meeting-text', text });
        this.raise.drawRaised(body, key, (raised) => undoRaise(this.plugin, this.service, raised), () => { void this.refresh(); });
    }

    private renderAgenda(host: HTMLElement, facts: AgendaFacts & { offerNext: boolean }): void {
        const r = this.plugin.t.rhythm;
        const f = this.plugin.t.filing;
        const now = Date.now();
        renderPersonAgendaRow(host, {
            text: facts.text, waiting: facts.waiting,
            labels: { open: r.agendaOpen, done: r.agendaDone, waitingFold: r.agendaWaitingFold, nextMeeting: r.agendaNextMeeting },
            onOpen: () => { void openExistingNote(this.app, facts.path, this.plugin.t.process.noteMissing, 'Agenda'); },
            onOpenSource: (source) => { void openLinkedNote(this.app, source, this.plugin.settings.sweepReportPath ?? '', this.plugin.t.process.noteMissing); },
            onDone: (item) => { void tickReportItem(this.plugin, item.id).then((res) => { new Notice(res.ok ? r.agendaDoneNotice : res.error === 'report-line-gone' ? r.agendaLineGone : formatGuidance(describeError(this.plugin.t, res.error)), 6000); return this.readAgendas(); }); },
            next: agendaOffersNext(facts.offerNext, this.raise.entries, facts.path) ? { later: { later: f.later, tomorrow: f.laterTomorrow, nextWeek: f.laterNextWeek, pick: f.laterPick, pickLabel: f.laterPickLabel, pickConfirm: f.laterPickConfirm }, choices: laterChoices(now), min: laterChoices(now).tomorrow, onPick: (day) => { void setLater(this.plugin, facts.path, day).then((res) => { if (!res.ok) new Notice(formatGuidance(describeError(this.plugin.t, res.error)), 8000); return this.readAgendas(); }); } } : null,
        });
    }

    /** "Nothing to track here": the person's open actions are dismissed in one write, and the meeting goes to Done. The lines in the note stay. */
    private async clearMeeting(m: ReviewMeeting, open: readonly ReviewRow[]): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        try {
            const done = open.length > 0 ? await this.service.dismissAll(open.map((row) => ({ meeting: m, row }))) : await this.service.setActionsStatus(m.notePath, 'reviewed');
            if (!done.ok) { new Notice(formatGuidance(describeError(this.plugin.t, done.error)), 9000); if (done.error !== ACTIONS_CHANGED && done.error !== STATUS_CHANGED) return; } else {
                this.cleared.set(m.notePath, [...(this.cleared.get(m.notePath) ?? []), ...(done.value ?? [])]);
                for (const r of m.rows) { this.ticked.delete(r.key); this.waiting.delete(r.key); this.choices.marks.delete(r.key); }
                // The next meeting opens by itself
                this.unfolded.clear();
            }
        } finally {
            this.busy = false;
        }
        await this.refresh();
        if (this.cleared.has(m.notePath)) this.stands.get(m.notePath)?.focus({ preventScroll: true });
        this.offerFiling([m.notePath]);
    }

    /** Names, then actions, then filing: a meeting with nothing left to decide, still in the inbox, is offered for filing. */
    private offerFiling(paths: readonly string[]): void {
        if (this.closed || !noteFilingOn(this.plugin.settings)) return;
        const path = paths.find((p) => this.model?.meetings.some((m) => m.notePath === p && m.done) && !this.unnamed.has(p) && inInboxFolder(this.plugin, p));
        if (path === undefined) return;
        noticeWithAction(this.plugin.t.meetingPipeline.reviewedFile, this.plugin.t.filing.fileButton, () => { this.close(); openFileNote(this.plugin, path); });
    }

    private async undoCleared(path: string, done: readonly Dismissed[]): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        try {
            const back = done.length > 0 ? await this.service.undoDismissed(done) : await this.service.setActionsStatus(path, 'pending');
            if (!back.ok) { new Notice(formatGuidance(describeError(this.plugin.t, back.error)), 9000); return; }
            this.cleared.delete(path);
            this.unfolded.clear();
            this.unfolded.set(path, true);
        } finally {
            this.busy = false;
        }
        await this.refresh();
        if (!this.cleared.has(path)) this.stands.get(path)?.focus({ preventScroll: true });
    }

    private renderRow(list: HTMLElement, m: ReviewMeeting, row: ReviewRow, canAct: boolean): void {
        const t = this.plugin.t.meetingPipeline;
        if (this.raise.entries.has(row.key)) { this.renderRaisedItem(list, row.key, row.line.text); return; }
        const li = list.createEl('li', { cls: `ai-organiser-meeting-row ai-organiser-meeting-row-${row.state}` });
        if (canAct && (row.selectable || this.choices.marks.has(row.key))) {
            const box = li.createEl('input', { type: 'checkbox' });
            box.checked = this.ticked.has(row.key);
            this.boxes.set(row.key, box);
            box.addEventListener('change', () => { this.tick(row.key, box.checked); this.renderFooterOnly(); });
        }
        // The tick box stands apart; the text, date, state and buttons are one body beside it, so what follows the text lines up under it.
        const body = li.createDiv({ cls: 'ai-organiser-meeting-body' });
        const text = body.createSpan({ cls: 'ai-organiser-meeting-text', text: row.line.text });
        if (row.line.due) body.createSpan({ cls: 'ai-organiser-meeting-due', text: ` (${describeShortDay(row.line.due, Date.now())})` });
        // Whose it is stays to be read when it is tracked or was sent.
        const owner = row.ownerKind === 'other' ? plainLine(row.line.heading).trim() : '';
        if (owner !== '') body.createSpan({ cls: 'ai-organiser-meeting-state', text: ` · ${t.forOwner.replace('{name}', () => owner)}` });
        const label = row.state === 'other-person' && owner !== '' ? '' : row.code === 'meeting-actions-sending-elsewhere' ? t.stateElsewhere : this.stateLabel(row.state, row.unsent);
        if (label !== '') body.createSpan({ cls: 'ai-organiser-meeting-state', text: ` · ${label}` });
        if (row.ownerKind === 'unassigned' && row.state === 'open' && !list.closest('.ai-organiser-meeting-fold')) body.createSpan({ cls: 'ai-organiser-meeting-state', text: ` · ${t.noOwner}` });
        if (row.inList) body.createSpan({ cls: 'ai-organiser-meeting-in-list', text: ` · ${(row.inList.tool === 'planner' ? t.inPlanner : t.inSharedList).replace('{task}', () => row.inList?.task ?? '')}` });
        // A failed row always says why, in words: a send with no reason, or one nothing is written for, is "Google Tasks did not take it"
        const why = row.state === 'failed' && !(row.code && isGuidanceCode(row.code)) ? 'export-failed' : row.code;
        if (why) body.createDiv({ cls: 'ai-organiser-meeting-error', text: formatGuidance(describeError(this.plugin.t, why)) });
        if (row.state === 'other-person') text.addClass('ai-organiser-meeting-muted');
        if (!canAct) return;
        const actions = body.createSpan({ cls: 'ai-organiser-meeting-row-actions' });
        const act = (label2: string, fn: () => void): void => { actions.createEl('button', { cls: 'clickable-icon', text: label2 }).addEventListener('click', fn); };
        if (row.state === 'other-person' && row.key !== '') act(t.trackWaiting, () => { this.waiting.add(row.key); row.selectable = true; row.state = 'open'; this.render(); });
        const marked = this.choices.marks.has(row.key);
        if (this.raise.available() && row.key !== '' && !marked && !this.waiting.has(row.key) && meetingRowChoice(row) === 'raise') {
            act(this.plugin.t.rhythm.raiseWith, () => { this.raise.picking.add(row.key); this.render(); });
        }
        if (row.state === 'open' && this.waiting.has(row.key)) actions.createSpan({ cls: 'ai-organiser-meeting-state', text: t.waitingLabel });
        if (row.state === 'needs-id') act(t.giveId, () => { void this.service.giveId(m.notePath, row.line.text).then((r) => { if (!r.ok) new Notice(formatGuidance(describeError(this.plugin.t, r.error)), 8000); else new Notice(t.idStamped, 3000); return this.refresh(); }); });
        if (row.state === 'changed') {
            if (this.maySend()) act(t.sendAsNew, () => { void this.run([{ meeting: m, row, kind: 'next_action', asNew: true }], 'send'); });
            act(t.dismissChange, () => { void this.run([{ meeting: m, row }], 'dismiss'); });
        }
        if (row.state === 'quarantined') {
            act(t.notSentButton, () => { void this.run([{ meeting: m, row }], 'dismiss'); });
        }
        if (row.state === 'failed') {
            // It exists in Google Tasks with other words or in another list: a second one only when asked for. Any other goes again under its own id.
            const exists = row.code === 'tasks-conflict';
            if (this.maySend()) act(exists ? t.sendAsNew : t.sendAgain, () => { void this.run([{ meeting: m, row, kind: 'next_action', ...(exists ? { asNew: true as const } : {}) }], 'send'); });
            if (exists) act(t.dismissSelected, () => { void this.run([{ meeting: m, row }], 'dismiss'); });
        }
        if (!this.waiting.has(row.key) && (marked || this.choices.offered(row, this.maySend()))) this.choices.draw(body, actions, m, row);
        if (this.raise.picking.has(row.key)) {
            const sel: Selection = { meeting: m, row };
            const there = this.present(m);
            this.raise.drawPicker(body, row.key, there, async (target) => {
                // The mark `reviewed` waits for this window to close, from the first raise on.
                if (!this.heldPaths.has(m.notePath)) { this.heldPaths.add(m.notePath); this.service.holdReviewed(m.notePath); }
                const done = await raiseMeetingAction(this.plugin, this.service, sel, { person: target, text: row.line.text, sourcePath: m.notePath, raiseId: row.key, windowId: this.raise.windowId });
                // Event 3: a note made for a person, or an alias ticked, links that person to this meeting only; then the earlier meetings are asked about.
                if (done.ok && ('newName' in target || target.alias !== undefined)) void this.afterPersonNote(m.notePath, done.value.path, 'newName' in target ? target.newName : (target.alias as string), there);
                return done;
            });
        }
    }

    private footer: HTMLElement | null = null;

    /** Each meeting's own ticked count, shown when it has any (it may be folded while its ticks stay). */
    private showTicks(): void {
        const says = (rows: readonly ReviewRow[]): string => {
            const n = rows.filter((r) => this.ticked.has(r.key)).length;
            return n > 0 ? ` · ${this.plugin.t.meetingPipeline.reviewTickedCount.replace('{count}', String(n))}` : '';
        };
        for (const d of this.drawn) {
            d.ticks.setText(says(d.m.rows));
            for (const f of d.folds) f.ticks.setText(says(d.m.rows.filter((r) => r.ownerKind === f.owner)));
            if (!d.all) continue;
            const on = d.all.keys.filter((k) => this.ticked.has(k)).length;
            d.all.box.checked = on === d.all.keys.length;
            d.all.box.indeterminate = on > 0 && on < d.all.keys.length;
        }
    }

    /**
     * True when a ticked line was folded away: its meeting and group are opened, the first such line gets the focus, and the person is told.
     * Nothing is sent or taken off the list by that press; the next one acts on what is now in sight.
     */
    private showHidden(sel: readonly Selection[]): boolean {
        const shut = (el: Element): HTMLDetailsElement[] => {
            const out: HTMLDetailsElement[] = [];
            for (let d = el.parentElement?.closest('details'); d; d = d.parentElement?.closest('details')) if (!d.open) out.push(d);
            return out;
        };
        const hidden = sel.flatMap((s) => { const box = this.boxes.get(s.row.key); return box && shut(box).length > 0 ? [{ s, box }] : []; });
        if (hidden.length === 0) return false;
        for (const { s, box } of hidden) {
            for (const d of shut(box)) {
                if (this.drawn.some((x) => x.details === d)) {
                    this.opening.add(d);
                    // What this meeting has unticked stays so: the press must not add to what it was about.
                    for (const r of s.meeting.rows) if (!this.ticked.has(r.key)) this.declined.add(r.key);
                }
                d.open = true;
            }
        }
        this.status?.setText(plural(this.plugin.t.meetingPipeline.tickedWereFolded, hidden.length));
        hidden[0].box.focus();
        hidden[0].box.scrollIntoView?.({ block: 'center' });
        return true;
    }

    private renderFooter(el: HTMLElement, canAct: boolean): void {
        this.status = el.createEl('p', { cls: 'ai-organiser-meeting-status', attr: { role: 'status' } });
        this.footer = el.createDiv({ cls: 'ai-organiser-meeting-footer' });
        this.renderFooterOnly(canAct);
    }

    private renderFooterOnly(canAct = this.service.reviewer() === 'this'): void {
        if (!this.footer) return;
        const t = this.plugin.t.meetingPipeline;
        this.showTicks();
        this.footer.empty();
        const sel = this.selections();
        const send = this.footer.createEl('button', { cls: 'mod-cta', text: t.sendSelected.replace('{count} ', sel.length > 0 ? `${sel.length} ` : ''), attr: { 'aria-describedby': 'ai-organiser-meeting-says-send' } });
        send.disabled = !canAct || sel.length === 0 || !this.maySend() || this.busy;
        send.addEventListener('click', () => { if (!this.showHidden(sel)) void this.run(sel, 'send'); });
        const dismiss = this.footer.createEl('button', { text: t.dismissSelected, attr: { 'aria-describedby': 'ai-organiser-meeting-says-dismiss' } });
        dismiss.disabled = !canAct || sel.length === 0 || this.busy;
        dismiss.addEventListener('click', () => { if (!this.showHidden(sel)) void this.run(sel, 'dismiss'); });
        const notMine = this.footer.createEl('button', { text: t.notMineSelected, attr: { 'aria-describedby': 'ai-organiser-meeting-says-not-mine' } });
        notMine.disabled = !canAct || sel.length === 0 || this.busy || sel.some((s) => s.row.ownerKind === 'other');
        notMine.addEventListener('click', () => { if (!this.showHidden(sel)) void this.run(sel, 'not-mine'); });
    }

    private async run(sel: Selection[], what: 'send' | 'dismiss' | 'not-mine'): Promise<void> {
        const t = this.plugin.t.meetingPipeline;
        if (this.busy || sel.length === 0) return;
        // The choices stay. When the actions moved, or one was decided elsewhere, since this window read them, it reads them again.
        const refused = (code: string): boolean => { new Notice(formatGuidance(describeError(this.plugin.t, code)), 9000); return code !== ACTIONS_CHANGED && code !== STATUS_CHANGED; };
        this.busy = true;
        const kept: string[] = [];
        try {
            if (what === 'send') {
                // Sending an action nobody was named for takes it on: it is recorded as the person's own.
                const res = await this.service.send(sel.map((x) => (x.row.ownerKind === 'unassigned' ? { ...x, claimed: true } : x)));
                if (!res.ok) { if (refused(res.error)) return; } else {
                    const left = res.value.refused ?? [];
                    const reason = (code: string): string => formatGuidance(describeError(this.plugin.t, code));
                    this.choices.afterSend(new Set(sel.map((s) => s.row.key)), left, res.value.made ?? [], reason);
                    kept.push(...left.map((r) => r.key).filter((k) => this.choices.marks.has(k)));
                    for (const r of left) if (!this.choices.marks.has(r.key)) new Notice(reason(r.code), 9000);
                    if (res.value.sent > 0 || left.length === 0) {
                        new Notice(plural(t.sentNotice, res.value.sent), 5000);
                        await runSendApproved(this.plugin);
                        await this.service.afterSend();
                    }
                }
            } else {
                const res = await this.service.settle(sel, what);
                if (!res.ok) { if (refused(res.error)) return; } else {
                    new Notice(plural(t.settledNotice, sel.length), 4000);
                    for (const x of sel) this.choices.marks.delete(x.row.key);
                }
            }
            // A row Send left out keeps its tick with its choice
            for (const key of [...this.ticked]) if (!kept.includes(key)) this.ticked.delete(key);
            this.autoTicked.clear();
            this.waiting.clear();
        } finally {
            this.busy = false;
        }
        await this.refresh();
        this.offerFiling([...new Set(sel.map((x) => x.meeting.notePath))]);
    }
}
