/**
 * A person's agenda in one row: "Anna: 4 topics to raise, waiting for 2 things", with Open (the note, at its Agenda heading) and, where the
 * caller wants it, Next meeting…. "Waiting for 2 things" folds open to the report lines, oldest first, each with Open (its source note) and
 * Done (ticks that line in the sweep report only). Topics are ticked in the note itself. The text is made elsewhere (one function), so every
 * place says the same words.
 */
import type { ReportItem } from '../../services/inboxSweep/sweepReport';
import { renderLaterChoices, type LaterChoicesText } from './LaterChoices';
import { listen } from '../utils/domUtils';
import { plural } from '../../utils/plural';

export interface PersonAgendaRowText { open: string; done: string; waitingFold: string; nextMeeting: string }

export interface PersonAgendaRowOptions {
    text: string;
    labels: PersonAgendaRowText;
    waiting: readonly ReportItem[];
    /** A heading line above the text, e.g. "Last met 16 December: Budget sign-off" (Back today); drawn by the caller */
    extra?: (el: HTMLElement) => void;
    onOpen(): void;
    onOpenSource(source: string): void;
    /** Ticks one report line; the caller says what happened and reads again */
    onDone(item: ReportItem): void;
    next?: { later: LaterChoicesText; choices: { tomorrow: string; nextWeek: string }; min: string; onPick(day: string): void } | null;
}

export function renderPersonAgendaRow(host: HTMLElement, o: PersonAgendaRowOptions): () => void {
    const cleanups: Array<() => void> = [];
    const root = host.createDiv({ cls: 'ai-organiser-person-agenda' });
    root.createDiv({ cls: 'ai-organiser-person-agenda-text', text: o.text });
    o.extra?.(root);
    const actions = root.createDiv({ cls: 'ai-organiser-person-agenda-actions' });
    const button = (parent: HTMLElement, label: string, onClick: () => void, cls = ''): HTMLButtonElement => {
        const b = parent.createEl('button', { text: label, ...(cls ? { cls } : {}) });
        cleanups.push(listen(b, 'click', onClick));
        return b;
    };
    button(actions, o.labels.open, () => o.onOpen());
    if (o.next) {
        const next = o.next;
        let later: HTMLElement | null = null;
        button(actions, o.labels.nextMeeting, () => {
            if (later) return;
            later = root.createDiv();
            renderLaterChoices(later, { text: next.later, choices: next.choices, min: next.min, button: (p, l, c, cls) => button(p, l, c, cls), onPick: (day) => next.onPick(day) });
        });
    }
    cleanups.push(renderWaitingFold(root, o.waiting, o.labels, (s) => o.onOpenSource(s), (i) => o.onDone(i)));
    return () => { for (const c of cleanups.splice(0)) c(); root.remove(); };
}

/** "Waiting for 2 things", folded: the report lines oldest first, each with Open (its source note) and Done (ticks that line in the sweep report only). */
export function renderWaitingFold(host: HTMLElement, waiting: readonly ReportItem[], labels: PersonAgendaRowText, onOpenSource: (source: string) => void, onDone: (item: ReportItem) => void): () => void {
    if (waiting.length === 0) return () => undefined;
    const cleanups: Array<() => void> = [];
    const fold = host.createEl('details', { cls: 'ai-organiser-person-agenda-waiting' });
    fold.createEl('summary', { text: plural(labels.waitingFold, waiting.length) });
    const list = fold.createEl('ul');
    for (const item of waiting) {
        const li = list.createEl('li');
        li.createSpan({ text: item.text });
        const row = li.createSpan({ cls: 'ai-organiser-person-agenda-actions' });
        if (item.source) { const b = row.createEl('button', { text: labels.open }); cleanups.push(listen(b, 'click', () => onOpenSource(item.source as string))); }
        const d = row.createEl('button', { text: labels.done });
        cleanups.push(listen(d, 'click', () => onDone(item)));
    }
    return () => { for (const c of cleanups.splice(0)) c(); fold.remove(); };
}
