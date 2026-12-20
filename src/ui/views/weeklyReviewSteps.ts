/**
 * The steps of the weekly review, drawn into the waiting page from plain data. One step at a time, a fixed number, Next always possible. Drawing
 * writes nothing: only a button on a row does, for that row, and the page decides what it does. The heading takes the focus after Next and Back.
 */
import type { Translations } from '../../i18n/types';
import type { ProcessItem } from '../../services/process/processProjection';
import type { WaitingSnapshot } from '../../services/process/waitingModel';
import type { ReportItem } from '../../services/inboxSweep/sweepReport';
import { describeShortDay } from '../../services/rhythm/bringBackOn';
import { planSteps, stepSlice, STEP_ROWS, type StepId } from '../../services/rhythm/weeklyReviewModel';
import type { ReviewData } from '../../services/rhythm/weeklyReviewService';
import { renderActionRow, type ActionRowButton } from '../components/ActionRow';
import { listen } from '../utils/domUtils';
import { plural } from '../../utils/plural';

export interface ReviewInbox { summary: string; total: number }

export interface ReviewActions {
    next(): void; back(): void; finish(): void; showMore(id: StepId): void; goPage(): void; tryAgain(): void;
    open(path: string, heading?: string): void;
    bringNow(path: string): void;
    later(path: string): void;
    reviewActions(item: ProcessItem): void;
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
    shown: ReadonlyMap<StepId, number>;
    now: number;
    act: ReviewActions;
    /** The row whose button was just used: the focus goes to the same place in the list after the page is drawn again */
    focusRow?: number | null;
}

const meetingsToDecide = (snap: WaitingSnapshot): ProcessItem[] => (snap.groups.find((g) => g.group === 'meetings')?.items ?? []).filter((i) => i.route.type === 'meeting-review');

/** The steps there are for this data: a step whose source does not exist is left out, and the numbers count what is there. */
export function reviewSteps(snap: WaitingSnapshot, data: ReviewData, inbox: ReviewInbox | null): StepId[] {
    return planSteps({
        inbox: inbox !== null, setAside: true,
        meetings: snap.groups.some((g) => g.group === 'meetings'),
        waiting: data.waiting.state !== 'absent', projects: data.projects.state !== 'absent', agendas: data.agendas.state !== 'absent',
    });
}

const basename = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');

/** Draws the current step (or the end screen). Returns what to release and the heading to focus. */
export function renderReview(el: HTMLElement, c: ReviewContext): { release: () => void; heading: HTMLElement } {
    const r = c.t.rhythm;
    const cleanups: Array<() => void> = [];
    const steps = reviewSteps(c.snap, c.data, c.inbox);
    const total = steps.length;
    const root = el.createDiv({ cls: 'ai-organiser-review' });
    const top = root.createDiv({ cls: 'ai-organiser-review-top' });
    const end = c.at >= total;
    const id = end ? null : steps[Math.max(0, c.at)];
    const names: Record<StepId, string> = { inbox: r.reviewStepInbox, setAside: r.reviewStepSetAside, meetings: r.reviewStepMeetings, waiting: r.reviewStepWaiting, projects: r.reviewStepProjects, agendas: r.reviewStepAgendas };
    const heading = top.createEl('h4', { text: id ? names[id] : r.reviewEnd, cls: 'ai-organiser-review-heading', attr: { tabindex: '-1' } });
    if (id) top.createSpan({ text: r.reviewStepOf.replace('{n}', String(c.at + 1)).replace('{total}', String(total)), cls: 'ai-organiser-review-count', attr: { role: 'status' } });
    const body = root.createDiv({ cls: 'ai-organiser-review-body' });
    const button = (parent: HTMLElement, label: string, onClick: () => void, cls = ''): HTMLButtonElement => {
        const b = parent.createEl('button', { text: label, ...(cls ? { cls } : {}) });
        cleanups.push(listen(b, 'click', onClick));
        return b;
    };
    const say = (text: string, cls = ''): HTMLElement => body.createDiv({ text, cls: `setting-item-description ${cls}`.trim() });
    const rows = <T,>(list: readonly T[], step: StepId, draw: (item: T, at: number) => { title: string; detail?: string; actions: ActionRowButton[] }): void => {
        const { rows: shown, more } = stepSlice(list, c.shown.get(step) ?? STEP_ROWS);
        const ul = body.createEl('ul', { cls: 'ai-organiser-action-rows', attr: { 'aria-label': names[step] } });
        shown.forEach((item, at) => cleanups.push(renderActionRow(ul, draw(item, at))));
        if (more > 0) button(body, r.reviewShowMore, () => c.act.showMore(step), 'ai-organiser-process-more');
        if (c.focusRow != null) (ul.children[Math.min(c.focusRow, ul.children.length - 1)]?.querySelector('button') as HTMLElement | null)?.setAttribute('data-review-focus', '1');
    };
    const open = c.t.process.actions.open;

    if (id === 'inbox') {
        say(c.inbox && c.inbox.total > 0 ? c.inbox.summary : c.t.process.inboxEmpty);
        if (c.inbox && c.inbox.total > 0) button(body, r.reviewInboxGo, () => c.act.goPage());
    } else if (id === 'setAside') {
        const lines = [...c.snap.setAside].sort((a, b) => a.until.localeCompare(b.until) || a.title.localeCompare(b.title));
        if (lines.length === 0) say(r.reviewEmptySetAside);
        else rows(lines, 'setAside', (l) => ({ title: l.title, detail: r.reviewUntil.replace('{date}', describeShortDay(l.until, c.now)), actions: [
            { label: open, onClick: () => c.act.open(l.path) }, { label: r.reviewBringNow, onClick: () => c.act.bringNow(l.path) }, { label: c.t.process.actions.later, onClick: () => c.act.later(l.path) },
        ] }));
    } else if (id === 'meetings') {
        const items = meetingsToDecide(c.snap);
        if (items.length === 0) say(r.reviewEmptyMeetings);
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
                ...(l.source ? [{ label: open, onClick: () => c.act.open(l.source as string) }] : []), { label: r.agendaDone, onClick: () => c.act.doneLine(l, at) },
            ] }));
        }
    } else if (id === 'projects') {
        const p = c.data.projects;
        say(r.reviewProjectsNote);
        if (p.state === 'failed') {
            body.createDiv({ text: r.reviewProjectsFailed, cls: 'setting-item-description ai-organiser-capture-warning', attr: { role: 'status' } });
            button(body, r.reviewTryAgain, () => c.act.tryAgain());
        } else if (p.state === 'ok') {
            if (p.value.unchecked > 0) {
                body.createDiv({ text: plural(r.reviewProjectsUnchecked, p.value.unchecked), cls: 'setting-item-description ai-organiser-capture-warning', attr: { role: 'status' } });
                button(body, r.reviewTryAgain, () => c.act.tryAgain());
            }
            if (p.value.reportFailed) body.createDiv({ text: r.reviewProjectsReportFailed, cls: 'setting-item-description ai-organiser-capture-warning', attr: { role: 'status' } });
            if (p.value.rows.length === 0) say(r.reviewEmptyProjects);
            else rows(p.value.rows, 'projects', (project) => ({ title: basename(project.notePath), detail: project.folder, actions: [
                { label: open, onClick: () => c.act.open(project.notePath) }, { label: c.t.process.actions.later, onClick: () => c.act.later(project.notePath) },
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
                { label: r.agendaOpen, onClick: () => c.act.open(person.path, 'Agenda') }, { label: r.agendaNextMeeting, onClick: () => c.act.later(person.path) },
            ] }));
        }
    } else {
        // The end: what is still open, by number. A report that could not be read is said so, never a number.
        const parts: string[] = [];
        const w = c.data.waiting;
        if (w.state === 'failed') parts.push(r.reviewWaitingUnchecked);
        else if (w.state === 'ok' && w.value.length > 0) parts.push(plural(r.reviewOpenWaiting, w.value.length));
        const p = c.data.projects;
        if (p.state === 'failed') parts.push(r.reviewProjectsUnavailable);
        else if (p.state === 'ok' && p.value.rows.length > 0) parts.push(plural(r.reviewOpenProjects, p.value.rows.length));
        if (p.state === 'ok' && p.value.unchecked > 0) parts.push(plural(r.reviewOpenUnchecked, p.value.unchecked));
        if (c.data.agendas.state === 'failed') parts.push(r.reviewAgendasUnavailable);
        say(parts.length > 0 ? r.reviewStillOpen.replace('{parts}', () => parts.join(', ')) : r.reviewNothingOpen);
    }

    const nav = root.createDiv({ cls: 'ai-organiser-review-nav' });
    if (end) {
        if (total > 0) button(nav, r.reviewBack, () => c.act.back());
        button(nav, r.reviewFinish, () => c.act.finish(), 'mod-cta');
    }
    else {
        if (c.at > 0) button(nav, r.reviewBack, () => c.act.back());
        button(nav, r.reviewNext, () => c.act.next(), 'mod-cta');
    }
    return { release: () => { for (const f of cleanups.splice(0)) f(); root.remove(); }, heading };
}
