/**
 * The block of a meeting note that holds what was copied from documents (pure). One outer block, one part per file. Every source
 * text is made harmless, a part the person changed by hand is never replaced or removed, and nothing outside the block is rewritten.
 */
import { err, ok, type Result } from '../../../core/result';
import { ACTIONS_HEADING, GLANCE_CLOSE, VOICE_CLOSE } from '../meetingNoteFormat';
import { formatClock } from '../transcriptFile';
import type { DocumentKind, PartKind } from './documentTypes';

export const DOCS_OPEN = '<!-- aio:meeting-docs -->';
export const DOCS_CLOSE = '<!-- /aio:meeting-docs -->';
export const DOCS_HEADING = '## From the documents';
export const DOCS_SENTENCE = 'Text copied from files. It was not necessarily said in the meeting.';
const PART_PREFIX = '<!-- aio:meeting-doc ';
const PART_CLOSE = '<!-- /aio:meeting-doc -->';
const PART_OPEN = /^<!-- aio:meeting-doc v=1 id=([0-9a-f]{12}) talk=([0-9a-f]{12}) sum=([0-9a-f]{12}) -->$/;

// ---- making text harmless ----------------------------------------------------------------------------------------------------

/** One line of plain text: nothing in it can start a link, embed, tag, comment, HTML, formula, block id or inline field. */
export function harmless(text: string): string {
    return text.replace(/\r\n?|\n/g, ' / ')
        .replace(/[\\`*_[\]<>#^$%~=|!]/g, '\\$&')
        .replace(/::/g, ':\\:')
        // Web and mail addresses stay readable and are no longer clickable.
        .replace(/:\/\//g, ':\u200b//')
        .replace(/@/g, '\u200b@\u200b')
        .replace(/\bwww\./gi, (m) => `${m.slice(0, 3)}\u200b.`);
}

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

/** A checksum of a part's text below its heading, the same whatever the line ends. */
export function checksum(text: string): string {
    const data = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').replace(/^\n+|\n+$/g, '');
    let a = 0x811c9dc5;
    let b = 0x01000193;
    for (let i = 0; i < data.length; i++) {
        const c = data.charCodeAt(i);
        a = Math.imul(a ^ c, 0x01000193) >>> 0;
        b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
    }
    return (a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')).slice(0, 12);
}

const heading = (p: DocPart): string => {
    const name = harmless(p.name);
    // A path that could break out of the link (or the line) is only named.
    return p.link !== undefined && !/[[\]|#^\r\n<>]/.test(p.link) ? `### [[${p.link}|${p.name.replace(/[[\]|#^\r\n<>%]/g, ' ')}]]` : `### ${name}`;
};

export function renderPart(p: DocPart): string {
    const body = [coverageLine(p.kind, p.coverage)];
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
    return [`<!-- aio:meeting-doc v=1 id=${p.id} talk=${p.talk} sum=${checksum(below)} -->`, heading(p), '', below, PART_CLOSE].join('\n');
}

// ---- reading the block in a note ---------------------------------------------------------------------------------------------

/** Line numbers (0 based) of the lines outside fenced code, with their trimmed-right text. */
function plainLines(lines: readonly string[]): Array<[number, string]> {
    const out: Array<[number, string]> = [];
    let fence: { ch: string; len: number } | null = null;
    lines.forEach((line, i) => {
        const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
        if (fence !== null) {
            if (f && f[1][0] === fence.ch && f[1].length >= fence.len && line.trim() === f[1]) fence = null;
        } else if (f) {
            fence = { ch: f[1][0], len: f[1].length };
        } else {
            out.push([i, line.trimEnd()]);
        }
    });
    return out;
}

export interface FoundPart { id: string; talk: string; sum: string; start: number; end: number; name: string; changed: boolean }
export type FoundBlock =
    | { state: 'none' }
    | { state: 'broken' }
    | { state: 'ok'; start: number; end: number; parts: FoundPart[] };

/** The block by its marker lines. A doubled, unclosed or misplaced marker is `broken`: then nothing is written. */
export function findBlock(lines: readonly string[]): FoundBlock {
    let start = -1;
    let end = -1;
    let open: { at: number; match: RegExpExecArray } | null = null;
    const parts: FoundPart[] = [];
    let marked = false;
    for (const [i, line] of plainLines(lines)) {
        if (line === DOCS_OPEN) {
            if (start >= 0) return { state: 'broken' };
            start = i; marked = true;
        } else if (line === DOCS_CLOSE) {
            if (start < 0 || end >= 0 || open) return { state: 'broken' };
            end = i;
        } else if (line.startsWith(PART_PREFIX)) {
            const match = PART_OPEN.exec(line);
            marked = true;
            if (!match || start < 0 || end >= 0 || open) return { state: 'broken' };
            open = { at: i, match };
        } else if (line === PART_CLOSE) {
            if (!open) return { state: 'broken' };
            const [, id, talk, sum] = open.match;
            const inside = lines.slice(open.at + 1, i);
            const head = inside.findIndex((l) => l.startsWith('### '));
            const name = head < 0 ? '' : inside[head].slice(4).trim().replace(/^\[\[(?:[^\]|]*\|)?([^\]]*)\]\]$/, '$1').replace(/\\(.)/g, '$1').replace(/\u200b/g, '');
            if (parts.some((p) => p.id === id)) return { state: 'broken' };
            parts.push({ id, talk, sum, start: open.at, end: i, name, changed: checksum(inside.filter((_, k) => k !== head).join('\n')) !== sum });
            open = null;
        }
    }
    if (!marked) return { state: 'none' };
    return start >= 0 && end >= 0 && !open ? { state: 'ok', start, end, parts } : { state: 'broken' };
}

const eolOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');
const linesOf = (text: string): string[] => text.split(/\r?\n/);

/** `block` set into `lines` with one empty line around it: after "At a glance", else before the actions, else at the end. */
function insertBlock(lines: string[], block: readonly string[]): string[] {
    const plain = plainLines(lines);
    const close = plain.find(([, l]) => l === GLANCE_CLOSE || l === VOICE_CLOSE);
    const actions = plain.find(([, l]) => l.trim() === ACTIONS_HEADING);
    const at = close ? close[0] + 1 : actions ? actions[0] : lines.length;
    const before = lines.slice(0, at);
    const after = lines.slice(at);
    while (before.length > 0 && before[before.length - 1].trim() === '') before.pop();
    while (after.length > 0 && after[0].trim() === '') after.shift();
    return [...before, ...(before.length > 0 ? [''] : []), ...block, ...(after.length > 0 ? ['', ...after] : [''])];
}

/** Takes out `from`..`to` and leaves one empty line where the text before and after meet. */
function cut(lines: string[], from: number, to: number): string[] {
    const before = lines.slice(0, from);
    const after = lines.slice(to + 1);
    while (before.length > 0 && before[before.length - 1].trim() === '') before.pop();
    while (after.length > 0 && after[0].trim() === '') after.shift();
    return [...before, ...(before.length > 0 && after.length > 0 ? [''] : []), ...after, ...(after.length === 0 ? [''] : [])];
}

/** One part out of the block, with the one empty line that set it apart. */
function dropPart(lines: string[], p: FoundPart): string[] {
    const blank = (i: number): boolean => lines[i]?.trim() === '';
    const from = blank(p.start - 1) && !blank(p.end + 1) ? p.start - 1 : p.start;
    const to = blank(p.start - 1) && blank(p.end + 1) ? p.end + 1 : p.end;
    return [...lines.slice(0, from), ...lines.slice(to + 1)];
}

/**
 * The note with `part` in it: in the place of the part with the same id (or `replaceId`), whose heading stays, else as one more.
 */
export function addPart(note: string, part: string, id: string, replaceId?: string): Result<string> {
    const lines = linesOf(note);
    const block = findBlock(lines);
    if (block.state === 'broken') return err('meeting-docs-block-changed');
    const fresh = part.split('\n');
    if (block.state === 'none') {
        return ok(insertBlock(lines, [DOCS_OPEN, DOCS_HEADING, '', DOCS_SENTENCE, '', ...fresh, DOCS_CLOSE]).join(eolOf(note)));
    }
    const wanted = [replaceId, id].filter((x): x is string => x !== undefined);
    const old = block.parts.filter((p) => wanted.includes(p.id));
    if (old.some((p) => p.changed)) return err('meeting-docs-block-changed');
    if (old.length === 0) {
        lines.splice(block.end, 0, ...(lines[block.end - 1]?.trim() === PART_CLOSE ? [''] : []), ...fresh);
        return ok(lines.join(eolOf(note)));
    }
    const [first, ...others] = old;
    const kept = lines.slice(first.start, first.end).find((l) => l.startsWith('### '));
    if (kept !== undefined && first.id === id) fresh[1] = kept;
    let out = lines;
    // From the bottom up, so the earlier line numbers stay true.
    for (const p of [...others, first].sort((a, b) => b.start - a.start)) {
        out = p === first ? [...out.slice(0, p.start), ...fresh, ...out.slice(p.end + 1)] : dropPart(out, p);
    }
    return ok(out.join(eolOf(note)));
}

/** The note without one file's part; with the last one the whole block goes, unless the person added something of their own in it. */
export function removePart(note: string, id: string): Result<string> {
    const lines = linesOf(note);
    const block = findBlock(lines);
    if (block.state !== 'ok') return err('meeting-docs-block-changed');
    const part = block.parts.find((p) => p.id === id);
    if (!part || part.changed) return err('meeting-docs-block-changed');
    if (block.parts.length > 1) return ok(dropPart(lines, part).join(eolOf(note)));
    const around = [...lines.slice(block.start + 1, part.start), ...lines.slice(part.end + 1, block.end)].map((l) => l.trim()).filter((l) => l !== '');
    if (around.length === 2 && around[0] === DOCS_HEADING && around[1] === DOCS_SENTENCE) return ok(cut(lines, block.start, block.end).join(eolOf(note)));
    // Their text is in the block: only our part and the two outer markers go.
    const drop = new Set([block.start, block.end]);
    for (let i = part.start; i <= part.end; i++) drop.add(i);
    return ok(lines.filter((_, i) => !drop.has(i)).join(eolOf(note)));
}

/** The body without the block, and the block itself; a note without a whole block is returned as it is. */
export function takeDocuments(body: string): { rest: string; block: string } {
    const lines = linesOf(body);
    const found = findBlock(lines);
    if (found.state !== 'ok') return { rest: body, block: '' };
    return { rest: cut(lines, found.start, found.end).join(eolOf(body)), block: lines.slice(found.start, found.end + 1).join(eolOf(body)) };
}

/** Puts a block taken out with {@link takeDocuments} back into a note that was written meanwhile. */
export function putDocuments(note: string, block: string): string {
    return block === '' ? note : insertBlock(linesOf(note), linesOf(block)).join(eolOf(note));
}

/** For readers of earlier notes: what stands in the documents block was not said in the meeting. */
export function withoutDocuments(text: string): string {
    return takeDocuments(text).rest;
}
