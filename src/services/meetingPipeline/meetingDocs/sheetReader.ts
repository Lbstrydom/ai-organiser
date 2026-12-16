/**
 * An Excel workbook into places (one per visible sheet) and parts (one per row), each value with its column heading and as the
 * sheet shows it. Hidden sheets, rows and columns are left out and counted. What the limits leave unread is counted too: a sheet
 * is `complete` only when every visible row and column of it was read. Nothing here throws past `Result`.
 */
import { err, ok, type Result } from '../../../core/result';
import { MAX_BUFFER_BYTES, MAX_COLS, MAX_SHEETS, readCellSheets, type CellSheet, type SheetCell } from '../../spreadsheetService';
import { BoundedZip, isOldOffice, ZIP_LIMITS, type ZipLimits } from './boundedZip';
import type { Part, Place, ReadDocument, RowCell, SheetFacts } from './documentTypes';
import { cleanText } from './ooxml';

export const MAX_SHEET_ROWS = 1_000;
export const MAX_CELL_CHARS = 500;
export const MAX_HEADING_CHARS = 200;
/** The heading row is looked for among this many of the first rows with something in them. */
const HEADING_SEARCH_ROWS = 30;
const HEADING_SHARE = 0.6;
export const UNREAD_CELL = '[not read: a formula without a stored value]';

/** A, B, … AA: for a column without a heading. */
const columnName = (col: number): string => (col < 26 ? '' : columnName(Math.floor(col / 26) - 1)) + String.fromCharCode(65 + (col % 26));

const isWords = (row: CellSheet['rows'][number]): boolean => [...row.cells.values()].every((c) => c.date === undefined && !c.number && !c.unread);

/**
 * A row of words after an empty row that is wider than everything above it starts the table: what stood above was about it.
 * Else the first row that is nearly as wide as the widest of the first rows and holds words only: a title or a few lines above an
 * exported table are narrower. -1 when the sheet is not a table with headings.
 */
export function headingRow(rows: CellSheet['rows']): number {
    const head = rows.slice(0, HEADING_SEARCH_ROWS);
    const widest = head.reduce((n, r) => Math.max(n, r.cells.size), 0);
    if (widest < 2) return -1;
    let above = 0;
    for (const [i, row] of head.entries()) {
        if (i > 0 && row.n > head[i - 1].n + 1 && row.cells.size > above && row.cells.size === widest && isWords(row)) return i;
        above = Math.max(above, row.cells.size);
    }
    return head.findIndex((r) => r.cells.size >= Math.max(2, Math.ceil(widest * HEADING_SHARE)) && isWords(r));
}

function readSheet(sheet: CellSheet, n: number): Place {
    const at = headingRow(sheet.rows);
    const headings = at < 0 ? new Map<number, SheetCell>() : sheet.rows[at].cells;
    const body = sheet.rows.slice(at + 1);
    // One at a time: a sheet can be wider or longer than a list of arguments may be.
    const seen = new Set<number>(headings.keys());
    for (const row of body) for (const col of row.cells.keys()) seen.add(col);
    const used = [...seen].sort((a, b) => a - b);
    const columns = used.slice(0, MAX_COLS);
    let longHeadings = 0;
    // Once per column: a heading is repeated in every row.
    const names = new Map(columns.map((col) => {
        let name = cleanText(headings.get(col)?.text ?? '').replace(/\n/g, ' ') || `Column ${columnName(col)}`;
        if (name.length > MAX_HEADING_CHARS) { longHeadings++; name = `${name.slice(0, MAX_HEADING_CHARS)}…`; }
        return [col, name];
    }));
    const headingOf = (col: number): string => names.get(col) ?? '';
    const facts: SheetFacts = {
        headings: [...names.values()], complete: true, rows: 0,
        rowsNotRead: Math.max(0, body.length - MAX_SHEET_ROWS), columnsNotRead: used.length - columns.length,
        linesAbove: Math.max(0, at), hiddenRows: sheet.hiddenRows, hiddenColumns: sheet.hiddenColumns, unreadCells: 0, shortenedCells: longHeadings, mergesNotRead: sheet.mergesNotRead,
    };
    const parts: Part[] = [];
    for (const row of body.slice(0, MAX_SHEET_ROWS)) {
        const cells: RowCell[] = columns.flatMap((col): RowCell[] => {
            const cell = row.cells.get(col);
            if (!cell) return [];
            if (cell.unread) { facts.unreadCells++; return [{ heading: headingOf(col), text: UNREAD_CELL, unread: true }]; }
            let text = cleanText(cell.text).replace(/\n/g, ' / ');
            if (text === '') return [];
            if (text.length > MAX_CELL_CHARS) { facts.shortenedCells++; text = `${text.slice(0, MAX_CELL_CHARS)}…`; }
            return [{ heading: headingOf(col), text, ...(cell.date !== undefined ? { date: cell.date } : {}) }];
        });
        if (cells.length === 0) continue;
        parts.push({ kind: 'table', text: cells.map((c) => `${c.heading}: ${c.text}`).join('; '), row: row.n, cells });
    }
    facts.rows = parts.length;
    facts.complete = facts.rowsNotRead + facts.columnsNotRead + facts.unreadCells + facts.shortenedCells + facts.mergesNotRead === 0;
    return { n, title: sheet.name, parts, sheet: facts };
}

export async function readWorkbook(bytes: Uint8Array, signal?: AbortSignal, limits: ZipLimits = ZIP_LIMITS): Promise<Result<ReadDocument>> {
    // A password-protected workbook is the old Office container.
    if (isOldOffice(bytes)) return err('meeting-docs-protected-file');
    if (bytes.length > MAX_BUFFER_BYTES) return err('meeting-docs-too-large');
    // Every entry is unpacked once under the limits, so the library below is never given a bomb.
    const zip = await BoundedZip.open(bytes, limits, signal);
    if (!zip.ok) return err(zip.error);
    for (const name of zip.value.names()) {
        const entry = await zip.value.bytes(name, limits.maxTotalBytes);
        if (!entry.ok) return err(entry.error);
    }
    try { return placesOf(readCellSheets(bytes)); } catch { return err('meeting-docs-unreadable'); }
}

function placesOf(sheets: CellSheet[] | null): Result<ReadDocument> {
    if (!sheets) return err('meeting-docs-unreadable');
    const visible = sheets.map((sheet, i) => ({ sheet, n: i + 1 })).filter((s) => !s.sheet.hidden);
    // Every visible sheet stays, also one with nothing to send: what was not read of it is still said.
    const places = visible.slice(0, MAX_SHEETS).map((s) => readSheet(s.sheet, s.n));
    if (!places.some((p) => p.parts.length > 0)) return err('meeting-docs-no-text');
    const sum = (of: (f: SheetFacts) => number): number => places.reduce((n, p) => n + (p.sheet ? of(p.sheet) : 0), 0);
    return ok({
        kind: 'xlsx',
        places,
        pictures: [],
        counts: {
            total: places.length, empty: 0, hidden: sheets.length - visible.length, shortened: sum((f) => f.shortenedCells),
            charts: 0, diagrams: 0, unread: sum((f) => f.unreadCells), sheetsNotRead: Math.max(0, visible.length - MAX_SHEETS),
        },
        hasNotes: false,
    });
}
