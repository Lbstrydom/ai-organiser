/**
 * The block of a meeting note that holds what was copied from documents (pure). One outer block, one part per file. Every source
 * text is made harmless, a part the person changed by hand is never replaced or removed, and nothing outside the block is rewritten.
 */
import { err, ok, type Result } from '../../../core/result';
import { eolOf } from '../../../utils/smallHelpers';
import { MINUTES_OPEN } from '../meetingNoteFormat';
import { formatClock } from '../transcriptFile';
import type { AgendaPoint, AgendaState } from './agenda';
import type { DocumentKind, PartKind } from './documentTypes';
import { listItems } from './listItems';
import { addOwnedPart, checksum, findOwned, harmless, linesOf, putOwned, removeOwnedPart, takeOwned, type BlockKind, type FoundBlock } from './ownedBlock';
import { agendaCheckLines, documentLabel, linkLine, oldAgendaPoints, oldPlaceCount, reflectedLines } from './agendaCheck';
import { countOf } from '../../../utils/smallHelpers';

export { checksum, harmless, type FoundBlock, type FoundPart } from './ownedBlock';

export const DOCS_OPEN = '<!-- aio:meeting-docs -->';
export const DOCS_CLOSE = '<!-- /aio:meeting-docs -->';
export const DOCS_HEADING = '## Agenda check';
/** The heading while no agenda was checked: the block then only links to the documents. */
export const PLAIN_HEADING = '## Documents';
const PART_CLOSE = '<!-- /aio:meeting-doc -->';
/** The fixed lines of the earlier versions, so a block written by one is still known as the plugin's. */
const EARLIER: ReadonlyArray<readonly [string, string]> = [
    ['## From the documents', 'Text copied from files. It was not necessarily said in the meeting.'],
    ['## Documents', 'Files that belong to this meeting. What they say was not necessarily said.'],
];
export const DOCS_BLOCK: BlockKind = {
    open: DOCS_OPEN, close: DOCS_CLOSE, heading: DOCS_HEADING, alsoHeading: PLAIN_HEADING, partPrefix: '<!-- aio:meeting-doc ', partClose: PART_CLOSE,
    partOpen: /^<!-- aio:meeting-doc v=1 id=([0-9a-f]{12}) talk=([0-9a-f]{12}) sum=([0-9a-f]{12}) -->$/, changed: 'meeting-docs-block-changed',
    earlier: EARLIER, above: MINUTES_OPEN, headless: true,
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
/** What was not read or compared, for a person who reads the note. What the person left out is shown in the window. */
export interface Coverage {
    compared: number;
    total: number;
    notRead: number;
    hiddenLeftOut: number;
    sheets?: SheetCoverage;
}
/** A spreadsheet: what was compared and what was not. */
export interface SheetCoverage {
    rowsNotRead: number;
    columnsNotRead: number;
    sheetsNotRead: number;
    unreadCells: number;
    shortenedCells: number;
    mergesNotRead: number;
}
export interface DocPart {
    id: string;
    talk: string;
    kind: DocumentKind;
    unnamedSections?: true;
    name: string;
    /** The vault path of the file the person added, for a file that lies in the vault. */
    link?: string;
    /** The vault path of the document's own file beside the meeting's other files; what the note links to. */
    file?: string;
    coverage: Coverage;
    extracts: Extract[];
    /** A meeting's agenda: its points instead of extracts. */
    agenda?: { points: AgendaPoint[]; leftOut: number };
}
export const AGENDA_STATES: Readonly<Record<AgendaState, string>> = {
    settled: 'Settled', 'taken-on': 'Someone will do it', discussed: 'Discussed, nothing recorded', open: 'Still open', 'not-discussed': 'Not discussed', unsure: 'Not clear',
};

/** Plain notes: the points under what became of them, with the time to find it back. The words behind each are shown in the window before it is added. */
function agendaLines(agenda: NonNullable<DocPart['agenda']>, notRead: number): string[] {
    const out: string[] = notRead > 0 ? [`Not read: ${countOf(notRead, 'picture or chart', 'pictures or charts')}.`] : [];
    for (const state of Object.keys(AGENDA_STATES) as AgendaState[]) {
        const points = agenda.points.filter((p) => p.state === state);
        if (points.length === 0) continue;
        out.push(...(out.length > 0 ? [''] : []), `**${AGENDA_STATES[state]}**`, '');
        for (const p of points) out.push(`- ${harmless(p.words)}${p.said ? ` (${formatClock(p.said.at)})` : ''}`);
    }
    return out;
}

const PLACE: Record<DocumentKind, string> = { pptx: 'Slide', docx: 'Section', pdf: 'Page', image: 'Picture', xlsx: 'Sheet', text: 'Part' };
const PLACES: Record<DocumentKind, string> = { pptx: 'slides', docx: 'sections', pdf: 'pages', image: 'pictures', xlsx: 'sheets', text: 'parts' };
const IN_SHEET = 'In the sheet';
const IN_FILE = 'In the file';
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
    text: { text: IN_FILE, table: IN_FILE, chart: IN_FILE, diagram: IN_FILE, picture: IN_FILE, notes: IN_FILE },
    xlsx: { text: IN_SHEET, table: IN_SHEET, chart: IN_SHEET, diagram: IN_SHEET, picture: IN_SHEET, notes: IN_SHEET },
    image: { text: FROM_PICTURE, table: FROM_PICTURE, chart: FROM_PICTURE, diagram: FROM_PICTURE, picture: FROM_PICTURE, notes: FROM_PICTURE },
};

export const placeWord = (kind: DocumentKind, unnamedSections?: true): string => (kind === 'docx' && unnamedSections ? 'Part' : PLACE[kind]);
export const lineLabel = (kind: DocumentKind, part: PartKind): string => LABEL[kind][part];


/** Only what a reader must know: that words were read from a picture, and that something was not read. Empty when all is well. */
export function coverageLine(kind: DocumentKind, c: Coverage): string {
    const some = (list: Array<[number, string, string]>): string[] => list.filter(([n]) => n > 0).map(([n, one, many]) => countOf(n, one, many));
    const s = c.sheets;
    const notRead = some([[c.notRead, 'picture or chart', 'pictures or charts'], ...(s ? [[s.rowsNotRead, 'row', 'rows'], [s.columnsNotRead, 'column', 'columns'], [s.sheetsNotRead, 'sheet', 'sheets'],
        [s.unreadCells, 'formula without a value', 'formulas without a value'], [s.mergesNotRead, 'merged value', 'merged values']] as Array<[number, string, string]> : [])]);
    const out: string[] = [];
    if (kind === 'image') out.push('Read by AI from the picture.');
    if (!s && kind !== 'image' && c.compared < c.total - c.hiddenLeftOut) out.push(`Only the ${c.compared} of ${c.total} ${PLACES[kind]} closest to the talk were compared.`);
    if (notRead.length > 0) out.push(`Not read: ${notRead.join(', ')}.`);
    if (s && s.shortenedCells > 0) out.push(`${countOf(s.shortenedCells, 'long cell was', 'long cells were')} shortened.`);
    return out.join(' ');
}

/** What the reader must know about where a line comes from; the document's own text needs no word. */
const ORIGIN: Partial<Record<PartKind, string>> = { picture: 'read by AI from a picture', notes: 'speaker notes, may not have been shown' };

/** Plain notes: what the document says under its place, with the time to find the talk back. The words behind each are shown in the window before it is added. */
function extractLines(p: DocPart): string[] {
    const out: string[] = [];
    for (const x of p.extracts) {
        const where = `${placeWord(p.kind, p.unnamedSections)} ${x.place}${x.hidden ? ' (hidden)' : ''}${x.title ? ` · ${harmless(x.title)}` : ''}${x.row !== undefined ? ` · Row ${x.row}` : ''}`;
        const times = [...new Set(x.said.map((s) => formatClock(s.at)))];
        out.push('', `**${where}**${times.length > 0 ? ` (${times.join(', ')})` : ''}`, '');
        for (const l of x.lines) {
            const origin = p.kind === 'image' ? undefined : ORIGIN[l.kind];
            const rows = l.kind === 'table' || l.kind === 'picture' || p.kind === 'image' ? l.text.split('\n').filter((r) => r.trim() !== '').map(cells)
                : listItems(l.text, p.kind === 'pdf').map((i) => harmless(i.text));
            out.push(...rows.map((r) => `- ${r}${origin ? ` (${origin})` : ''}`));
        }
    }
    return out;
}

/** What the document's own file holds: everything the note used to carry for this document. */
export function documentBody(p: DocPart): string[] {
    const covered = p.agenda ? '' : coverageLine(p.kind, p.coverage);
    const body = p.agenda ? agendaLines(p.agenda, p.coverage.notRead) : [...(covered === '' ? [] : [covered]), ...extractLines(p)];
    return body.join('\n').replace(/^\n+/, '').split('\n');
}

/** The note's part of one document: the agenda points not covered (an agenda only), then one link to the document's own file. */
export function renderPart(p: DocPart, said: readonly string[] = []): string {
    const agenda = p.agenda ? agendaCheckLines(p.agenda.points, said) : [];
    return assemblePart(p.id, p.talk, [...agenda, linkLine(documentLabel(p.name, p.kind, p.coverage.total), p.file)]);
}

/** The part as the note holds it: the marker with the checksum of the lines below it, so a hand-edited part is never replaced. */
export function assemblePart(id: string, talk: string, lines: readonly string[]): string {
    const below = lines.join('\n');
    return [`<!-- aio:meeting-doc v=1 id=${id} talk=${talk} sum=${checksum(below)} -->`, below, PART_CLOSE].join('\n');
}

// ---- reading the block in a note ---------------------------------------------------------------------------------------------

export const findBlock = (lines: readonly string[]): FoundBlock => findOwned(DOCS_BLOCK, lines);
/**
 * A block of an earlier version that cannot be made today's (a part was changed by hand, or the person's text stands in it) is never
 * written into: today's part would stand in a block that keeps its old heading.
 */
function stuckEarlier(note: string): boolean {
    const lines = linesOf(note);
    const block = findBlock(lines);
    if (block.state !== 'ok') return false;
    const old = EARLIER.some(([heading, sentence]) => lines[block.start + 1]?.trim() === heading && lines[block.start + 3]?.trim() === sentence) || block.parts.some((p) => p.legacy);
    return old && earlierParts(note) === null;
}
/** A line the check of an agenda writes: its presence is what makes the block an "Agenda check". */
const CHECKED = /^(?:All agenda points were covered\.|\d+ of \d+ agenda points? settled)$/;

/** The block's heading as its parts say it. Only one of today's two headings is changed; parts are never touched. */
export function retitle(note: string): string {
    const lines = linesOf(note);
    const block = findBlock(lines);
    if (block.state !== 'ok' || block.parts.some((p) => p.legacy)) return note;
    const now = lines[block.start + 1]?.trim();
    if (now !== DOCS_HEADING && now !== PLAIN_HEADING) return note;
    // A heading with the sentence of an earlier version below it is that version's block, not ours to rename.
    if (EARLIER.some(([heading, sentence]) => heading === now && lines[block.start + 3]?.trim() === sentence)) return note;
    const checked = block.parts.some((p) => lines.slice(p.start + 1, p.end).some((l) => CHECKED.test(l.trim())));
    const want = checked ? DOCS_HEADING : PLAIN_HEADING;
    if (want === now) return note;
    lines[block.start + 1] = want;
    return lines.join(eolOf(note));
}

const retitled = (made: Result<string>): Result<string> => (made.ok ? ok(retitle(made.value)) : made);
export const addPart = (note: string, part: string, id: string, replaceId?: string): Result<string> => (stuckEarlier(note) ? err('meeting-docs-block-changed') : retitled(addOwnedPart(DOCS_BLOCK, note, part, id, replaceId)));
export const removePart = (note: string, id: string): Result<string> => (stuckEarlier(note) ? err('meeting-docs-block-changed') : retitled(removeOwnedPart(DOCS_BLOCK, note, id)));

const PART_LINK = /^\[\[([^\]|]+)\|[^\]]*\]\]$/;

/** The vault path of the document's own file that a part links to; null when it links none. */
export function partFileOf(note: string, id: string): string | null {
    const lines = partLinesOf(note, id) ?? [];
    for (let i = lines.length - 1; i >= 0; i--) {
        const path = PART_LINK.exec(lines[i].trim())?.[1];
        if (path !== undefined) return path;
    }
    return null;
}

/** The note with one part's link called `label`; a part the person changed, or one without a link, stays as it is. `linkOnly`: the part keeps nothing but its link. */
export function relabelPart(note: string, id: string, label: string, linkOnly = false): string {
    const lines = linesOf(note);
    const block = findBlock(lines);
    const part = block.state === 'ok' ? block.parts.find((p) => p.id === id && !p.legacy && !p.changed) : undefined;
    const open = part === undefined ? null : DOCS_BLOCK.partOpen.exec(lines[part.start].trimEnd());
    if (!part || !open) return note;
    const inside = lines.slice(part.start + 1, part.end);
    const at = inside.map((l) => PART_LINK.test(l.trim())).lastIndexOf(true);
    if (at < 0) return note;
    const next = linkLine(label, PART_LINK.exec(inside[at].trim())?.[1]);
    if (next === inside[at].trim() && (!linkOnly || inside.length === 1)) return note;
    inside[at] = next;
    if (linkOnly) inside.splice(0, inside.length, next);
    return [...lines.slice(0, part.start), ...assemblePart(part.id, open[2], inside).split('\n'), ...lines.slice(part.end + 1)].join(eolOf(note));
}
export const takeDocuments = (body: string): { rest: string; block: string } => takeOwned(DOCS_BLOCK, body);
export const putDocuments = (note: string, block: string): string => putOwned(DOCS_BLOCK, note, block);

/** The lines of today's part of one document (by its id) in the note's Agenda check; null when the note has none, or only an earlier version's */
export function partLinesOf(note: string, id: string): string[] | null {
    const lines = linesOf(note);
    const block = findBlock(lines);
    const part = block.state === 'ok' ? block.parts.find((p) => p.id === id && !p.legacy) : undefined;
    return part === undefined ? null : lines.slice(part.start + 1, part.end);
}

/** For readers of earlier notes: what stands in the documents block was not said in the meeting. */
export function withoutDocuments(text: string): string {
    return takeDocuments(text).rest;
}

// ---- a note of an earlier version ---------------------------------------------------------------------------------------------

export interface EarlierPart { id: string; talk: string; name: string; link?: string; body: string[]; /** Written by an earlier version (its own `###` line); false: today's, kept as it stands */ legacy: boolean }

/**
 * The parts of a block written by an earlier version, with what stands in them, or null when the block is of today's version, absent or
 * broken, or one part was changed by hand: that block is never rewritten.
 */
export function earlierParts(note: string): EarlierPart[] | null {
    const lines = linesOf(note);
    const block = findBlock(lines);
    if (block.state !== 'ok' || block.parts.length === 0 || block.parts.some((p) => p.changed)) return null;
    const oldHeading = EARLIER.some(([heading, sentence]) => lines[block.start + 1]?.trim() === heading && lines[block.start + 3]?.trim() === sentence);
    if (!oldHeading && !block.parts.some((p) => p.legacy)) return null;
    // Text of the person's between the fixed lines, the parts and the closing marker: the block is theirs too, so it is left alone.
    const fixed = new Set([block.start + 1, block.start + 3]);
    for (let i = block.start + 1; i < block.end; i++) {
        if (fixed.has(i) || block.parts.some((p) => i >= p.start && i <= p.end)) continue;
        if (lines[i].trim() !== '') return null;
    }
    return block.parts.map((p) => {
        const inside = lines.slice(p.start + 1, p.end);
        const head = p.legacy ? inside.findIndex((l) => l.startsWith('### ')) : -1;
        const link = head < 0 ? undefined : /^### \[\[([^\]|]*)\|/.exec(inside[head])?.[1];
        return { id: p.id, talk: p.talk, name: p.name, ...(link ? { link } : {}), body: inside.filter((_, i) => i !== head), legacy: p.legacy };
    });
}

/**
 * The note with the block of an earlier version made today's: one part per document with the agenda points that were not covered (when
 * the part was an agenda check) and a link to the document's own file in `files`. The block moves to today's place. A part with no entry
 * in `files` keeps its label without a link.
 */
export function convertEarlier(note: string, files: ReadonlyMap<string, string>): string | null {
    const parts = earlierParts(note);
    if (parts === null) return null;
    const lines = linesOf(note);
    const block = findBlock(lines);
    if (block.state !== 'ok') return null;
    const said = reflectedLines(note);
    const fresh = parts.map((p, i) => {
        // A part of today's format in a block that still held an old one is kept as it stands.
        if (!p.legacy) return lines.slice(block.parts[i].start, block.parts[i].end + 1).join('\n');
        const points = oldAgendaPoints(p.body);
        const places = oldPlaceCount(p.body);
        return assemblePart(p.id, p.talk, [...(points ? agendaCheckLines(points, said) : []), linkLine(documentLabel(p.name, places?.kind, places?.n), files.get(p.id))]);
    });
    const own = [DOCS_OPEN, DOCS_HEADING, '', ...fresh.flatMap((x, i) => (i === 0 ? [x] : ['', x])), DOCS_CLOSE];
    return retitle(putOwned(DOCS_BLOCK, takeOwned(DOCS_BLOCK, note).rest, own.join('\n')));
}
