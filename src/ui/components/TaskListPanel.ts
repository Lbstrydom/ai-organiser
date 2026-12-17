/**
 * A shared task list in the "Add documents to this meeting" window: its options before Send and its result afterwards. It draws and
 * collects what the person decides; what a row means is decided by `meetingDocs/`. Nothing here can create, change or send an action.
 */
import type { Translations } from '../../i18n/types';
import { plural } from '../../utils/plural';
import type { FoundList, ListDecision, ListFacts, ListOptions, PickedDocument } from '../../services/meetingPipeline/meetingDocs/meetingDocumentsService';
import {
    actionQuestionText, changeText, NOT_AMONG, NOT_FOUND, NOT_SURE, NOTHING_TO_CHANGE, PARTLY, PARTLY_SAYS, phrasesOf, PLEASE_CHECK, questionText, saidText,
} from '../../services/meetingPipeline/meetingDocs/taskBlock';
import { dayText } from '../../services/meetingPipeline/meetingDocs/taskDates';
import { COLUMN_KEYS, listSays, usableHeadings } from '../../services/meetingPipeline/meetingDocs/taskList';
import { withAnswers, type ActionResult, type Answer, type TaskResult } from '../../services/meetingPipeline/meetingDocs/taskVerdict';
import { formatClock } from '../../services/meetingPipeline/transcriptFile';

export interface PanelTools {
    t: Translations['meetingDocs'];
    say(code: string): string;
    checkbox(el: HTMLElement, label: string, control: string, checked: boolean, change: (on: boolean) => void): HTMLInputElement;
    button(el: HTMLElement, text: string, control: string, onClick: () => void): HTMLButtonElement;
    /** Listens for as long as what is drawn now stands. */
    on(el: HTMLElement, event: 'change' | 'input' | 'toggle', handler: () => void): void;
    redraw(): void;
}

// ---- before Send -----------------------------------------------------------------------------------------------------------------

function choose(el: HTMLElement, tools: PanelTools, label: string, control: string, options: ReadonlyArray<readonly [string, string]>, value: string, change: (v: string) => void): void {
    const wrap = el.createEl('label', { cls: 'ai-organiser-task-list-choice' });
    wrap.createSpan({ text: label });
    const select = wrap.createEl('select', { attr: { 'data-ctl': control } });
    for (const [v, text] of options) select.createEl('option', { text, attr: { value: v } });
    select.value = value;
    tools.on(select, 'change', () => { change(select.value); tools.redraw(); });
}

/** The options of a file that is ticked as a shared task list. `facts`: null for a screenshot, which is read only after Send. */
export function drawListOptions(el: HTMLElement, tools: PanelTools, picked: PickedDocument, options: ListOptions, facts: ListFacts | { error: string } | null, key: string, tooMany: boolean): void {
    const t = tools.t.tasks;
    el.createEl('p', { cls: 'setting-item-description', text: t.ownActions });
    if (facts === null) {
        el.createEl('p', { cls: 'setting-item-description', text: t.pictureHint });
        tools.checkbox(el, t.completedToo, `list-completed-${key}`, options.completed, (on) => { options.completed = on; tools.redraw(); });
        return;
    }
    const sheets = picked.doc.places.filter((p) => p.sheet);
    const headings = sheets.find((p) => p.n === options.sheet)?.sheet?.headings ?? [];
    const row = el.createDiv({ cls: 'ai-organiser-meeting-docs-line' });
    if (sheets.length > 1) {
        choose(row, tools, t.sheet, `list-sheet-${key}`, sheets.map((p) => [String(p.n), p.title] as const), String(options.sheet), (v) => {
            const place = sheets.find((p) => String(p.n) === v);
            if (!place) return;
            options.sheet = place.n;
            options.buckets = null;
        });
    }
    if (!('tool' in facts) || facts.tool !== 'planner') {
        const known = usableHeadings(headings);
        const labels = { task: t.columnTask, who: t.columnWho, due: t.columnDue, state: t.columnState };
        for (const column of COLUMN_KEYS) {
            const now = options.columns[column];
            choose(row, tools, labels[column], `list-${column}-${key}`, [['', t.notInList], ...known.map((h) => [h, h] as const)], now !== undefined && known.includes(now) ? now : '', (v) => {
                if (v === '') delete options.columns[column]; else options.columns[column] = v;
                options.buckets = null;
            });
        }
    }
    if ('error' in facts) {
        el.createEl('p', { cls: 'ai-organiser-plaud-error', text: tools.say(facts.error), attr: { role: 'alert' } });
        return;
    }
    el.createEl('p', { cls: 'setting-item-description', text: [plural(t.taskCount, facts.tasks), plural(t.completedCount, facts.completed), ...(facts.tool === 'planner' ? [t.plannerExport] : [])].join(' · ') });
    if (facts.completed > 0) tools.checkbox(el, `${t.completedToo} (${facts.completed})`, `list-completed-${key}`, options.completed, (on) => { options.completed = on; tools.redraw(); });
    const warnings = [
        ...(facts.noState > 0 ? [plural(t.noState, facts.noState)] : []), ...(facts.list.twoWays ? [t.twoWays] : []),
        ...(facts.list.hiddenRows > 0 ? [`${tools.t.leftOut} ${plural(tools.t.hiddenRowCount, facts.list.hiddenRows)}`] : []), ...(facts.list.unnamed > 0 ? [plural(t.unnamedRows, facts.list.unnamed)] : []),
    ];
    for (const w of warnings) el.createEl('p', { cls: 'setting-item-description', text: w });
    if (facts.buckets.length > 1) {
        const all = facts.buckets.map((b) => b.name);
        const details = el.createEl('details', { cls: 'ai-organiser-task-list-buckets' });
        details.open = tooMany || options.buckets !== null;
        details.createEl('summary', { text: `${t.buckets} (${options.buckets?.length ?? all.length} / ${all.length})`, attr: { 'data-ctl': `list-buckets-${key}` } });
        for (const [i, b] of facts.buckets.entries()) {
            tools.checkbox(details, `${b.name === '' ? t.noBucket : b.name} (${b.open})`, `list-bucket-${i}-${key}`, options.buckets?.includes(b.name) ?? true, (on) => {
                const next = all.filter((name) => (name === b.name ? on : options.buckets?.includes(name) ?? true));
                options.buckets = next.length === all.length ? null : next;
                tools.redraw();
            });
        }
    }
    el.createEl('p', { cls: 'setting-item-description', text: t.beforeMeeting });
}

// ---- the result --------------------------------------------------------------------------------------------------------------------

/** What the person decided on one list, and what they have typed and not used yet. */
export class ListChoices {
    readonly left = new Set<string>();
    readonly answers = new Map<string, Map<number, Answer>>();
    readonly drafts = new Map<string, string>();
    notFoundOpen = false;
    partlyOpen = false;

    /** Questions start unticked: a doubtful find goes into the note only when the person wants it there. */
    constructor(readonly list: FoundList) {
        for (const t of list.result.tasks) if (t.group === 'question') this.left.add(`t:${t.row.key}`);
        for (const a of list.result.actions) if (a.is === 'question') this.left.add(`a:${a.action.id}`);
    }
    get decision(): ListDecision { return { left: this.left, answers: this.answers }; }
    settled(t: TaskResult): TaskResult { return withAnswers(t, this.answers.get(t.row.key) ?? new Map<number, Answer>()); }
    counts(): { changes: number; questions: number } {
        const groups = this.list.result.tasks.map((t) => this.settled(t).group);
        return { changes: groups.filter((g) => g === 'change').length, questions: groups.filter((g) => g === 'question').length + this.list.result.actions.filter((a) => a.is === 'question').length };
    }
    /** Something is ticked, or there was nothing to tick and what needs no decision can go in. */
    get adds(): boolean {
        const ids = [...this.list.result.tasks.filter((t) => t.group !== 'not-found' && t.group !== 'not-sure').map((t) => `t:${t.row.key}`), ...this.list.result.actions.filter((a) => a.is !== 'partly').map((a) => `a:${a.action.id}`)];
        return ids.length === 0 || ids.some((id) => !this.left.has(id));
    }
    answer(key: string, question: number, a: Answer): void {
        this.answers.set(key, new Map([...(this.answers.get(key) ?? []), [question, a]]));
        this.left.delete(`t:${key}`);
    }
    undo(t: TaskResult): void {
        this.answers.delete(t.row.key);
        if (t.group === 'question') this.left.add(`t:${t.row.key}`);
    }
}

export function drawListResult(el: HTMLElement, tools: PanelTools, choices: ListChoices, key: string): void {
    const t = tools.t.tasks;
    const { list } = choices;
    const words = phrasesOf(list.tool);
    const box = el.createDiv({ cls: 'ai-organiser-task-list-result' });
    box.createEl('h4', { text: list.name });
    box.createEl('p', { cls: 'setting-item-description', text: `${words.untouched} ${t.ownActions}` });
    if (list.picture.length > 0) {
        box.createDiv({ cls: 'ai-organiser-plaud-warning', text: t.checkPicture });
        const shown = box.createDiv({ cls: 'ai-organiser-meeting-docs-screenshot', attr: { tabindex: '0' } });
        for (const p of list.picture) shown.createEl('img', { cls: 'ai-organiser-meeting-docs-picture', attr: { src: `data:${p.mediaType};base64,${p.base64}`, alt: list.name } });
    }
    const group = (title: string, count: number): HTMLElement => {
        const section = box.createDiv({ cls: 'ai-organiser-task-list-group' });
        section.createEl('h5', { text: `${title} (${count})` });
        return section;
    };
    const tick = (at: HTMLElement, id: string, label: string): void => {
        tools.checkbox(at, label, `list-row-${id}-${key}`, !choices.left.has(id), (on) => { if (on) choices.left.delete(id); else choices.left.add(id); tools.redraw(); });
    };
    const tasks = list.result.tasks.map((task) => ({ task, now: choices.settled(task) }));
    const of = (g: TaskResult['group']) => tasks.filter((x) => x.now.group === g);

    for (const [g, title] of [['change', words.change], ['question', PLEASE_CHECK]] as const) {
        if (of(g).length === 0) continue;
        const section = group(title, of(g).length);
        for (const { task, now } of of(g)) drawCard(section.createDiv({ cls: 'ai-organiser-meeting-docs-file' }), tools, choices, task, now, key, tick);
    }
    const spoken = of('same');
    if (spoken.length > 0) {
        const section = group(NOTHING_TO_CHANGE, spoken.length);
        for (const { task } of spoken) tick(section, `t:${task.row.key}`, `${task.row.name} (${task.at.map(formatClock).join(', ')})`);
    }
    if (!tasks.some((x) => x.now.group !== 'not-found' && x.now.group !== 'not-sure')) box.createEl('p', { text: t.nothingSpoken });

    const actions = (is: ActionResult['is']) => list.result.actions.filter((a) => a.is === is);
    if (actions('question').length > 0) {
        const section = group(`${PLEASE_CHECK}: ${t.actionsOfNote}`, actions('question').length);
        for (const a of list.result.actions) if (a.is === 'question') tick(section, `a:${a.action.id}`, `${a.action.text}: ${actionQuestionText(a)}`);
    }
    if (actions('not-in-list').length > 0) {
        const section = group(list.partial ? NOT_AMONG : words.notYet, actions('not-in-list').length);
        section.createEl('p', { cls: 'setting-item-description', text: t.notYetHint });
        for (const a of list.result.actions) if (a.is === 'not-in-list') tick(section, `a:${a.action.id}`, a.completed ? `${a.action.text} (${t.likeCompleted} ${a.completed.name})` : a.action.text);
    }
    if (actions('in-list').length > 0) {
        const section = group(words.already, actions('in-list').length);
        for (const a of list.result.actions) if (a.is === 'in-list') tick(section, `a:${a.action.id}`, `${a.action.text} = ${a.row.name}`);
    }
    if (list.result.actions.length === 0) box.createEl('p', { cls: 'setting-item-description', text: t.noActions });
    const unsure = of('not-sure');
    if (unsure.length > 0) box.createEl('p', { text: `${NOT_SURE}: ${unsure.map((x) => x.task.row.name).join('; ')}` });
    const folded = (title: string, control: string, open: 'notFoundOpen' | 'partlyOpen', rows: string[], says?: string): void => {
        if (rows.length === 0) return;
        const details = box.createEl('details');
        details.open = choices[open];
        tools.on(details, 'toggle', () => { choices[open] = details.open; });
        details.createEl('summary', { text: title, attr: { 'data-ctl': `${control}-${key}` } });
        if (says !== undefined) details.createEl('p', { cls: 'setting-item-description', text: says });
        const names = details.createEl('ul');
        for (const text of rows) names.createEl('li', { text });
    };
    const partly = list.result.actions.flatMap((a) => (a.is === 'partly' ? [`${a.action.text}: ${a.row.name}`] : []));
    folded(`${PARTLY}: ${plural(t.actionCount, partly.length)}`, 'list-partly', 'partlyOpen', partly, PARTLY_SAYS);
    const absent = of('not-found').map((x) => x.task.row.name);
    folded(`${NOT_FOUND}: ${plural(t.taskCount, absent.length)}`, 'list-absent', 'notFoundOpen', absent);
}

function drawCard(card: HTMLElement, tools: PanelTools, choices: ListChoices, task: TaskResult, now: TaskResult, key: string, tick: (at: HTMLElement, id: string, label: string) => void): void {
    const t = tools.t.tasks;
    const { row } = task;
    tick(card, `t:${row.key}`, row.name);
    card.createDiv({ cls: 'ai-organiser-text-muted', text: `${t.listSays} ${listSays(row)}` });
    for (const c of now.changes) {
        card.createDiv({ cls: 'ai-organiser-meeting-docs-text', text: `${t.said} ${saidText(c.said)}` });
        card.createEl('strong', { text: changeText(c) });
    }
    const answers = choices.answers.get(row.key);
    for (const [i, q] of task.questions.entries()) {
        if (answers?.has(i)) continue;
        const ctl = `${row.key}-${i}-${key}`;
        card.createDiv({ cls: 'ai-organiser-meeting-docs-text', text: `${t.said} ${saidText(q.said)}` });
        if (q.reason === 'many-places') card.createDiv({ cls: 'ai-organiser-text-muted', text: task.at.map(formatClock).join(', ') });
        card.createDiv({ cls: 'ai-organiser-task-list-question', text: questionText(q) });
        if (!q.can) continue;
        const line = card.createDiv({ cls: 'ai-organiser-meeting-docs-line' });
        const give = (a: Answer): void => { choices.answer(row.key, i, a); choices.drafts.delete(ctl); tools.redraw(); };
        if (q.can === 'confirm') { tools.button(line, t.yes, `list-yes-${ctl}`, () => give({ yes: true })).setAttribute('aria-label', `${t.yes}: ${row.name}`); continue; }
        const day = q.can === 'day';
        const input = line.createEl('input', { attr: { type: day ? 'date' : 'text', 'aria-label': `${day ? t.newDate : t.newOwner}: ${row.name}`, 'data-ctl': `list-value-${ctl}` } });
        // What was heard stands in the box; only the button makes a change of it.
        input.value = choices.drafts.get(ctl) ?? (day ? (q.day?.y === undefined ? '' : dayText(q.day)) : q.owner ?? '');
        const use = tools.button(line, day ? t.useDate : t.useName, `list-use-${ctl}`, () => {
            const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.value);
            if (!day && input.value.trim() !== '') give({ owner: input.value.trim() });
            else if (day && m) give({ day: { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } });
        });
        use.disabled = input.value.trim() === '';
        tools.on(input, 'input', () => { choices.drafts.set(ctl, input.value); use.disabled = input.value.trim() === ''; });
    }
    if (answers && answers.size > 0) tools.button(card.createDiv({ cls: 'ai-organiser-meeting-docs-line' }), t.undo, `list-undo-${row.key}-${key}`, () => { choices.undo(task); tools.redraw(); }).setAttribute('aria-label', `${t.undo}: ${row.name}`);
}
