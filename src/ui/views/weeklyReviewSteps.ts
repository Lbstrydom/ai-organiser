/**
 * The steps of the weekly review, drawn into the waiting page from plain data. One step at a time, a fixed number, Next always possible. Drawing
 * writes nothing: only a button on a row does, for that row, and the page decides what it does. The heading takes the focus after Next and Back.
 */
import type { Translations } from '../../i18n/types';
import type { ProcessItem } from '../../services/process/processProjection';
import type { WaitingSnapshot } from '../../services/process/waitingModel';
import type { ReportItem } from '../../services/inboxSweep/sweepReport';
import { describeShortDay } from '../../services/rhythm/bringBackOn';
import { planSteps, stepSlice, STEP_ORDER, STEP_ROWS, type StepId } from '../../services/rhythm/weeklyReviewModel';
import type { ReviewData } from '../../services/rhythm/weeklyReviewService';
import { renderActionRow, type ActionRowButton } from '../components/ActionRow';
import { listen } from '../utils/domUtils';
import { plural } from '../../utils/plural';

/** What step 1 says: what waits besides the meetings of step 3, by kind, each thing once. `failed` names a group that could not be read. */
export interface ReviewInbox { parts: string[]; failed: string[]; total: number }

const WAIT_GROUPS = ['recordings', 'meetings', 'captures', 'handbacks', 'held', 'filing', 'backToday'] as const;

/**
 * Everything that waits except the meetings: the page's groups by their own words, plus what the inbox folders hold that no group lists
 * (recordings still to read; plain notes only while "notes to file" is off, because that group lists the same notes). Null when there is
 * nothing to look at (no inbox folder and none of those groups exist), so the step is left out.
 */
export function inboxWaiting(snap: WaitingSnapshot, t: Translations): ReviewInbox | null {
    const present = WAIT_GROUPS.filter((g) => snap.groups.some((x) => x.group === g));
    if (!snap.inbox && present.length === 0) return null;
    const failed: string[] = [];
    let total = 0;
    // Parts with the same wording are one count ("17 notes to file", not "1 note to file, 16 notes to file"); each thing is still counted once.
    const counts = new Map<string, number>();
    const add = (n: number, text: string): void => { if (n > 0) { counts.set(text, (counts.get(text) ?? 0) + n); total += n; } };
    const filingPaths = new Set((snap.groups.find((x) => x.group === 'filing')?.items ?? []).map((i) => i.path).filter(Boolean));
    for (const g of present) {
        const group = snap.groups.find((x) => x.group === g);
        if (group?.error) { failed.push(t.process.groups[g]); continue; }
        if (g !== 'meetings') { add(snap.parts[g], t.process.statusParts[g]); continue; }
        // The meetings that step 3 does not show (it shows those waiting for a decision on their actions), by what each waits for. A note
        // the "notes to file" group already lists is counted there, once.
        const rest = (group?.items ?? []).filter((i) => i.uncounted !== true && i.route.type !== 'meeting-review' && !(i.path && filingPaths.has(i.path)));
        add(rest.filter((i) => i.route.type === 'names').length, t.meetingPipeline.namesWaiting);
        add(rest.filter((i) => i.route.type === 'file-note').length, t.process.statusParts.filing);
        add(rest.filter((i) => i.route.type !== 'names' && i.route.type !== 'file-note').length, t.process.inboxMeetings);
    }
    if (snap.inbox) {
        add(snap.inbox.captures, t.process.inboxCaptures);
        if (!present.includes('filing')) add(snap.inbox.other, t.process.inboxOther);
    }
    const parts = [...counts].map(([text, n]) => plural(text, n));
    return { parts, failed, total };
}

export interface ReviewActions {
    next(): void; back(): void; finish(): void; showMore(id: StepId): void; goPage(): void; tryAgain(): void;
    /** Read the page's own groups again (the review's other sources come with the snapshot) */
    retryPage(): void;
    bringNow(path: string): void;
    later(path: string): void;
    reviewActions(item: ProcessItem): void;
    /** Open a note by its path (a heading to jump to is optional); a missing note is said, never created */
    openPath(path: string, heading?: string): void;
    /** Open the note a report line's link names */
    openSource(link: string): void;
    doneLine(line: ReportItem, at: number): void;
}

export interface ReviewContext {
    t: Translations;
    snap: WaitingSnapshot;
    data: ReviewData;
    /** What is in the inbox folders; null when no inbox is set: the step is left out */
    inbox: ReviewInbox | null;
    /** The step now shown: an index into the steps there are; one past the last is the end screen */
    at: number;
    /** The guidance for a stable error code */
    describe: (error: string) => string;
    shown: ReadonlyMap<StepId, number>;
    now: number;
    act: ReviewActions;
    /** The row whose button was just used: the focus goes to the same place in the list after the page is drawn again */
    focusRow?: number | null;
}

const meetingsToDecide = (snap: WaitingSnapshot): ProcessItem[] => (snap.groups.find((g) => g.group === 'meetings')?.items ?? []).filter((i) => i.route.type === 'meeting-review');
const meetingsError = (snap: WaitingSnapshot): string | undefined => snap.groups.find((g) => g.group === 'meetings')?.error;

/** Where the current step is among the steps there are now: its place, or the next one that exists when it is gone, or the end (the number of steps). */
export function resolveStep(steps: readonly StepId[], current: StepId | 'end'): number {
    if (current === 'end') return steps.length;
    const at = steps.indexOf(current);
    if (at >= 0) return at;
    const order = STEP_ORDER.indexOf(current);
    const next = steps.findIndex((s) => STEP_ORDER.indexOf(s) > order);
    return next >= 0 ? next : steps.length;
}

/** The steps there are for this data: a step whose source does not exist is left out, and the numbers count what is there. */
export function reviewSteps(snap: WaitingSnapshot, data: ReviewData, inbox: ReviewInbox | null): StepId[] {
    return planSteps({
        inbox: inbox !== null, setAside: true,
        meetings: snap.groups.some((g) => g.group === 'meetings'),
        waiting: data.waiting.state !== 'absent', projects: data.projects.state !== 'absent', agendas: data.agendas.state !== 'absent',
    });
}

const basename = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');

/** Makes the heading ids of one drawing unique, so two open views never share one. */
let reviewDrawing = 0;

/** Draws the current step (or the end screen). Returns what to release and the heading to focus. */
export function renderReview(el: HTMLElement, c: ReviewContext): { release: () => void; heading: HTMLElement } {
    const r = c.t.rhythm;
    const cleanups: Array<() => void> = [];
    const steps = reviewSteps(c.snap, c.data, c.inbox);
    const total = steps.length;
    const headingId = `ai-organiser-review-heading-${++reviewDrawing}`;
    const root = el.createDiv({ cls: 'ai-organiser-review' });
    const top = root.createDiv({ cls: 'ai-organiser-review-top' });
    const end = c.at >= total;
    const id = end ? null : steps[Math.max(0, c.at)];
    const names: Record<StepId, string> = { inbox: r.reviewStepInbox, setAside: r.reviewStepSetAside, meetings: r.reviewStepMeetings, waiting: r.reviewStepWaiting, projects: r.reviewStepProjects, agendas: r.reviewStepAgendas };
    const heading = top.createEl('h4', { text: id ? names[id] : r.reviewEnd, cls: 'ai-organiser-review-heading', attr: { tabindex: '-1', id: headingId } });
    if (id) top.createSpan({ text: r.reviewStepOf.replace('{n}', String(c.at + 1)).replace('{total}', String(total)), cls: 'ai-organiser-review-count', attr: { role: 'status' } });
    const body = root.createDiv({ cls: 'ai-organiser-review-body' });
    // Every button has a key, so a redraw that nobody asked for can put the focus back on the same button.
    const button = (parent: HTMLElement, label: string, onClick: () => void, cls = '', key = label): HTMLButtonElement => {
        const b = parent.createEl('button', { text: label, ...(cls ? { cls } : {}) });
        b.dataset.reviewKey = key;
        cleanups.push(listen(b, 'click', onClick));
        return b;
    };
    const say = (text: string, cls = ''): HTMLElement => body.createDiv({ text, cls: `setting-item-description ${cls}`.trim() });
    const rows = <T,>(list: readonly T[], step: StepId, draw: (item: T, at: number) => { title: string; detail?: string; actions: ActionRowButton[] }): void => {
        const { rows: shown, more } = stepSlice(list, c.shown.get(step) ?? STEP_ROWS);
        const ul = body.createEl('ul', { cls: 'ai-organiser-action-rows', attr: { 'aria-labelledby': headingId } });
        shown.forEach((item, at) => {
            cleanups.push(renderActionRow(ul, draw(item, at)));
            ul.lastElementChild?.querySelectorAll('button').forEach((b, bi) => { b.dataset.reviewKey = `${step}|${at}|${bi}`; });
        });
        // The real number left, as the page's own "Show more" says it.
        if (more > 0) button(body, r.reviewShowMore.replace('{count}', String(Math.min(STEP_ROWS, more))), () => c.act.showMore(step), 'ai-organiser-process-more', `${step}|more`);
        if (c.focusRow != null) (ul.children[Math.min(c.focusRow, ul.children.length - 1)]?.querySelector('button') as HTMLElement | null)?.setAttribute('data-review-focus', '1');
    };
    const open = c.t.process.actions.open;
    const warn = (text: string): void => { body.createDiv({ text, cls: 'setting-item-description ai-organiser-capture-warning', attr: { role: 'status' } }); };

    if (id === 'inbox') {
        const inbox = c.inbox;
        if (!inbox || (inbox.total === 0 && inbox.failed.length === 0)) say(c.t.process.inboxEmpty);
        if (inbox && inbox.total > 0) say(r.reviewInboxWaits.replace('{parts}', () => inbox.parts.join(', ')));
        // A group that could not be read is said, never counted as nothing.
        for (const g of inbox?.failed ?? []) warn(r.reviewInboxFailedPart.replace('{group}', () => g));
        if (inbox && inbox.failed.length > 0) button(body, r.reviewTryAgain, () => c.act.retryPage());
        if (inbox && inbox.total > 0) button(body, r.reviewInboxGo, () => c.act.goPage());
    } else if (id === 'setAside') {
        const lines = [...c.snap.setAside].sort((a, b) => a.until.localeCompare(b.until) || a.title.localeCompare(b.title));
        if (lines.length === 0) say(r.reviewEmptySetAside);
        else rows(lines, 'setAside', (l) => ({ title: l.title, detail: r.reviewUntil.replace('{date}', describeShortDay(l.until, c.now)), actions: [
            { label: open, onClick: () => c.act.openPath(l.path) }, { label: r.reviewBringNow, onClick: () => c.act.bringNow(l.path) }, { label: c.t.process.actions.later, onClick: () => c.act.later(l.path) },
        ] }));
    } else if (id === 'meetings') {
        const items = meetingsToDecide(c.snap);
        const failure = meetingsError(c.snap);
        if (failure) {
            warn(`${r.reviewMeetingsFailed} ${c.describe(failure)}`);
            button(body, r.reviewTryAgain, () => c.act.retryPage());
        } else if (items.length === 0) say(r.reviewEmptyMeetings);
        else rows(items, 'meetings', (i) => ({ title: i.title, ...(i.detail ? { detail: i.detail } : {}), actions: [
            { label: c.t.process.actions.reviewActions, onClick: () => c.act.reviewActions(i) }, ...(i.path ? [{ label: c.t.process.actions.later, onClick: () => c.act.later(i.path as string) }] : []),
        ] }));
    } else if (id === 'waiting') {
        say(r.reviewWaitingSub);
        const w = c.data.waiting;
        if (w.state === 'failed') {
            body.createDiv({ text: r.reviewWaitingFailed, cls: 'setting-item-description ai-organiser-capture-warning', attr: { role: 'status' } });
            button(body, r.reviewTryAgain, () => c.act.tryAgain());
        } else if (w.state === 'ok') {
            if (w.value.length === 0) say(r.reviewEmptyWaiting);
            else rows(w.value, 'waiting', (l, at) => ({ title: l.text, detail: r.reviewSince.replace('{date}', describeShortDay(l.day, c.now)), actions: [
                ...(l.source ? [{ label: open, onClick: () => c.act.openSource(l.source as string) }] : []), { label: r.agendaDone, onClick: () => c.act.doneLine(l, at) },
            ] }));
        }
    } else if (id === 'projects') {
        const p = c.data.projects;
        say(r.reviewProjectsNote);
        if (p.state === 'failed') {
            body.createDiv({ text: r.reviewProjectsFailed, cls: 'setting-item-description ai-organiser-capture-warning', attr: { role: 'status' } });
            button(body, r.reviewTryAgain, () => c.act.tryAgain());
        } else if (p.state === 'ok') {
            if (p.value.unchecked > 0) body.createDiv({ text: plural(r.reviewProjectsUnchecked, p.value.unchecked), cls: 'setting-item-description ai-organiser-capture-warning', attr: { role: 'status' } });
            if (p.value.reportFailed) body.createDiv({ text: r.reviewProjectsReportFailed, cls: 'setting-item-description ai-organiser-capture-warning', attr: { role: 'status' } });
            // Every source that can fail offers Try again, whichever part of it failed.
            if (p.value.unchecked > 0 || p.value.reportFailed) button(body, r.reviewTryAgain, () => c.act.tryAgain());
            if (p.value.rows.length === 0) say(r.reviewEmptyProjects);
            else rows(p.value.rows, 'projects', (project) => ({ title: basename(project.notePath), detail: project.folder, actions: [
                { label: open, onClick: () => c.act.openPath(project.notePath) }, { label: c.t.process.actions.later, onClick: () => c.act.later(project.notePath) },
            ] }));
        }
    } else if (id === 'agendas') {
        const a = c.data.agendas;
        if (a.state === 'failed') {
            body.createDiv({ text: r.reviewAgendasFailed, cls: 'setting-item-description ai-organiser-capture-warning', attr: { role: 'status' } });
            button(body, r.reviewTryAgain, () => c.act.tryAgain());
        } else if (a.state === 'ok') {
            if (a.value.length === 0) say(r.reviewEmptyAgendas);
            else rows(a.value, 'agendas', (person) => ({ title: person.text, detail: person.day ? r.reviewDated.replace('{date}', describeShortDay(person.day, c.now)) : r.reviewNoDate, actions: [
                { label: r.agendaOpen, onClick: () => c.act.openPath(person.path, 'Agenda') }, { label: r.agendaNextMeeting, onClick: () => c.act.later(person.path) },
            ] }));
        }
    } else {
        // The end: one rule for every step there is. What is still open, by number; a step that could not be read is said so, never a number.
        const parts: string[] = [];
        const count = (n: number, text: string): void => { if (n > 0) parts.push(plural(text, n)); };
        for (const step of steps) {
            if (step === 'inbox') {
                count(c.inbox?.total ?? 0, r.reviewOpenInbox);
                if ((c.inbox?.failed.length ?? 0) > 0) parts.push(r.reviewInboxUnavailable);
            } else if (step === 'setAside') {
                count(c.snap.setAside.length, r.reviewOpenSetAside);
            } else if (step === 'meetings') {
                if (meetingsError(c.snap)) parts.push(r.reviewMeetingsUnavailable);
                else count(meetingsToDecide(c.snap).length, r.reviewOpenMeetings);
            } else if (step === 'waiting') {
                const w = c.data.waiting;
                if (w.state === 'failed') parts.push(r.reviewWaitingUnchecked);
                else if (w.state === 'ok') count(w.value.length, r.reviewOpenWaiting);
            } else if (step === 'projects') {
                const p = c.data.projects;
                if (p.state === 'failed') parts.push(r.reviewProjectsUnavailable);
                else if (p.state === 'ok') {
                    count(p.value.rows.length, r.reviewOpenProjects);
                    count(p.value.unchecked, r.reviewOpenUnchecked);
                    // Without the report some of the rows may have a next action there: said, as the step says it.
                    if (p.value.reportFailed) parts.push(r.reviewProjectsReportUnavailable);
                }
            } else {
                const a = c.data.agendas;
                if (a.state === 'failed') parts.push(r.reviewAgendasUnavailable);
                else if (a.state === 'ok') count(a.value.length, r.reviewOpenAgendas);
            }
        }
        // Two things are counted here, so "nothing is open" is never said: the heading already says it is everything.
        if (parts.length > 0) say(r.reviewStillOpen.replace('{parts}', () => parts.join(', ')));
    }

    const nav = root.createDiv({ cls: 'ai-organiser-review-nav' });
    if (end) {
        if (total > 0) button(nav, r.reviewBack, () => c.act.back(), '', 'nav|back');
        button(nav, r.reviewFinish, () => c.act.finish(), 'mod-cta', 'nav|finish');
    }
    else {
        if (c.at > 0) button(nav, r.reviewBack, () => c.act.back(), '', 'nav|back');
        button(nav, r.reviewNext, () => c.act.next(), 'mod-cta', 'nav|next');
    }
    return { release: () => { for (const f of cleanups.splice(0)) f(); root.remove(); }, heading };
}
