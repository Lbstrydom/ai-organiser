// @vitest-environment happy-dom
/** A shared task list as rows: what a field says about itself, dates that can be read two ways, and what is refused. All made up. */
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { claimedDay, namedDays, readDates, resolveDate } from '../src/services/meetingPipeline/meetingDocs/taskDates';
import { eligible, guessColumns, listSays, looksLikePlanner, rowsFromPicture, rowsFromSheet, type ListColumns, type TaskList } from '../src/services/meetingPipeline/meetingDocs/taskList';
import { readWorkbook } from '../src/services/meetingPipeline/meetingDocs/sheetReader';
import { plannerBook } from './helpers/taskListOffCases';

const sheetOf = async (bytes: Uint8Array) => {
    const read = await readWorkbook(bytes);
    if (!read.ok) throw new Error(read.error);
    return read.value.places[0];
};
const listOf = async (bytes: Uint8Array, columns?: ListColumns): Promise<TaskList> => {
    const place = await sheetOf(bytes);
    const rows = rowsFromSheet(place, columns ?? guessColumns(place.sheet!.headings) as ListColumns);
    if (!rows.ok) throw new Error(rows.error);
    return rows.value;
};
const book = (rows: unknown[][], change?: (s: XLSX.WorkSheet) => void): Uint8Array => {
    const wb = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    change?.(sheet);
    XLSX.utils.book_append_sheet(wb, sheet, 'S');
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', cellStyles: true }) as ArrayBuffer);
};
const day = (text: string, meeting: string | null, claimed?: string) => resolveDate(text, claimedDay(claimed ?? text), meeting);

describe('a list from Excel', () => {
    it('reads a Planner export with its named fields', async () => {
        const list = await listOf(plannerBook([
            ['t1', 'Training plan', 'Team', 'In progress', 'Anna Example;Ben Example', '01/20/2027', 'Blue', 'x'.repeat(700)],
            ['t2', 'Price list', 'Team', 'Not started', '', '', '', ''],
            ['t3', 'Old task', 'Done pile', 'Completed', 'Ben Example', '13/12/2026', '', ''],
        ]));
        expect(list.rows[0]).toMatchObject({ key: 'K1', name: 'Training plan', owners: { form: 'value', value: ['Anna Example', 'Ben Example'] }, state: { value: 'in-progress' }, bucket: 'Team', labels: 'Blue', taskId: 't1' });
        expect(list.rows[0].notes).toHaveLength(200);
        expect(list.rows[1]).toMatchObject({ owners: { form: 'empty' }, due: { form: 'empty' }, state: { value: 'open' } });
        expect(listSays(list.rows[1])).toBe('nobody · no date · Not started');
        expect(list.twoWays).toBe(true);
    });

    it('is called Planner only with all four headings', () => {
        expect(looksLikePlanner(['Task ID', 'Task Name', 'Bucket Name', 'Progress', 'Due date'])).toBe(true);
        expect(looksLikePlanner(['Task Name', 'Bucket Name', 'Progress', 'Assigned To', 'Due date'])).toBe(false);
        expect(looksLikePlanner(['Title', 'Status', 'Assigned To'])).toBe(false);
        expect(looksLikePlanner(['Task ID', 'Task Name', 'Task Name', 'Bucket Name', 'Progress'])).toBe(false);
    });

    it('leaves unknown headings to the person, and a doubled heading to nobody', async () => {
        const place = await sheetOf(book([['Aufgabe', 'Wer', 'Bis'], ['Plan', 'Anna', '20.01.2027']]));
        expect(guessColumns(place.sheet!.headings).task).toBeUndefined();
        expect((await listOf(book([['Aufgabe', 'Wer', 'Bis'], ['Plan', 'Anna', '20.01.2027']]), { task: 'Aufgabe', who: 'Wer', due: 'Bis' })).rows[0])
            .toMatchObject({ name: 'Plan', due: { value: { y: 2027, m: 1, d: 20 } }, state: { form: 'not-shown' } });
        const twice = await sheetOf(book([['Task', 'Owner', 'Owner'], ['Plan', 'Anna', 'Ben']]));
        expect(guessColumns(twice.sheet!.headings)).toEqual({ task: 'Task' });
        expect(rowsFromSheet(twice, { task: 'Task', who: 'Owner' })).toMatchObject({ ok: true, value: { rows: [{ owners: { form: 'not-shown' } }] } });
        expect(rowsFromSheet(twice, { task: 'Owner' })).toEqual({ ok: false, error: 'meeting-tasks-no-column' });
    });

    it('refuses a sheet of which rows were not read, and takes one with a long description or a filter', async () => {
        const long = await sheetOf(book([['Task', 'Owner'], ...Array.from({ length: 1001 }, (_, i) => [`task ${i}`, 'Anna'])]));
        expect(rowsFromSheet(long, { task: 'Task' })).toEqual({ ok: false, error: 'meeting-tasks-not-whole' });
        const filtered = await listOf(book([['Task', 'Description'], ['Plan', 'y'.repeat(900)], ['Hidden', 'x']], (s) => { s['!rows'] = [{}, {}, { hidden: true }]; }));
        expect(filtered).toMatchObject({ partial: true, hiddenRows: 1 });
        expect(filtered.rows).toHaveLength(1);
        const formula = await sheetOf(book([['Task', 'Owner'], ['Plan', 'A'], ['x', 'B']], (s) => { s.A3 = { t: 'n', f: '1+1' } as XLSX.CellObject; }));
        expect(rowsFromSheet(formula, { task: 'Task' })).toEqual({ ok: false, error: 'meeting-tasks-not-whole' });
    });

    it('skips a repeated heading row, counts rows without a name, and joins one task id', async () => {
        const list = await listOf(book([['Task ID', 'Task', 'Owner', 'Status'], ['1', 'Plan', 'Anna', 'Open'], ['Task ID', 'Task', 'Owner', 'Status'], ['2', null, 'Ben', 'Open'], ['1', 'Plan', 'Ben', 'Open'], ['3', 'Plan', 'Ben', 'waiting for goods']]));
        expect(list.unnamed).toBe(1);
        expect(list.rows.map((r) => [r.key, r.name, r.owners.form, r.state.form])).toEqual([['K1', 'Plan', 'unclear', 'value'], ['K2', 'Plan', 'value', 'unclear']]);
    });
});

describe('dates of a column', () => {
    const forms = (...texts: string[]) => readDates(texts).dates.map((d) => (d === 'unclear' ? d : `${d.day.y ?? ''}-${d.day.m}-${d.day.d}`));
    it('takes the order from the dates that work one way, wherever they stand', () => {
        expect(forms('03/04/2027', '20/01/2027')).toEqual(['2027-4-3', '2027-1-20']);
        expect(forms('01/20/2027', '03/04/2027')).toEqual(['2027-1-20', '2027-3-4']);
        expect(forms('03/04/2027', '05/05/2027')).toEqual(['unclear', '2027-5-5']);
        expect(forms('03/04/2027', '20/01/2027', '01/20/2027')).toEqual(['unclear', '2027-1-20', '2027-1-20']);
    });
    it('reads the certain forms and refuses days that do not exist', () => {
        expect(forms('2027-01-20', '3.4.2027', '20 Jan 2027', 'January 20', '31/02/2027', 'next week', '12/31/2026 10:00:00 AM', '2027-02-30'))
            .toEqual(['2027-1-20', '2027-4-3', '2027-1-20', '-1-20', 'unclear', 'unclear', '2026-12-31', 'unclear']);
    });
});

describe('dates in the talk', () => {
    it('finds days with their month, and nothing else', () => {
        expect(namedDays('I need until the 3rd of February')).toEqual([{ m: 2, d: 3 }]);
        expect(namedDays('January 20, 2027 or so')).toEqual([{ y: 2027, m: 1, d: 20 }]);
        expect(namedDays('bis zum 20. Januar')).toEqual([{ m: 1, d: 20 }]);
        expect(namedDays('20. tammikuuta')).toEqual([{ m: 1, d: 20 }]);
        expect(namedDays('am 20.1. ist Schluss')).toEqual([{ m: 1, d: 20 }]);
        expect(namedDays('end of January, 20 percent, about 5 people, in May 20 % more')).toEqual([]);
        expect(namedDays('not 20 January but 3 February')).toHaveLength(2);
    });

    it.each([
        ['20 January', '2027-01-12', { certain: { y: 2027, m: 1, d: 20 } }],
        ['5 January', '2026-12-20', { certain: { y: 2027, m: 1, d: 5 } }],
        ['12 January', '2027-01-12', { certain: { y: 2027, m: 1, d: 12 } }],
        ['7 January', '2027-01-12', { question: 'past' }],
        ['20 December', '2027-01-12', { question: 'past' }],
        ['20 August', '2027-01-12', { question: 'past' }],
        ['29 February', '2027-01-12', { question: 'far' }],
        ['20 January', null, { question: 'no-meeting-day' }],
        ['20 December 2027', '2027-01-12', { certain: { y: 2027, m: 12, d: 20 } }],
    ] as const)('%s said on %s', (said, on, expected) => expect(day(said, on)).toMatchObject(expected));

    it('believes the words, not the model', () => {
        expect(day('probably end of the month', '2027-01-12', '2027-01-31')).toEqual({ question: 'not-said', likely: { y: 2027, m: 1, d: 31 } });
        expect(day('until 20 January', '2027-01-12', '2027-01-21')).toMatchObject({ question: 'not-said' });
        expect(day('20 January, no, 3 February', '2027-01-12', '02-03')).toMatchObject({ question: 'not-said' });
        expect(claimedDay('soon')).toBeNull();
    });
});

describe('a list from a picture', () => {
    const answer = (rows: unknown[], more: Record<string, unknown> = {}, pieces = 2) => rowsFromPicture({ p: 'P1', shows: ['due'], rows, complete: true, ...more }, 'P1', false, pieces);
    it('keeps empty, not shown and unreadable apart, and gives an overlapping row once', () => {
        const list = answer([{ task: 'Plan', due: '20 Jan', list: 'Team' }, { task: 'Plan', due: '20 Jan', list: 'Team' }, { task: 'Plan', due: '' }, { task: 'Labels', due: '[unreadable]' }, { due: 'x' }]);
        if (!list.ok) throw new Error(list.error);
        expect(list.value.rows.map((r) => [r.name, r.due.form, r.owners.form])).toEqual([['Plan', 'value', 'not-shown'], ['Plan', 'empty', 'not-shown'], ['Labels', 'unclear', 'not-shown']]);
        expect(list.value).toMatchObject({ partial: true, unnamed: 1 });
    });
    it('keeps two equal rows of one picture as two tasks', () => {
        const list = answer([{ task: 'Plan', due: '20 Jan' }, { task: 'Plan', due: '20 Jan' }], {}, 1);
        expect(list.ok && list.value.rows.map((r) => r.key)).toEqual(['K1', 'K2']);
    });
    it('does not take a part of the picture for the whole', () => {
        expect(answer([{ task: 'Plan' }], { complete: false })).toEqual({ ok: false, error: 'meeting-tasks-picture-more' });
        expect(answer([{ task: 'Plan' }], { complete: undefined })).toEqual({ ok: false, error: 'meeting-tasks-picture-more' });
        expect(rowsFromPicture(null, 'P1', true)).toEqual({ ok: false, error: 'meeting-tasks-picture-more' });
        expect(rowsFromPicture({ rows: 'x' }, 'P1', false)).toEqual({ ok: false, error: 'meeting-docs-pictures-failed' });
    });
});

describe('cells without words', () => {
    it('are empty fields, and tasks without an id stay apart', async () => {
        const list = await listOf(plannerBook([[' ', 'Plan', 'X', ' ', '', ' ', '', ' '], [' ', 'Labels', 'X', 'Not started', '', '', '', '']]));
        expect(list.rows.map((r) => [r.name, r.taskId])).toEqual([['Plan', undefined], ['Labels', undefined]]);
        expect([list.rows[0].owners.form, list.rows[0].due.form, list.rows[0].state.form]).toEqual(['empty', 'empty', 'empty']);
    });
});

describe('which tasks are compared', () => {
    it('leaves out only what is certainly completed, kept out or in another bucket, and counts it', async () => {
        const list = await listOf(plannerBook([
            ['1', 'A', 'X', 'Completed', '', '', '', ''], ['2', 'B', 'X', 'Not started', '', '', '', ''], ['3', 'C', 'Y', 'who knows', '', '', '', ''],
            ['4', 'salaries', 'X', 'Not started', '', '', '', ''], ['5', 'E', 'Z', '', '', '', '', ''],
        ]));
        const of = (completed: boolean, buckets: string[] | null) => eligible(list.rows, { completed, buckets }, (r) => r.name === 'salaries');
        expect(of(false, null)).toMatchObject({ completed: 1, keptOut: 1, otherBuckets: 0, noState: 2 });
        expect(of(false, null).open.map((r) => r.name)).toEqual(['B', 'C', 'E']);
        expect(of(false, ['Y']).open.map((r) => r.name)).toEqual(['C']);
        expect(of(false, ['Y'])).toMatchObject({ otherBuckets: 2 });
        expect(of(false, ['Y']).all.map((r) => r.name)).toEqual(['A', 'B', 'C', 'E']);
        expect(of(true, null).open).toHaveLength(4);
    });
});
