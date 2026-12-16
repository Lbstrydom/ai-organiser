/**
 * A team's shared task list as rows with named fields (pure), from an Excel sheet or from what AI read on a screenshot. A field says
 * whether it was read, is empty, is not shown by the source or cannot be read: only the first two are ever compared with the talk.
 */
import { err, ok, type Result } from '../../../core/result';
import type { Place, RowCell } from './documentTypes';
import { dayText, readDates, type Day, type ListDate } from './taskDates';

export const MAX_LIST_NOTES = 200;

export type Field<T> =
    | { form: 'value'; value: T; text: string }
    | { form: 'empty' }
    /** The source has no such column. */
    | { form: 'not-shown' }
    | { form: 'unclear'; text: string };
export type TaskState = 'open' | 'in-progress' | 'done';

export interface TaskRow {
    key: string;
    name: string;
    owners: Field<string[]>;
    due: Field<Day>;
    state: Field<TaskState>;
    bucket: string;
    labels: string;
    notes: string;
    taskId?: string;
    from: 'excel' | 'picture';
}

/** The columns of a sheet, by heading. */
export interface ListColumns { task: string; who?: string; due?: string; state?: string }
export const COLUMN_KEYS = ['task', 'who', 'due', 'state'] as const;

/**
 * Headings as Microsoft Planner is expected to export them, and common ones of other tools. Not yet checked against a real export: what
 * is not recognised is chosen by the person.
 */
const KNOWN: Record<(typeof COLUMN_KEYS)[number] | 'bucket' | 'labels' | 'notes' | 'id', readonly string[]> = {
    task: ['task name', 'task', 'task title', 'title', 'name', 'summary', 'subject'],
    who: ['assigned to', 'assignments', 'assignee', 'assignees', 'owner', 'owners', 'responsible', 'who'],
    due: ['due date', 'due', 'deadline', 'finish date', 'end date'],
    state: ['progress', 'status', 'state'],
    bucket: ['bucket name', 'bucket', 'list', 'section', 'group'],
    labels: ['labels', 'label', 'tags'],
    notes: ['description', 'notes'],
    id: ['task id'],
};
const PLANNER = ['task id', 'task name', 'bucket name', 'progress'];

const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');
/** Headings that stand once: a cell of a doubled heading cannot be told from the other. */
export const usableHeadings = (headings: readonly string[]): string[] => headings.filter((h) => headings.filter((x) => norm(x) === norm(h)).length === 1);
const find = (headings: readonly string[], known: readonly string[]): string | undefined => {
    for (const k of known) { const at = headings.find((h) => norm(h) === k); if (at !== undefined) return at; }
    return undefined;
};

/** All four, each once. Anything less is "a shared list", whatever the file is called. */
export const looksLikePlanner = (headings: readonly string[]): boolean => PLANNER.every((p) => usableHeadings(headings).some((h) => norm(h) === p));

/** What is recognised; without a task column the person chooses. */
export function guessColumns(headings: readonly string[]): Partial<ListColumns> {
    const usable = usableHeadings(headings);
    const out: Partial<ListColumns> = {};
    for (const key of COLUMN_KEYS) { const h = find(usable, KNOWN[key]); if (h !== undefined) out[key] = h; }
    return out;
}

const STATES: ReadonlyArray<readonly [TaskState, RegExp]> = [
    ['done', /^(?:completed?|done|closed|finished|resolved|100 ?%)$/],
    ['open', /^(?:not started|open|to ?do|new|backlog|0 ?%)$/],
    ['in-progress', /^(?:in progress|started|doing|active|ongoing|[1-9]\d? ?%)$/],
];
export const readState = (text: string): TaskState | null => STATES.find(([, words]) => words.test(norm(text)))?.[0] ?? null;

const named = <T>(text: string, value: T | null): Field<T> => (value === null ? { form: 'unclear', text } : { form: 'value', value, text });
const dateField = (text: string, date: ListDate): Field<Day> => (date === 'unclear' ? { form: 'unclear', text } : { form: 'value', value: date.day, text: dayText(date.day) });

export interface TaskList {
    rows: TaskRow[];
    /** Day and month in both orders in one column. */
    twoWays: boolean;
    /** Rows with something in them and no task name. */
    unnamed: number;
    /** Rows hidden in Excel, or a picture: the list has or may have more tasks than these. */
    partial: boolean;
    hiddenRows: number;
    hiddenColumns: number;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Two rows with one task id are one task; a field in which they differ cannot be relied on. */
function joinById(rows: TaskRow[]): TaskRow[] {
    const out: TaskRow[] = [];
    const byId = new Map<string, TaskRow>();
    for (const row of rows) {
        const first = row.taskId === undefined ? undefined : byId.get(row.taskId);
        if (!first) { out.push(row); if (row.taskId !== undefined) byId.set(row.taskId, row); continue; }
        const differ = <T>(a: Field<T>, b: Field<T>): Field<T> => (same(a, b) ? a : { form: 'unclear', text: [a, b].map((x) => ('text' in x ? x.text : '-')).join(' / ') });
        if (first.name !== row.name) first.name = `${first.name} / ${row.name}`;
        first.owners = differ(first.owners, row.owners);
        first.due = differ(first.due, row.due);
        first.state = differ(first.state, row.state);
    }
    return out;
}
const keyed = (rows: TaskRow[]): TaskRow[] => rows.map((r, i) => ({ ...r, key: `K${i + 1}` }));

/** The chosen sheet as tasks. Refused when any of it was not read: a task missing without a word would look like one nobody spoke about. */
export function rowsFromSheet(place: Place, columns: ListColumns): Result<TaskList> {
    const facts = place.sheet;
    if (!facts || facts.rowsNotRead + facts.columnsNotRead + facts.mergesNotRead > 0) return err('meeting-tasks-not-whole');
    const usable = usableHeadings(facts.headings);
    if (!usable.includes(columns.task)) return err('meeting-tasks-no-column');
    const has = (heading: string | undefined): heading is string => heading !== undefined && usable.includes(heading);
    const other = (k: keyof typeof KNOWN): string | undefined => find(usable.filter((h) => !Object.values(columns).includes(h)), KNOWN[k]);
    const [bucket, labels, notes, id] = [other('bucket'), other('labels'), other('notes'), other('id')];

    const cellsOf = (cells: readonly RowCell[]) => (heading: string | undefined): RowCell | undefined => cells.find((c) => c.heading === heading);
    const raw: Array<{ at: (h: string | undefined) => RowCell | undefined; name: string }> = [];
    let unnamed = 0;
    for (const part of place.parts) {
        const at = cellsOf(part.cells ?? []);
        const name = at(columns.task);
        if (name?.unread) return err('meeting-tasks-not-whole');
        // The heading row once more, as some exports repeat it.
        if ((part.cells ?? []).length > 1 && (part.cells ?? []).every((c) => norm(c.text) === norm(c.heading))) continue;
        if (!name || name.text.trim() === '') { unnamed++; continue; }
        raw.push({ at, name: name.text.trim() });
    }
    const dueCells = raw.map((r) => r.at(columns.due));
    const texts = dueCells.map((c) => (c && c.date === undefined && !c.unread ? c.text.trim() : ''));
    const written = texts.filter((t) => t !== '');
    const { dates, twoWays } = readDates(written);
    let nth = 0;
    const dues = dueCells.map((c, i): Field<Day> => {
        const date = texts[i] === '' ? null : dates[nth++];
        if (!has(columns.due)) return { form: 'not-shown' };
        if (!c || (!c.unread && c.date === undefined && c.text.trim() === '')) return { form: 'empty' };
        if (c.unread) return { form: 'unclear', text: c.text };
        if (c.date !== undefined) return dateField(c.text, readDates([c.date]).dates[0]);
        return dateField(c.text, date ?? 'unclear');
    });
    const field = <T>(cell: RowCell | undefined, heading: string | undefined, read: (text: string) => T | null): Field<T> => {
        if (!has(heading)) return { form: 'not-shown' };
        if (!cell || (!cell.unread && cell.text.trim() === '')) return { form: 'empty' };
        return cell.unread ? { form: 'unclear', text: cell.text } : named(cell.text, read(cell.text));
    };
    const idOf = (cell: RowCell | undefined): string => (cell && !cell.unread ? cell.text.trim() : '');
    const rows = raw.map((r, i): TaskRow => ({
        key: '', name: r.name, from: 'excel', due: dues[i],
        owners: field(r.at(columns.who), columns.who, (t) => splitNames(t)),
        state: field(r.at(columns.state), columns.state, readState),
        bucket: r.at(bucket)?.text ?? '', labels: r.at(labels)?.text ?? '', notes: (r.at(notes)?.text ?? '').slice(0, MAX_LIST_NOTES),
        ...(idOf(r.at(id)) === '' ? {} : { taskId: idOf(r.at(id)) }),
    }));
    if (rows.length === 0) return err('meeting-tasks-no-tasks');
    return ok({ rows: keyed(joinById(rows)), twoWays, unnamed, partial: facts.hiddenRows > 0, hiddenRows: facts.hiddenRows, hiddenColumns: facts.hiddenColumns });
}

const splitNames = (text: string): string[] | null => {
    const names = text.split(/[;\n]| \/ /).map((n) => n.trim()).filter((n) => n !== '');
    return names.length > 0 ? names : null;
};

// ---- from a picture --------------------------------------------------------------------------------------------------------------

const UNREADABLE = '[unreadable]';
export const PICTURE_FIELDS = ['who', 'due', 'state', 'list'] as const;

/** The answer for a screenshot of a list. `null`: not usable; `more`: the picture has tasks that were not read. */
export function rowsFromPicture(json: unknown, id: string, truncated: boolean, pieces = 1): Result<TaskList> {
    const answer = (json ?? {}) as { p?: unknown; shows?: unknown; rows?: unknown; complete?: unknown };
    if (truncated) return err('meeting-tasks-picture-more');
    if (answer.p !== id || !Array.isArray(answer.rows) || !Array.isArray(answer.shows)) return err('meeting-docs-pictures-failed');
    if (answer.complete !== true) return err('meeting-tasks-picture-more');
    const shows = new Set(answer.shows);
    const clean = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
    const field = <T>(key: string, text: string, read: (t: string) => T | null): Field<T> => {
        if (text === '') return shows.has(key) ? { form: 'empty' } : { form: 'not-shown' };
        return text.includes(UNREADABLE) ? { form: 'unclear', text } : named(text, read(text));
    };
    const entries = answer.rows.flatMap((r) => {
        const row = (r ?? {}) as Record<string, unknown>;
        const name = clean(row.task);
        if (name === '') return [];
        const who = Array.isArray(row.who) ? row.who.map(clean).filter((x) => x !== '').join('; ') : clean(row.who);
        return [{ name, who, due: clean(row.due), state: clean(row.state), list: clean(row.list) }];
    });
    const unnamed = answer.rows.length - entries.length;
    const written = entries.filter((e) => e.due !== '' && !e.due.includes(UNREADABLE));
    const { dates, twoWays } = readDates(written.map((e) => e.due));
    const rows: TaskRow[] = [];
    for (const e of entries) {
        const at = written.indexOf(e);
        const row: TaskRow = {
            key: '', name: e.name, from: 'picture',
            owners: field('who', e.who, splitNames),
            due: at >= 0 ? dateField(e.due, dates[at]) : field<Day>('due', e.due, () => null),
            state: field('state', e.state, readState),
            bucket: e.list.includes(UNREADABLE) ? '' : e.list, labels: '', notes: '',
        };
        // Pieces of one screenshot overlap, so an equal row is the same task. In a single picture two equal rows are two tasks.
        if (pieces === 1 || !rows.some((r) => same(r, row))) rows.push(row);
    }
    if (rows.length === 0) return err('meeting-tasks-no-tasks');
    return ok({ rows: keyed(rows), twoWays, unnamed, partial: true, hiddenRows: 0, hiddenColumns: 0 });
}

// ---- which rows are compared -------------------------------------------------------------------------------------------------------

export const isDone = (row: TaskRow): boolean => row.state.form === 'value' && row.state.value === 'done';

export interface ListChoice {
    /** Completed tasks too. */
    completed: boolean;
    /** The buckets to compare; null: all. */
    buckets: readonly string[] | null;
}
export interface Eligible {
    /** Compared with the talk. */
    open: TaskRow[];
    /** All tasks of the file that may be sent: the names the note's actions are compared with. */
    all: TaskRow[];
    completed: number;
    keptOut: number;
    otherBuckets: number;
    /** Compared, and the list does not say whether they are completed. */
    noState: number;
}

/** The one place that says which tasks are compared. A task whose state is not known is. */
export function eligible(rows: readonly TaskRow[], choice: ListChoice, keptOut: (row: TaskRow) => boolean): Eligible {
    const all = rows.filter((r) => !keptOut(r));
    const wanted = all.filter((r) => choice.completed || !isDone(r));
    const open = wanted.filter((r) => choice.buckets === null || choice.buckets.includes(r.bucket));
    return {
        open, all, completed: choice.completed ? 0 : all.filter(isDone).length, keptOut: rows.length - all.length,
        otherBuckets: wanted.length - open.length, noState: open.filter((r) => r.state.form !== 'value').length,
    };
}

/** Everything of a row that would be sent, for the keep-out words. */
export const wordsOfRow = (r: TaskRow): string => [r.name, r.bucket, r.labels, r.notes, ...[r.owners, r.due, r.state].map((f) => ('text' in f ? f.text : ''))].join('\n');

/** "Anna · 2027-01-15 · In progress": the list's own words. */
export const listSays = (r: TaskRow): string => [
    r.owners.form === 'empty' ? 'nobody' : r.owners,
    r.due.form === 'empty' ? 'no date' : r.due,
    r.state,
].map((f) => (typeof f === 'string' ? f : 'text' in f ? f.text : '')).filter((t) => t !== '').join(' · ');
