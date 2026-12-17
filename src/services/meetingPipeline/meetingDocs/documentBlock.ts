/**
 * The block of a meeting note that holds what was copied from documents (pure). One outer block, one part per file. Every source
 * text is made harmless, a part the person changed by hand is never replaced or removed, and nothing outside the block is rewritten.
 */
import type { Result } from '../../../core/result';
import { formatClock } from '../transcriptFile';
import type { AgendaPoint, AgendaState } from './agenda';
import type { DocumentKind, PartKind } from './documentTypes';
import { addOwnedPart, checksum, findOwned, harmless, partHeading, putOwned, removeOwnedPart, takeOwned, type BlockKind, type FoundBlock } from './ownedBlock';

export { checksum, harmless, type FoundBlock, type FoundPart } from './ownedBlock';

export const DOCS_OPEN = '<!-- aio:meeting-docs -->';
export const DOCS_CLOSE = '<!-- /aio:meeting-docs -->';
export const DOCS_HEADING = '## From the documents';
export const DOCS_SENTENCE = 'Text copied from files. It was not necessarily said in the meeting.';
const PART_CLOSE = '<!-- /aio:meeting-doc -->';
export const DOCS_BLOCK: BlockKind = {
    open: DOCS_OPEN, close: DOCS_CLOSE, heading: DOCS_HEADING, sentence: DOCS_SENTENCE, partPrefix: '<!-- aio:meeting-doc ', partClose: PART_CLOSE,
    partOpen: /^<!-- aio:meeting-doc v=1 id=([0-9a-f]{12}) talk=([0-9a-f]{12}) sum=([0-9a-f]{12}) -->$/, changed: 'meeting-docs-block-changed',
};

const cells = (row: string): string => row.split(' | ').map(harmless).join(' | ');

// ---- one part ----------------------------------------------------------------------------------------------------------------

export interface ExtractLine { kind: PartKind; text: string }
export interface Extract {
    place: number;
    title: string;
    hidden?: true;
    /** A spreadsheet row. */
    row?: number;
    lines: ExtractLine[];
    said: Array<{ at: number; text: string }>;
}
export interface Coverage {
    on: string;
    compared: number;
    total: number;
    picturesRead: number;
    notRead: number;
    hiddenLeftOut: number;
    notesLeftOut: boolean;
    sheets?: SheetCoverage;
}
/** A spreadsheet: what was compared and what was not. */
export interface SheetCoverage {
    rows: number;
    rowsNotRead: number;
    columnsNotRead: number;
    sheetsNotRead: number;
    unreadCells: number;
    shortenedCells: number;
    mergesNotRead: number;
    hiddenSheets: number;
    hiddenRows: number;
    hiddenColumns: number;
    sheetsNotChosen: number;
    keptOut: number;
}
export interface DocPart {
    id: string;
    talk: string;
    kind: DocumentKind;
    unnamedSections?: true;
    name: string;
    /** The vault path, for a file that lies in the vault. */
    link?: string;
    coverage: Coverage;
    extracts: Extract[];
    /** A meeting's agenda: its points instead of extracts. */
    agenda?: { points: AgendaPoint[]; leftOut: number };
}
export const AGENDA_STATES: Readonly<Record<AgendaState, string>> = { settled: 'Settled', 'taken-on': 'Someone will do it', open: 'Still open', 'not-discussed': 'Not discussed', unsure: 'Not clear' };
const AGENDA_QUOTE = 160;
const short = (s: string): string => (s.length <= AGENDA_QUOTE ? s : `${s.slice(0, AGENDA_QUOTE).replace(/\s+\S*$/, '')}…`);

function agendaLines(on: string, agenda: NonNullable<DocPart['agenda']>): string[] {
    const out = [`Agenda compared with the talk on ${on}. Read by AI: check it against the agenda.`];
    if (agenda.leftOut > 0) out.push(`${count(agenda.leftOut, 'point was', 'points were')} left out because the words were not those of the agenda.`);
    for (const state of Object.keys(AGENDA_STATES) as AgendaState[]) {
        const points = agenda.points.filter((p) => p.state === state);
        if (points.length === 0) continue;
        out.push('', `> [!aio-document] ${AGENDA_STATES[state]} (${points.length})`);
        for (const p of points) out.push(`> - ${harmless(p.words)}${p.said ? ` (at ${formatClock(p.said.at)}: "${harmless(short(p.said.text))}")` : ''}`);
    }
    return out;
}

const PLACE: Record<DocumentKind, string> = { pptx: 'Slide', docx: 'Section', pdf: 'Page', image: 'Picture', xlsx: 'Sheet' };
const PLACES: Record<DocumentKind, string> = { pptx: 'slides', docx: 'sections', pdf: 'pages', image: 'pictures', xlsx: 'sheets' };
const IN_SHEET = 'In the sheet';
const FROM_PICTURE = 'Read by AI from the picture';
const LABEL: Record<DocumentKind, Record<PartKind, string>> = {
    pptx: {
        text: 'On the slide', table: 'In a table on the slide', chart: 'In a chart on the slide', diagram: 'In a diagram on the slide',
        picture: 'Read by AI from a picture on the slide', notes: 'In the speaker notes (may not have been shown)',
    },
    docx: {
        text: 'In the document', table: 'In a table in the document', chart: 'In a chart in the document', diagram: 'In a diagram in the document',
        picture: 'Read by AI from a picture in the document', notes: 'In the notes (may not have been shown)',
    },
    pdf: {
        text: 'On the page', table: 'In a table on the page', chart: 'In a chart on the page', diagram: 'In a diagram on the page',
        picture: 'Read by AI from a picture of the page', notes: 'In the notes (may not have been shown)',
    },
    xlsx: { text: IN_SHEET, table: IN_SHEET, chart: IN_SHEET, diagram: IN_SHEET, picture: IN_SHEET, notes: IN_SHEET },
    image: { text: FROM_PICTURE, table: FROM_PICTURE, chart: FROM_PICTURE, diagram: FROM_PICTURE, picture: FROM_PICTURE, notes: FROM_PICTURE },
};

export const placeWord = (kind: DocumentKind, unnamedSections?: true): string => (kind === 'docx' && unnamedSections ? 'Part' : PLACE[kind]);
export const lineLabel = (kind: DocumentKind, part: PartKind): string => LABEL[kind][part];

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function coverageLine(kind: DocumentKind, c: Coverage): string {
    const places = PLACES[kind];
    if (c.sheets) return sheetCoverage(c.on, c.compared, c.sheets);
    if (kind === 'image') return `Read by AI from the picture and compared with the talk on ${c.on}.`;
    const out = [c.compared < c.total - c.hiddenLeftOut
        ? `Compared on ${c.on} with ${c.compared} of ${c.total} ${places}, those closest to the talk.`
        : `Compared on ${c.on} with ${c.compared} of ${c.total} ${places}.`];
    if (c.picturesRead > 0) out.push(`${count(c.picturesRead, 'picture was', 'pictures were')} read by AI.`);
    if (c.notRead > 0) out.push(`Not read: ${count(c.notRead, 'picture or chart', 'pictures or charts')}.`);
    const left = [...(c.hiddenLeftOut > 0 ? [count(c.hiddenLeftOut, `hidden ${places.slice(0, -1)}`, `hidden ${places}`)] : []), ...(c.notesLeftOut ? ['speaker notes'] : [])];
    if (left.length > 0) out.push(`Left out: ${left.join(', ')}.`);
    return out.join(' ');
}

function sheetCoverage(on: string, sheets: number, s: SheetCoverage): string {
    const some = (list: Array<[number, string, string]>): string[] => list.filter(([n]) => n > 0).map(([n, one, many]) => count(n, one, many));
    const notRead = some([[s.rowsNotRead, 'row', 'rows'], [s.columnsNotRead, 'column', 'columns'], [s.sheetsNotRead, 'sheet', 'sheets'], [s.unreadCells, 'formula without a value', 'formulas without a value'], [s.mergesNotRead, 'merged value', 'merged values']]);
    const left = some([[s.hiddenSheets, 'hidden sheet', 'hidden sheets'], [s.hiddenRows, 'hidden row', 'hidden rows'], [s.hiddenColumns, 'hidden column', 'hidden columns'],
        [s.sheetsNotChosen, 'sheet not chosen', 'sheets not chosen'], [s.keptOut, 'row with a keep-out word', 'rows with a keep-out word']]);
    const out = [`Compared on ${on} with ${count(s.rows, 'row', 'rows')} of ${count(sheets, 'sheet', 'sheets')}.`];
    if (s.shortenedCells > 0) out.push(`${count(s.shortenedCells, 'long cell was', 'long cells were')} shortened.`);
    if (notRead.length > 0) out.push(`Not read: ${notRead.join(', ')}.`);
    if (left.length > 0) out.push(`Left out: ${left.join(', ')}.`);
    return out.join(' ');
}

export function renderPart(p: DocPart): string {
    const body = p.agenda ? agendaLines(p.coverage.on, p.agenda) : [coverageLine(p.kind, p.coverage)];
    for (const x of p.extracts) {
        const where = `${placeWord(p.kind, p.unnamedSections)} ${x.place}${x.hidden ? ' (hidden)' : ''}${x.title ? ` · ${harmless(x.title)}` : ''}${x.row !== undefined ? ` · Row ${x.row}` : ''}`;
        body.push('', `> [!aio-document] ${where}`);
        for (const l of x.lines) {
            // A screenshot's rows stay rows: one task, one line.
            if (p.kind === 'image') body.push(`> ${lineLabel(p.kind, l.kind)}:`, ...l.text.split('\n').filter((r) => r.trim() !== '').map((r) => `> - ${cells(r)}`));
            else body.push(`> ${lineLabel(p.kind, l.kind)}: ${l.kind === 'table' ? l.text.split('\n').map(cells).join(' / ') : harmless(l.text)}`);
        }
        for (const s of x.said) body.push(`> Possibly meant at ${formatClock(s.at)}: "${harmless(s.text)}"`);
    }
    const below = body.join('\n');
    return [`<!-- aio:meeting-doc v=1 id=${p.id} talk=${p.talk} sum=${checksum(below)} -->`, partHeading(p.name, p.link), '', below, PART_CLOSE].join('\n');
}

// ---- reading the block in a note ---------------------------------------------------------------------------------------------

export const findBlock = (lines: readonly string[]): FoundBlock => findOwned(DOCS_BLOCK, lines);
export const addPart = (note: string, part: string, id: string, replaceId?: string): Result<string> => addOwnedPart(DOCS_BLOCK, note, part, id, replaceId);
export const removePart = (note: string, id: string): Result<string> => removeOwnedPart(DOCS_BLOCK, note, id);
export const takeDocuments = (body: string): { rest: string; block: string } => takeOwned(DOCS_BLOCK, body);
export const putDocuments = (note: string, block: string): string => putOwned(DOCS_BLOCK, note, block);

/** For readers of earlier notes: what stands in the documents block was not said in the meeting. */
export function withoutDocuments(text: string): string {
    return takeDocuments(text).rest;
}
