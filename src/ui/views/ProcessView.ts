import { JOB_ICONS, type Job } from '../../core/jobIcons';
import { markJob } from '../components/jobNotice';
import { App, ItemView, Notice, TFile, WorkspaceLeaf } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance, isGuidanceCode } from '../../core/friendlyErrors';
import { openHandbackReview } from '../../commands/aiWorkspaceCommands';
import { joinNote, sayBelongs } from '../../commands/meetingJoinCommands';
import { openMeetingDocuments } from '../modals/MeetingDocumentsModal';
import { doneNotice } from '../components/doneNotice';
import { refreshProcessViews } from './processRefresh';
import { MatchNotesModal } from '../modals/MatchNotesModal';
import { openMeetingNames } from '../modals/MeetingNamesModal';
import { openScribeWindow } from '../modals/ScribeImportModal';
import { PROCESS_GROUPS, type ProcessAction, type ProcessGroup, type ProcessItem } from '../../services/process/processProjection';
import { foldNotes, sliceRows, WAITING_PAGE_SIZE, type WaitingSnapshot } from '../../services/process/waitingModel';
import { PROCESS_VIEW_TYPE } from './processRefresh';
import { FileNoteModal } from '../modals/FileNoteModal';
import { fileNote } from '../../services/filing/fileNote';
import { readLive } from '../../services/filing/liveText';
import { buildSnapshot } from '../../services/inboxSweep/noteSnapshot';
import { trashedNotice } from '../components/trashedNotice';
import { BringBackModal } from '../modals/BringBackModal';
import { describeShortDay } from '../../services/rhythm/bringBackOn';
import { drawSetAside } from './setAsideList';
import { filingOrder, nextToFile } from '../../services/filing/nextNote';
import { firstFailure } from '../../services/filing/laterNote';
import { bringBackNow } from '../../services/filing/laterFolder';
import { inboxStrip } from '../../services/process/inboxStrip';
import { isFeatureEnabled } from '../../services/featureService';
import { renderActionRow } from '../components/ActionRow';
import { renderWaitingFold } from '../components/PersonAgendaRow';
import { mountLastTime } from '../components/OpenPointsList';
import { tickReportItem } from '../../services/rhythm/reportItems';
import { listen } from '../utils/domUtils';
import { plural } from '../../utils/plural';
import { titleWithoutDay } from '../../utils/dateInTitle';
import { weeklyRhythmOn } from '../../services/rhythm/rhythmGate';
import { loadReview, type ReviewData } from '../../services/rhythm/weeklyReviewService';
import { STEP_ROWS, type StepId } from '../../services/rhythm/weeklyReviewModel';
import { inboxWaiting, renderReview, resolveStep, reviewSteps, type ReviewInbox } from './weeklyReviewSteps';
import { openExistingNote, openLinkedNote } from '../utils/openExistingNote';
import { logger } from '../../utils/logger';

export { PROCESS_VIEW_TYPE };

/** Per view, so the heading ids of two open views never collide. */
let processViews = 0;

/**
 * "What's waiting for me": one list of what waits, grouped, drawn from the waiting store's snapshot (the same one the status item
 * shows). The view keeps only what is its own: how many rows of each group are drawn. Opening it reads and draws; it starts no provider
 * call and no Google call, and never claims the reviewing computer.
 */
/** The main actions that are a job of their own: their button carries the job's icon. */
const BUTTON_JOB: Partial<Record<ProcessAction, Job>> = { name: 'nameSpeakers', reviewActions: 'reviewActions', file: 'fileNote', makeNote: 'meetingNote', putNames: 'nameSpeakers' };

/** The job a waiting row leads to; a row about something else carries no icon. */
function rowJob(item: ProcessItem): Job | undefined {
    if (item.actions.includes('name')) return 'nameSpeakers';
    if (item.actions.includes('reviewActions')) return 'reviewActions';
    if (item.actions.includes('file')) return 'fileNote';
    if (item.group === 'meetings') return 'meetingNote';
    return item.group === 'recordings' ? 'record' : undefined;
}

export class ProcessView extends ItemView {
    private readonly uid = ++processViews;
    private asideLimit = 20;
    private cleanups: Array<() => void> = [];
    private unsubscribe: (() => void) | null = null;
    private closed = false;
    private snapshot: WaitingSnapshot | null = null;
    /** How many rows of each group are drawn; "Show more" raises it */
    private readonly limits = new Map<ProcessGroup, number>();
    private stripEl: HTMLElement | null = null;
    /** Asked to show the inbox: done once the page has been drawn with it */
    private wantInbox = false;
    private wantMeetings = false;
    /** The weekly review: a mode of this page. Its step lives only in this open page, so leaving to a note and coming back keeps it. */
    private reviewing = false;
    /** The step shown, by what it is: a step that appears or goes after a reload must not move the person to another one */
    private reviewStep: StepId | 'end' = 'inbox';
    private reviewData: ReviewData | null = null;
    private reviewLoad = 0;
    /** A read of the review's sources is under way; one more read is asked for at most once while it is, so reads never pile up */
    private reviewReading = false;
    private reviewReadAgain = false;
    private reviewLoadFailed = false;
    private reviewShown = new Map<StepId, number>();
    /** "Go through them" shows the ordinary page; "Back to the review" returns */
    private reviewPage = false;
    private reviewFocus: { row: number | null; heading: boolean } = { row: null, heading: false };

    constructor(leaf: WorkspaceLeaf, private readonly plugin: AIOrganiserPlugin) {
        super(leaf);
    }

    getViewType(): string { return PROCESS_VIEW_TYPE; }
    getDisplayText(): string { return this.plugin.t.process.title; }
    getIcon(): string { return JOB_ICONS.waiting; }

    onOpen(): Promise<void> {
        this.contentEl.addClass('ai-organiser-process');
        const store = this.plugin.waitingStore;
        if (!store) { this.draw(null); return Promise.resolve(); }
        this.snapshot = store.snapshot();
        this.draw(this.snapshot);
        this.unsubscribe = store.subscribe((s) => {
            this.snapshot = s;
            if (this.closed) return;
            // A change the page was told about (a date set, a note filed) also changes what the review shows: its sources are read again.
            if (this.reviewing && (this.reviewData || this.reviewReading)) this.loadReviewData();
            this.draw(s);
        });
        // Opening the page reads now, not after the coalescing delay. It also brings due notes back from the Later folder (not on its refreshes).
        store.request({ immediate: true });
        void this.plugin.scribe?.look();
        void this.plugin.laterReturn?.run();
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
        void this.plugin.scribe?.look();
        this.plugin.waitingStore?.request({ immediate: true });
    }

    private draw(snap: WaitingSnapshot | null, focusItem?: { group: ProcessGroup; from: number }): void {
        const t = this.plugin.t.process;
        // A snapshot that arrives while a button has the focus keeps it on the same row and button (read before the page is emptied).
        const focused = activeDocument.activeElement as HTMLElement | null;
        const heldReview = focused && this.contentEl.contains(focused) ? focused.dataset?.reviewKey : undefined;
        const held = focused && this.contentEl.contains(focused) ? focused.dataset?.waitingKey : undefined;
        // A redraw empties the page: what is saved here (the scroll place, the focus on the inbox heading) is put back at the end.
        const place = this.contentEl.scrollTop;
        const headingHeld = !!focused && this.contentEl.contains(focused) && focused.classList.contains('ai-organiser-process-inbox-heading');
        this.release();
        this.stripEl = null;
        const el = this.contentEl;
        el.empty();
        // The tab already shows the title; the heading here would say it twice.
        const head = el.createDiv({ cls: 'ai-organiser-process-head' });
        const refresh = head.createEl('button', { text: t.refresh });
        this.cleanups.push(listen(refresh, 'click', () => this.refresh()));
        // The review is a mode of this page, offered only while the weekly rhythm is on: off, the head is what it always was.
        const rhythm = weeklyRhythmOn(this.plugin.settings) && snap !== null;
        if (rhythm && !this.reviewing) this.cleanups.push(listen(head.createEl('button', { text: this.plugin.t.rhythm.reviewStart }), 'click', () => this.startReview()));
        if (rhythm && this.reviewing) this.cleanups.push(listen(head.createEl('button', { text: this.plugin.t.rhythm.reviewClose }), 'click', () => this.closeReview()));
        if (rhythm && this.reviewing && this.reviewPage) this.cleanups.push(listen(head.createEl('button', { text: this.plugin.t.rhythm.reviewBackToReview }), 'click', () => { this.reviewPage = false; this.draw(this.snapshot); }));
        if (rhythm && this.reviewing && !this.reviewPage && this.drawReview(el, snap, { place, held: heldReview })) return;

        if (!this.plugin.waitingStore) { el.createDiv({ text: t.nothingEnabled, cls: 'setting-item-description' }); return; }
        // The request is used up by the first completed draw after it, strip or not: a later refresh must not scroll or take the focus.
        const wanted = this.wantInbox && snap !== null;
        if (snap) this.wantInbox = false;
        if (!snap) { el.createDiv({ text: t.looking, cls: 'setting-item-description', attr: { role: 'status' } }); return; }
        if (snap.groups.length === 0) { el.createDiv({ text: t.nothingEnabled, cls: 'setting-item-description' }); return; }
        if (snap.count === 0 && snap.complete) el.createDiv({ text: t.allClear, cls: 'setting-item-description' });
        if (wanted && !this.stripFor(snap)) el.createDiv({ text: t.inboxEmpty, cls: 'setting-item-description', attr: { role: 'status' } });
        if (snap.processing > 0) el.createDiv({ text: plural(t.processingLine, snap.processing), cls: 'setting-item-description ai-organiser-process-muted' });

        let focusTarget: HTMLElement | null = null;
        let meetingsHeading: HTMLElement | null = null;
        let stripDrawn = false;
        for (const group of PROCESS_GROUPS) {
            if (group === 'filing' && !stripDrawn) { this.drawInbox(el, snap); stripDrawn = true; }
            const found = snap.groups.find((g) => g.group === group);
            if (!found) continue;
            if (found.items.length === 0 && !found.error) continue;
            const total = snap.parts[group];
            const headingId = `ai-organiser-process-${this.uid}-${group}`;
            const title = el.createEl('h4', { text: `${t.groups[group]}${total > 0 && !found.error ? ` (${total})` : ''}`, attr: { id: headingId } });
            if (group === 'meetings') meetingsHeading = title;
            if (found.error) {
                el.createDiv({ text: `${t.groupFailed} ${formatGuidance(describeError(this.plugin.t, found.error))}`, cls: 'setting-item-description ai-organiser-capture-warning' });
                continue;
            }
            const { rows, under } = foldNotes(found.items);
            // From two notes on: all of them and their meetings on one list, instead of a window for each. Folded notes have it inside the fold.
            const own = group === 'meetings' ? rows.filter((i) => i.route.type === 'join' && i.actions.includes('join')) : [];
            if (own.length > 1 && own.some((i) => i.route.type === 'join' && i.route.meetingId !== null)) {
                const btn = el.createEl('button', { text: plural(t.matchNotes, own.length), cls: 'ai-organiser-process-more' });
                this.cleanups.push(listen(btn, 'click', () => new MatchNotesModal(this.app, this.plugin).open()));
            }
            const limit = this.limits.get(group) ?? WAITING_PAGE_SIZE;
            const { shown, more } = sliceRows(rows, limit);
            const list = el.createEl('ul', { cls: 'ai-organiser-action-rows', attr: { 'aria-labelledby': headingId } });
            shown.forEach((item, i) => {
                this.cleanups.push(this.row(list, item, under.get(item.sourceId)));
                list.lastElementChild?.querySelectorAll(':scope > .ai-organiser-action-row-buttons > button').forEach((b, bi) => { (b as HTMLElement).dataset.waitingKey = `${group}|${item.sourceId}|${bi}`; });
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
        if (!stripDrawn) this.drawInbox(el, snap);
        if (snap.setAside.length > 0) this.drawSetAside(el, snap);
        const strip = this.stripEl as HTMLElement | null;
        const heading = strip?.querySelector<HTMLElement>('h4') ?? null;
        // Used up like the inbox request. A short group above the meetings stays in view; a long one does not hide them.
        const toMeetings = this.wantMeetings && snap !== null;
        if (snap) this.wantMeetings = false;
        const meetingsAt = meetingsHeading;
        if (toMeetings && meetingsAt) {
            this.contentEl.scrollTop = 0;
            if (meetingsAt.offsetTop > this.contentEl.clientHeight / 3) meetingsAt.scrollIntoView({ block: 'start' });
        }
        else if (wanted && strip) { strip.scrollIntoView({ block: 'start' }); heading?.focus(); }
        else {
            // Not an explicit move: the page stays where it was, the focus returns without scrolling, and a focused heading stays in view.
            if (!focusItem) this.contentEl.scrollTop = place;
            if (headingHeld && heading) { heading.focus({ preventScroll: true }); heading.scrollIntoView({ block: 'nearest' }); }
        }
        if (focusItem) (focusTarget as HTMLElement | null)?.focus();
        else (focusTarget as HTMLElement | null)?.focus({ preventScroll: true });
    }

    /** Start the weekly review on this page (the command and the button come here). A review while the rhythm is off is not started. */
    startReview(): void {
        if (!weeklyRhythmOn(this.plugin.settings)) return;
        this.reviewing = true;
        this.reviewPage = false;
        this.reviewStep = 'inbox';
        this.reviewShown.clear();
        this.reviewData = null;
        this.reviewFocus = { row: null, heading: true };
        this.loadReviewData();
        if (this.snapshot) this.draw(this.snapshot);
        else this.refresh();
    }

    private closeReview(): void {
        this.reviewing = false;
        this.reviewPage = false;
        this.reviewData = null;
        this.reviewLoad++;
        this.reviewReadAgain = false;
        this.draw(this.snapshot);
    }

    /** Reads the sources again; the screen keeps showing the old ones until the new ones are there. The newest read wins. */
    private loadReviewData(): void {
        // One read at a time: a request that comes while one is under way is answered by a single read after it, with what is known by then.
        if (this.reviewReading) { this.reviewReadAgain = true; return; }
        const run = ++this.reviewLoad;
        this.reviewLoadFailed = false;
        this.reviewReading = true;
        this.reviewReadAgain = false;
        const aside = (this.snapshot?.setAside ?? []).map((s) => s.path);
        const settle = (): boolean => {
            this.reviewReading = false;
            if (this.closed || !this.reviewing) return false;
            if (this.reviewReadAgain) { this.reviewReadAgain = false; this.loadReviewData(); return false; }
            return run === this.reviewLoad;
        };
        void loadReview(this.plugin, aside).then((data) => {
            if (!settle()) return;
            this.reviewData = data;
            this.draw(this.snapshot);
        }).catch((e: unknown) => {
            logger.warn('Rhythm', 'The review could not be read', e);
            if (!settle()) return;
            // Said so with Try again: never a screen that looks like it is still loading, and any data already shown is marked as possibly out of date.
            this.reviewLoadFailed = true;
            this.draw(this.snapshot);
        });
    }

    private reviewInbox(snap: WaitingSnapshot): ReviewInbox | null {
        return inboxWaiting(snap, this.plugin.t);
    }

    /** Draws the review in place of the groups; false when it cannot (no snapshot yet), so the page draws as usual. */
    private drawReview(el: HTMLElement, snap: WaitingSnapshot | null, again: { place: number; held: string | undefined }): boolean {
        if (!snap) return false;
        const r = this.plugin.t.rhythm;
        const data = this.reviewData;
        if (this.reviewLoadFailed) {
            el.createDiv({ text: r.reviewLoadFailed, cls: 'setting-item-description ai-organiser-capture-warning', attr: { role: 'status' } });
            this.cleanups.push(listen(el.createEl('button', { text: r.reviewTryAgain }), 'click', () => { this.reviewFocus = { row: null, heading: false }; this.loadReviewData(); this.draw(this.snapshot); }));
            if (!data) return true;
        }
        if (!data) { el.createDiv({ text: r.reviewLooking, cls: 'setting-item-description', attr: { role: 'status' } }); return true; }
        const inbox = this.reviewInbox(snap);
        const steps = reviewSteps(snap, data, inbox);
        const at = resolveStep(steps, this.reviewStep);
        this.reviewStep = steps[at] ?? 'end';
        const go = (to: number): void => { this.reviewStep = steps[Math.max(0, to)] ?? 'end'; this.reviewFocus = { row: null, heading: true }; this.draw(this.snapshot); };
        const asOf = (): void => { this.reviewFocus = { row: null, heading: false }; this.loadReviewData(); };
        const view = renderReview(el, {
            t: this.plugin.t, snap, data, inbox, at, describe: (e) => formatGuidance(describeError(this.plugin.t, e)), shown: this.reviewShown, now: Date.now(), focusRow: this.reviewFocus.row,
            act: {
                next: () => go(at + 1), back: () => go(at - 1), finish: () => this.closeReview(),
                showMore: (id) => { this.reviewShown.set(id, (this.reviewShown.get(id) ?? STEP_ROWS) + STEP_ROWS); this.reviewFocus = { row: null, heading: false }; this.draw(this.snapshot); },
                goPage: () => { this.reviewPage = true; this.draw(this.snapshot); },
                tryAgain: () => { this.reviewFocus = { row: null, heading: false }; this.loadReviewData(); },
                retryPage: () => { this.reviewFocus = { row: null, heading: false }; this.refresh(); },
                openPath: (path, heading) => { void openExistingNote(this.app, path, this.plugin.t.process.noteMissing, heading); },
                openSource: (link) => { void openLinkedNote(this.app, link, this.plugin.settings.sweepReportPath ?? '', this.plugin.t.process.noteMissing); },
                bringNow: (path) => { void bringBackNow(this.plugin, [path]).then((res) => { const failed = firstFailure(res); if (failed !== null) new Notice(formatGuidance(describeError(this.plugin.t, failed)), 8000); }).finally(() => { this.refresh(); asOf(); }); },
                later: (path) => { new BringBackModal(this.app, this.plugin, path).open(); },
                reviewActions: (item) => { void this.go(item, 'reviewActions'); },
                doneLine: (line, at) => {
                    void tickReportItem(this.plugin, line.id).then((res) => { new Notice(res.ok ? r.agendaDoneNotice : res.error === 'report-line-gone' ? r.agendaLineGone : formatGuidance(describeError(this.plugin.t, res.error)), 6000); })
                        .finally(() => { this.reviewFocus = { row: at, heading: false }; this.loadReviewData(); });
                },
            },
        });
        this.cleanups.push(view.release);
        // An explicit move (Next, Back, Start, Done) is used up once: the heading or the row takes the focus. Any other redraw (a new
        // snapshot, a finished read) keeps the scroll place and the button that had the focus.
        const request = this.reviewFocus;
        this.reviewFocus = { row: null, heading: false };
        if (request.heading) { view.heading.focus({ preventScroll: false }); el.scrollTop = 0; }
        else if (request.row !== null) el.querySelector<HTMLElement>('[data-review-focus]')?.focus({ preventScroll: true });
        else {
            el.scrollTop = again.place;
            if (again.held) el.querySelector<HTMLElement>(`[data-review-key="${again.held.replace(/"/g, '')}"]`)?.focus({ preventScroll: true });
        }
        return true;
    }

    /** Bring the meetings into view: the page opened from the status item comes here. */
    showMeetings(): void {
        this.wantMeetings = true;
        if (this.snapshot) this.draw(this.snapshot);
    }

    /** Show the inbox strip: the page opened from "Process my inbox" comes here. */
    showInbox(): void {
        this.wantInbox = true;
        if (this.snapshot) this.draw(this.snapshot);
    }

    private stripFor(snap: WaitingSnapshot): ReturnType<typeof inboxStrip> {
        const s = this.plugin.settings;
        if (!snap.inbox) return null;
        return inboxStrip(snap.inbox, { capture: isFeatureEnabled(s, 'capture-inbox'), sweep: isFeatureEnabled(s, 'inbox-sweep') }, this.plugin.t.process);
    }

    /** What is in the inbox folders, and the two ways to work through it. Opening the page sends nothing: each button starts its own command, with its own consent and review. */
    private drawInbox(el: HTMLElement, snap: WaitingSnapshot): void {
        const t = this.plugin.t.process;
        const strip = this.stripFor(snap);
        if (!strip) return;
        const box = el.createDiv({ cls: 'ai-organiser-process-inbox' });
        const heading = box.createEl('h4', { text: t.inboxHeading, attr: { tabindex: '-1' } });
        heading.addClass('ai-organiser-process-inbox-heading');
        box.createDiv({ text: strip.summary, cls: 'setting-item-description' });
        if (strip.buttons.length > 0) {
            const row = box.createDiv({ cls: 'ai-organiser-process-inbox-buttons' });
            for (const b of strip.buttons) {
                const btn = row.createEl('button', { text: b.label });
                this.cleanups.push(listen(btn, 'click', () => { (this.app as App & { commands: { executeCommandById: (id: string) => void } }).commands.executeCommandById(`ai-organiser:${b.id}`); }));
            }
        }
        this.stripEl = box;
    }

    private drawSetAside(el: HTMLElement, snap: WaitingSnapshot): void {
        this.cleanups.push(...drawSetAside(el, this.plugin.t.filing, snap.setAside, this.asideLimit, {
            back: (path) => { void bringBackNow(this.plugin, [path]).then((r) => { const failed = firstFailure(r); if (failed !== null) new Notice(formatGuidance(describeError(this.plugin.t, failed)), 8000); }).finally(() => this.refresh()); },
            more: () => { this.asideLimit += 20; this.draw(this.snapshot); },
        }));
    }

    private row(list: HTMLElement, item: ProcessItem, notes?: ProcessItem[]): () => void {
        const t = this.plugin.t.process;
        const label: Record<ProcessAction, string> = { review: t.actions.review, retry: t.actions.retry, open: t.actions.open, name: t.actions.name, reviewActions: t.actions.reviewActions, choose: t.actions.choose, setup: t.actions.setup, file: t.actions.file, later: t.actions.later, done: t.actions.done, join: t.actions.join, notMeeting: t.actions.notMeeting, late: t.actions.late, import: t.actions.import, remove: t.actions.remove, openTranscript: t.actions.openTranscript, makeNote: t.actions.makeNote, putNames: t.actions.putNames };
        const detail = item.group === 'handbacks' && item.detail ? (item.detail === 'new' ? t.handbackNew : plural(t.handbackWaiting, Number(item.detail))) : item.group === 'backToday' && item.detail ? t.backSince.replace('{date}', describeShortDay(item.detail, Date.now())) : item.detail;
        const job = rowJob(item);
        const release = renderActionRow(list, {
            title: item.title,
            ...(detail || item.agenda ? { detail: [detail, item.agenda?.text, item.agenda?.lastMet ? `${this.plugin.t.rhythm.lastMetLine.replace('{date}', describeShortDay(item.agenda.lastMet.day, Date.now()))} ${titleWithoutDay(item.agenda.lastMet.title, item.agenda.lastMet.day)}` : ''].filter(Boolean).join('\n') } : {}),
            ...((item.agenda && item.agenda.waiting.length > 0) || item.lastTime !== undefined || notes || item.transcript !== undefined ? { extra: (el: HTMLElement) => this.rowFolds(el, item, notes) } : {}),
            ...(item.heldReason ? { held: this.heldText(item.heldReason) } : {}),
            actions: [
                ...item.actions.map((a) => ({ label: label[a], ...(BUTTON_JOB[a] ? { job: BUTTON_JOB[a] } : {}), ...(a === 'name' ? { tip: t.actions.nameTip } : a === 'reviewActions' ? { tip: t.actions.reviewActionsTip } : {}), onClick: () => { void this.go(item, a); } })),
                // A note that only waits to be filed may as well not be wanted at all
                ...(item.actions.includes('file') && item.path ? [{ label: this.plugin.t.filing.trash, job: 'trash' as const, iconOnly: true, onClick: () => { void this.trash(item.path as string); } }] : []),
            ],
        });
        // The button says which job it is; the title repeats no icon then.
        if (job && !item.actions.some((a) => BUTTON_JOB[a])) markJob(list.lastElementChild?.querySelector<HTMLElement>('.ai-organiser-action-row-title') ?? undefined, job);
        return release;
    }

    private readonly openFolds = new Set<string>();
    /** What stands under a row: the lines a person is waited for, and what is open from the last time of the meeting. */
    private rowFolds(el: HTMLElement, item: ProcessItem, notes?: ProcessItem[]): () => void {
        const releases = [
            ...(item.transcript !== undefined ? [this.transcriptLink(el, item.transcript)] : []),
            ...(notes ? [this.notesFold(el, item, notes)] : []),
            ...(item.agenda && item.agenda.waiting.length > 0 ? [this.agendaFold(el, item)] : []),
            ...(item.lastTime !== undefined ? [mountLastTime(el.createDiv(), this.plugin, item.lastTime, { page: true, folds: this.openFolds })] : []),
        ];
        return () => { for (const r of releases) r(); };
    }

    private transcriptLink(el: HTMLElement, path: string): () => void {
        const link = el.createEl('a', { text: this.plugin.t.process.transcriptLink, cls: 'ai-organiser-process-transcript', href: '#' });
        return listen(link, 'click', (e) => { e.preventDefault(); void this.openNote(path); });
    }

    /** The notes that may belong to a meeting, closed until asked for; inside, all of them at once or one by one. */
    private notesFold(el: HTMLElement, item: ProcessItem, notes: ProcessItem[]): () => void {
        const t = this.plugin.t.process;
        const key = `notes:${item.sourceId}`;
        // On the row, not in its text column: opened, it takes the whole width and the meeting's own buttons stay beside its title
        const fold = (el.parentElement ?? el).createEl('details', { cls: 'ai-organiser-process-notes' });
        fold.open = this.openFolds.has(key);
        const sameDay = notes.every((n) => n.detail === this.plugin.t.meetingJoin.sameDay.replace('{meeting}', () => item.title));
        fold.createEl('summary', { text: plural(sameDay ? t.notesSameDay : t.notesMayBelong, notes.length) });
        const releases = [listen(fold, 'toggle', () => { if (fold.open) this.openFolds.add(key); else this.openFolds.delete(key); })];
        releases.push(listen(fold.createEl('button', { text: t.matchAll, cls: 'ai-organiser-process-more' }), 'click', () => new MatchNotesModal(this.app, this.plugin).open()));
        const list = fold.createEl('ul', { cls: 'ai-organiser-action-rows' });
        for (const note of notes) {
            releases.push(this.row(list, note));
            list.lastElementChild?.querySelectorAll('button').forEach((b, bi) => { (b as HTMLElement).dataset.waitingKey = `notes|${note.sourceId}|${bi}`; });
        }
        return () => { for (const r of releases) r(); };
    }

    /** The waiting lines behind "waiting for N": Open (the note it came from) and Done (ticks that line in the sweep report only). */
    private agendaFold(el: HTMLElement, item: ProcessItem): () => void {
        const r = this.plugin.t.rhythm;
        return renderWaitingFold(el, item.agenda?.waiting ?? [], { open: r.agendaOpen, done: r.agendaDone, waitingFold: r.agendaWaitingFold, nextMeeting: r.agendaNextMeeting }, (source) => { void openLinkedNote(this.app, source, this.plugin.settings.sweepReportPath ?? '', this.plugin.t.process.noteMissing); }, (line) => {
            void tickReportItem(this.plugin, line.id).then((res) => { new Notice(res.ok ? r.agendaDoneNotice : res.error === 'report-line-gone' ? r.agendaLineGone : formatGuidance(describeError(this.plugin.t, res.error)), 6000); }).finally(() => this.refresh());
        });
    }

    private heldText(code: string): string {
        const t = this.plugin.t.process;
        if (code === 'handback-item-failed') return t.handbackFailed;
        if (code === 'later-protected') return t.laterProtected;
        // A guidance code says what to do; any other stable code is the export's own "the last attempt failed".
        return isGuidanceCode(code) ? formatGuidance(describeError(this.plugin.t, code)) : t.heldGeneric;
    }

    private async makeNote(meetingId: string): Promise<void> {
        const made = await this.plugin.plaudImport?.processing.makeNote(meetingId);
        if (made && !made.ok) new Notice(formatGuidance(describeError(this.plugin.t, made.error)), 8000);
        this.refresh();
    }

    private async putNames(path: string): Promise<void> {
        const t = this.plugin.t.process;
        // A click always shows something: that it is at work, then the review, or why nothing changed
        const working = new Notice(t.putNamesRunning, 0);
        const done = await this.plugin.plaudImport?.processing.putNames(path).finally(() => working.hide());
        working.hide();
        if (!done) new Notice(t.putNamesNothing, 15000);
        else if (!done.ok) new Notice(formatGuidance(describeError(this.plugin.t, done.error)), 15000);
        else if (done.value.unchanged) new Notice(t.putNamesNothing, 15000);
        await this.plugin.plaudImport?.names?.lookForMissing();
        this.refresh();
    }

    private async go(item: ProcessItem, action: ProcessAction): Promise<void> {
        const route = item.route;
        try {
            if (action === 'open' && item.path && item.agenda) { await openExistingNote(this.app, item.path, this.plugin.t.process.noteMissing, 'Agenda'); return; }
            if (action === 'open' && item.path) { await this.openNote(item.path); return; }
            if (action === 'file' && item.path) { this.fileNote(item.path); return; }
            if (action === 'later' && item.path) { new BringBackModal(this.app, this.plugin, item.path).open(); return; }
            if (action === 'done' && item.path) { const r = await bringBackNow(this.plugin, [item.path]); const failed = firstFailure(r); if (failed !== null) new Notice(formatGuidance(describeError(this.plugin.t, failed)), 8000); return; }
            if (action === 'notMeeting' && item.path) { await sayBelongs(this.plugin, item.path, false); return; }
            if (route.type === 'join' && action === 'join') { joinNote(this.plugin, route.path, route.meetingId); return; }
            if (route.type === 'scribe') { openScribeWindow(this.plugin, route.sourceId); return; }
            if (action === 'remove' && route.type === 'no-note') {
                this.plugin.settings.dismissedNoNoteMeetings = [...this.plugin.settings.dismissedNoNoteMeetings, route.meetingId];
                await this.plugin.saveSettings();
                const { plugin, app } = this;
                doneNotice(plugin.t.process.removed, async () => {
                    plugin.settings.dismissedNoNoteMeetings = plugin.settings.dismissedNoNoteMeetings.filter((id) => id !== route.meetingId);
                    await plugin.saveSettings();
                    refreshProcessViews(app);
                }, plugin.t.filing.undo, undefined, plugin.t.filing.next);
                return;
            }
            if (route.type === 'no-note') { await this.makeNote(route.meetingId); return; }
            if (action === 'putNames') { await this.putNames(item.path ?? ''); return; }
            if (route.type === 'names') { openMeetingNames(this.plugin, route.meetingId); return; }
            if (route.type === 'command') { (this.app as App & { commands: { executeCommandById: (id: string) => void } }).commands.executeCommandById(`ai-organiser:${route.id}`); return; }
            if (route.type === 'recordings') { const m = await import('../../commands/plaudImportCommands'); await m.importPlaudMeetings(this.plugin); return; }
            if (route.type === 'late' && action === 'late') { openMeetingDocuments(this.plugin, route.path); return; }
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

    /**
     * The filing window; after a filing the notice offers Next. The order is the page's order when the first window opened: the page is read
     * again after each filing and no longer lists the note just filed, so the place to go on from is kept here.
     */
    private fileNote(path: string, order: readonly string[] = filingOrder(this.snapshot?.groups ?? [])): void {
        const target = (): string | null => nextToFile(order, path, this.snapshot?.groups ?? []);
        new FileNoteModal(this.app, this.plugin, path, { next: () => { const to = target(); if (to) this.fileNote(to, order); }, hasNext: () => target() !== null }).open();
    }

    /** One click: the note goes to Obsidian's trash, and the notice can bring it back. */
    private async trash(path: string): Promise<void> {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) { new Notice(this.plugin.t.process.noteMissing, 6000); return; }
        try {
            const hash = (await buildSnapshot(path, await readLive(this.plugin, file), '')).contentHash;
            const r = await fileNote(this.plugin, { path, to: { type: 'trash', expectedHash: hash } });
            if (!r.ok) new Notice(formatGuidance(describeError(this.plugin.t, r.error)), 10000);
            else if (r.value.kind === 'trashed') trashedNotice(this.plugin, r.value.receipt);
        } catch (e) {
            logger.error('Process', 'Could not move the note to the trash', e);
            new Notice(formatGuidance(describeError(this.plugin.t, 'filing-failed')), 8000);
        } finally {
            this.refresh();
        }
    }

    private async openNote(path: string): Promise<void> {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) { new Notice(this.plugin.t.process.noteMissing, 6000); return; }
        await this.app.workspace.getLeaf(false).openFile(file);
    }
}
