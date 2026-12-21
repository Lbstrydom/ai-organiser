// @vitest-environment happy-dom
/** Excel workbooks as documents: rows under their headings, what is left out and said, and the rules that stay. Workbooks are made up. */
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { withoutDocuments } from '../src/services/meetingPipeline/meetingDocs/documentBlock';
import { readDocument, type ReaderPorts } from '../src/services/meetingPipeline/meetingDocs/documentReader';
import { MAX_SHEET_ROWS, readWorkbook, UNREAD_CELL } from '../src/services/meetingPipeline/meetingDocs/sheetReader';
import { MAX_COLS, MAX_SHEETS, extractSpreadsheet } from '../src/services/spreadsheetService';
import { NOTE, signal, world } from './helpers/meetingDocWorld';

type Sheets = Array<[string, XLSX.WorkSheet, boolean?]>;
function book(sheets: Sheets): Uint8Array {
    const wb = XLSX.utils.book_new();
    for (const [name, sheet] of sheets) XLSX.utils.book_append_sheet(wb, sheet, name);
    wb.Workbook = { Sheets: sheets.map(([, , hidden]) => ({ Hidden: hidden ? 1 : 0 })) };
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', cellStyles: true }) as ArrayBuffer);
}
const aoa = (rows: unknown[][]): XLSX.WorkSheet => XLSX.utils.aoa_to_sheet(rows);
const ok = async (bytes: Uint8Array) => {
    const read = await readWorkbook(bytes);
    if (!read.ok) throw new Error(read.error);
    return read.value;
};

/** Like an exported plan: a few lines above the headings, dates, percent, an empty column. */
function plan(): XLSX.WorkSheet {
    const sheet = aoa([
        ['Plan name', 'Example plan'],
        ['Date of export', 'today'],
        [],
        ['Task', 'Owner', 'Due', 'Done', 'Empty', 'Sum'],
        ['Order paint', 'Alex Example', null, 0.25],
        ['Book room', null, null, 1],
    ]);
    sheet.C5 = { t: 'n', v: 46100, z: 'm/d/yy' };
    sheet.F5 = { t: 'n', f: '1+1' } as XLSX.CellObject;
    sheet.D5 = { t: 'n', v: 0.25, z: '0%' };
    sheet.D6 = { t: 'n', v: 1234.5, z: '#,##0.00' };
    sheet['!ref'] = 'A1:F6';
    return sheet;
}

describe('reading a workbook', () => {
    it('gives each row its headings, values as shown, a real date as a date, and skips the empty', async () => {
        const doc = await ok(book([['Tasks', plan()]]));
        const place = doc.places[0];
        expect(place).toMatchObject({ n: 1, title: 'Tasks', sheet: { headings: ['Task', 'Owner', 'Due', 'Done', 'Empty', 'Sum'], linesAbove: 2, rows: 2, unreadCells: 1, complete: false } });
        expect(place.parts[0]).toMatchObject({ row: 5, text: `Task: Order paint; Owner: Alex Example; Due: 2026-03-19; Done: 25%; Sum: ${UNREAD_CELL}` });
        expect(place.parts[0].cells?.[2]).toEqual({ heading: 'Due', text: '2026-03-19', date: '2026-03-19' });
        expect(place.parts[1]).toMatchObject({ row: 6, text: 'Task: Book room; Done: 1,234.50' });
    });

    it('takes the wider row after an empty row as the headings', async () => {
        const doc = await ok(book([['S', aoa([['Plan name', 'Example plan'], ['Plan ID', 'x1'], [], ['Task', 'Owner', 'State'], ['order', 'Alex', 'open']])]]));
        expect(doc.places[0].parts.map((p) => p.text)).toEqual(['Task: order; Owner: Alex; State: open']);
    });

    it('does not call a time of day or a duration a date', async () => {
        const sheet = aoa([['Start', 'Spent', 'Due'], [0.5, 1.5, 46100]]);
        sheet.A2 = { t: 'n', v: 0.5, z: 'h:mm' };
        sheet.B2 = { t: 'n', v: 1.5, z: '[h]:mm' };
        sheet.C2 = { t: 'n', v: 46100, z: 'd-mmm' };
        const doc = await ok(book([['S', sheet]]));
        expect(doc.places[0].parts[0].cells?.map((c) => c.date)).toEqual([undefined, undefined, '2026-03-19']);
    });

    it('leaves hidden sheets, rows and columns out and counts them', async () => {
        const sheet = aoa([['Task', 'Secret', 'State'], ['one', 'x', 'open'], ['two', 'y', 'open'], ['three', 'z', 'done']]);
        sheet['!rows'] = [{}, {}, { hidden: true }];
        sheet['!cols'] = [{}, { hidden: true }];
        const doc = await ok(book([['Shown', sheet], ['Hidden', aoa([['a', 'b'], ['1', '2']]), true]]));
        expect(doc.counts).toMatchObject({ total: 1, hidden: 1 });
        expect(doc.places[0].sheet).toMatchObject({ hiddenRows: 1, hiddenColumns: 1, complete: true });
        expect(doc.places[0].parts.map((p) => p.text)).toEqual(['Task: one; State: open', 'Task: three; State: done']);
    });

    it('keeps merged cells under their own headings', async () => {
        const sheet = aoa([['Bucket', 'Task', 'Owner'], ['Paint', 'order', 'Alex'], [null, 'apply', 'Sam'], ['Rooms', 'book', 'Kim']]);
        sheet['!merges'] = [{ s: { r: 1, c: 0 }, e: { r: 2, c: 0 } }];
        const doc = await ok(book([['S', sheet]]));
        expect(doc.places[0].parts.map((p) => p.text)).toEqual([
            'Bucket: Paint; Task: order; Owner: Alex', 'Bucket: Paint; Task: apply; Owner: Sam', 'Bucket: Rooms; Task: book; Owner: Kim',
        ]);
    });

    it('does not carry a value of a hidden row into a visible one, and says so', async () => {
        const sheet = aoa([['Project', 'Task'], ['Confidential', 'a'], [null, 'b']]);
        sheet['!merges'] = [{ s: { r: 1, c: 0 }, e: { r: 2, c: 0 } }];
        sheet['!rows'] = [{}, { hidden: true }];
        const doc = await ok(book([['S', sheet]]));
        expect(doc.places[0].parts.map((p) => p.text)).toEqual(['Task: b']);
        expect(doc.places[0].sheet).toMatchObject({ mergesNotRead: 1, complete: false });
    });

    it('says how many rows, columns and sheets it did not read', async () => {
        const wide = Array.from({ length: MAX_COLS + 2 }, (_, i) => `h${i}`);
        const long = aoa([wide, ...Array.from({ length: MAX_SHEET_ROWS + 3 }, () => wide.map(() => 'v'))]);
        const more: Sheets = Array.from({ length: MAX_SHEETS }, (_, i) => [`S${i}`, aoa([['a', 'b'], ['1', '2']])]);
        const doc = await ok(book([['Long', long], ...more]));
        expect(doc.places[0].sheet).toMatchObject({ rows: MAX_SHEET_ROWS, rowsNotRead: 3, columnsNotRead: 2, complete: false });
        expect(doc.counts.sheetsNotRead).toBe(1);
        expect(doc.places[1].sheet?.complete).toBe(true);
    });

    it('keeps what was not read of a sheet with nothing to send, carries long merges, and caps a heading', async () => {
        const wide = Array.from({ length: MAX_COLS + 2 }, (_, i) => `h${i}`);
        const late = [...Array.from({ length: MAX_COLS }, () => null), 'late', 'later'];
        const merged = aoa([['Project', 'T'.repeat(5_000)], ...Array.from({ length: 2_100 }, (_, i) => [i === 0 ? 'Alpha' : null, `task ${i}`])]);
        merged['!merges'] = [{ s: { r: 1, c: 0 }, e: { r: 2_100, c: 0 } }];
        const doc = await ok(book([['Merged', merged], ['Wide', aoa([wide, late])]]));
        expect(doc.places[0].parts[999].text).toContain('Project: Alpha');
        expect(doc.places[0].sheet).toMatchObject({ shortenedCells: 1, mergesNotRead: 0 });
        expect(doc.places[0].sheet?.headings[1].length).toBe(201);
        expect(doc.places[1]).toMatchObject({ title: 'Wide', sheet: { columnsNotRead: 2, complete: false } });
    });

    it('reads the first day of a 1904 workbook as a date', async () => {
        const sheet = aoa([['Due', 'Task'], [0, 'x']]);
        sheet.A2 = { t: 'n', v: 0, z: 'yyyy-mm-dd' };
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, sheet, 'S');
        wb.Workbook = { WBProps: { date1904: true } };
        const doc = await ok(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer));
        expect(doc.places[0].parts[0].cells?.[0].date).toBe('1904-01-01');
    });

    it('refuses a protected or old file and an empty one', async () => {
        const ports = {} as ReaderPorts;
        const old = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0]);
        for (const name of ['a.xlsx', 'a.xls']) expect(await readDocument(name, old, { notes: false, hidden: false }, ports)).toMatchObject({ ok: false, error: 'meeting-docs-protected-file' });
        expect(await readWorkbook(book([['S', aoa([['only a heading', 'row']])]]))).toMatchObject({ ok: false, error: 'meeting-docs-no-text' });
        expect(await readWorkbook(new Uint8Array([1, 2, 3]))).toMatchObject({ ok: false, error: 'meeting-docs-unreadable' });
    });

    it('leaves the other callers of the spreadsheet service as they were', () => {
        const sheet = aoa([['a'], [46100]]);
        sheet.A2 = { t: 'n', v: 46100, z: 'm/d/yy' };
        const got = extractSpreadsheet(book([['S', sheet]]).buffer as ArrayBuffer, 'x.xlsx');
        expect(got.sheets[0].rows).toEqual([['46100']]);
    });
});

describe('a run over a workbook', () => {
    const rows = [['Task', 'Owner'], ['take the phased rollout', 'Alex'], ['=HYPERLINK("x") [[link]] ![[embed]]', 'Sam'], ['ask about salaries', 'Kim']];

    async function run(skipSheets: number[] = [], terms: string[] = [], reply = '{"links":[{"t":"T1","d":["D1.2"]},{"t":"T1","d":["D1.1"]},{"t":"T1","d":["D1.1"]}]}') {
        const w = await world();
        const bytes = book([['Tasks', aoa(rows)], ['Other', aoa([['a', 'b'], ['c', 'd']])]]);
        w.state.disk.set('C:\\invented\\plan.xlsx', bytes);
        w.state.terms = terms;
        w.state.reply = reply;
        expect((await w.service.open(NOTE)).ok).toBe(true);
        const picked = await w.service.read({ diskPath: 'C:\\invented\\plan.xlsx' }, { notes: false, hidden: false });
        if (!picked.ok) throw new Error(picked.error);
        const chosen = [{ picked: picked.value, pictures: true, skipSheets }];
        return { w, chosen };
    }

    it('offers each row on its own and writes only the ticked ones, as harmless text the summary never sees', async () => {
        const { w, chosen } = await run([2]);
        const before = w.state.files.get(NOTE)!;
        const confirmed = w.service.confirm(chosen);
        if (!confirmed.ok) throw new Error(confirmed.error);
        expect(w.state.texts).toHaveLength(0);
        expect(confirmed.value.preview.files[0]).toMatchObject({ rows: 3, compared: 1 });
        const found = await w.service.find(confirmed.value, signal(), () => {});
        if (!found.ok) throw new Error(found.error);
        expect(w.state.texts[0]).toContain('One link per row');
        expect(w.state.texts[0]).not.toContain('D2.1');
        expect(found.value.links.map((l) => l.row)).toEqual([2, 3]);
        expect((await w.service.add(confirmed.value, [1])).ok).toBe(true);
        const note = w.state.files.get(NOTE)!;
        const own = [...w.state.files.entries()].filter(([path]) => path !== NOTE && path.startsWith('Transcripts/plan (')).map(([, text]) => text).join('\n');
        expect(own).toContain('**Sheet 1 · Tasks · Row 3** (');
        expect(own).not.toContain('phased rollout; Owner');
        expect(own).not.toContain('[[link]]');
        expect(own).toContain('\\=HYPERLINK("x") \\[\\[link\\]\\] \\!\\[\\[embed\\]\\]');
        expect(own).not.toMatch(/Left out|Compared/);
        expect(note).not.toMatch(/Row 3|HYPERLINK|Left out|Compared/);
        expect(withoutDocuments(note)).toBe(before);
    });

    it('offers more than sixty rows of one request, and never names a row taken out for a keep-out word', async () => {
        const w = await world();
        const hidden = aoa([['Task', 'Owner'], ['pay salaries', 'Kim'], ['gone', 'x']]);
        hidden['!rows'] = [{}, {}, { hidden: true }];
        const many = aoa([['Task', 'Owner'], ...Array.from({ length: 140 }, (_, i) => [`task ${i}`, 'Alex'])]);
        w.state.disk.set('C:\\invented\\many.xlsx', book([['Many', many], ['Pay', hidden]]));
        w.state.terms = ['salaries'];
        w.state.reply = JSON.stringify({ links: Array.from({ length: 140 }, (_, i) => ({ t: 'T1', d: [`D1.${i + 1}`] })) });
        expect((await w.service.open(NOTE)).ok).toBe(true);
        const picked = await w.service.read({ diskPath: 'C:\\invented\\many.xlsx' }, { notes: false, hidden: false });
        if (!picked.ok) throw new Error(picked.error);
        const confirmed = w.service.confirm([{ picked: picked.value, pictures: true }]);
        if (!confirmed.ok) throw new Error(confirmed.error);
        const found = await w.service.find(confirmed.value, signal(), () => {});
        expect(found.ok && found.value.links).toHaveLength(140);
        await w.service.add(confirmed.value, [0]);
        expect(w.state.files.get(NOTE)).not.toMatch(/salaries|gone/);
    });

    it('takes a row with a keep-out word out before anything is sent', async () => {
        const { w, chosen } = await run([], ['salaries']);
        const confirmed = w.service.confirm(chosen);
        if (!confirmed.ok) throw new Error(confirmed.error);
        expect(confirmed.value.preview.files[0]).toMatchObject({ rows: 3, keptOut: 1 });
        expect((await w.service.find(confirmed.value, signal(), () => {})).ok).toBe(true);
        expect(w.state.texts.join()).not.toContain('salaries');
    });

    it('sends nothing with no sheet ticked, and compares every row of a long sheet', async () => {
        const { w, chosen } = await run([1, 2]);
        expect(w.service.confirm(chosen)).toMatchObject({ ok: false, error: 'meeting-docs-no-sheet' });
        const long = book([['Long', aoa([['Task', 'Note'], ...Array.from({ length: 900 }, (_, i) => [`task ${i}`, 'x'.repeat(80)])])]]);
        w.state.disk.set('C:\\invented\\long.xlsx', long);
        w.state.reply = '{"links":[]}';
        const picked = await w.service.read({ diskPath: 'C:\\invented\\long.xlsx' }, { notes: false, hidden: false });
        if (!picked.ok) throw new Error(picked.error);
        const confirmed = w.service.confirm([{ picked: picked.value, pictures: true }]);
        if (!confirmed.ok) throw new Error(confirmed.error);
        expect(confirmed.value.preview.requests).toBeGreaterThan(1);
        await w.service.find(confirmed.value, signal(), () => {});
        const sent = w.state.texts.join('\n');
        for (let i = 0; i < 900; i += 1) expect(sent).toContain(`Task: task ${i};`);
    });
});
