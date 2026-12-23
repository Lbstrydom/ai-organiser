/**
 * A meeting document (`meetingDocument.ts`) as a Word file. Pure apart from lazy-loading `docx`; real Word styles, so the navigation pane
 * works and the person can restyle the document. The old minutes export keeps its own generator (`minutesDocxGenerator.ts`).
 */
import type { FileChild as DocxFileChild, IParagraphOptions, Paragraph as DocxParagraph, Table as DocxTable, TextRun as DocxTextRun } from 'docx';
import { err, ok, type Result } from '../../core/result';
import { logger } from '../../utils/logger';
import { MAX_LIST_LEVEL, type Block, type DocumentAction, type MeetingDocument, type Run } from '../meetingPipeline/meetingDocument';
import { actionGroups, actionRuns, isTopic, personRuns, sectionTitle, type ShareLabels } from '../meetingPipeline/shareVersion';
import { safeHex } from '../presentationIr/themeSafe';

export interface MeetingDocxOptions {
    labels: ShareLabels;
    fontFace?: string;
    /** Body size in points */
    fontSize?: number;
    /** Brand heading colour, six hex digits */
    headingColor?: string;
    /** Smallest text a brand allows in tables, in points */
    tableMinFont?: number;
}

/** Word refuses a file holding characters XML cannot carry: control characters, half a surrogate pair, and two non-characters. */
export function xmlSafe(text: string): string {
    // eslint-disable-next-line no-control-regex -- these are exactly the characters that have to go
    return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
        .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, (m) => (m.length === 2 ? m : ''));
}

/** The left rule of a summary box, by callout type; its title always says the same in words. */
const TONES: ReadonlyMap<string, string> = new Map(Object.entries({
    'aio-decision': '2E7D32', 'aio-next': '2E7D32', 'aio-risk': 'B26A00', 'aio-issue': 'B26A00',
    'aio-facts': '1565C0', 'aio-figures': '1565C0', 'aio-options': '6A1B9A', 'aio-option': '6A1B9A', 'aio-quote': '6A1B9A', 'aio-sequence': '00796B',
}));
const GREY = '5F6368';
/** A4 with 2 cm margins, in twentieths of a point */
const PAGE = { width: 11906, height: 16838, margin: 1134 };
const WIDTH = PAGE.width - 2 * PAGE.margin;
/** Body size of a document to read on paper or on screen, in points */
export const DOCUMENT_FONT_SIZE = 11;

const points = (value: number | undefined, fallback: number): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback);

const textOf = (cell: readonly Run[]): string => cell.map((r) => r.text).join('');

/**
 * Column widths that follow the text: a column of ids or dates gets what its longest word needs, long text gets the rest. `charWidth`
 * is the width of an average character. Always adds up to `total`.
 */
export function columnWidths(rows: readonly Run[][][], total: number, charWidth: number): number[] {
    const n = rows[0]?.length ?? 0;
    if (n === 0) return [];
    const cols = Array.from({ length: n }, (_, c) => rows.map((r) => textOf(r[c] ?? [])));
    const PADDING = 260;
    const longest = (texts: readonly string[], least: number): number => texts.reduce((most, x) => Math.max(most, x.length), least);
    const cap = Math.floor(total / n);
    // Never narrower than the longest word (up to an even share), so words are not broken; a short cell (a date, a name) stays on one line.
    const least = cols.map((texts) => Math.min(cap, PADDING + Math.ceil(charWidth * longest(texts.flatMap((x) => (x.length <= 14 ? [x] : x.split(/\s+/))), 3))));
    // What one line of the longest cell would take, beyond that minimum.
    const wants = cols.map((texts, c) => Math.max(0, PADDING + charWidth * Math.min(200, longest(texts, 0)) - least[c]));
    const spare = total - least.reduce((x, y) => x + y, 0);
    const wanted = wants.reduce((x, y) => x + y, 0);
    const widths = least.map((w, c) => w + Math.floor(spare * (wanted > 0 ? wants[c] / wanted : 1 / n)));
    widths[wants.indexOf(Math.max(...wants))] += total - widths.reduce((x, y) => x + y, 0);
    return widths;
}

type OrderedItem = Extract<Block, { type: 'item' }>;
function orderedLists(blocks: readonly Block[], found: Map<number, OrderedItem>): void {
    for (const b of blocks) {
        if (b.type === 'box') orderedLists(b.blocks, found);
        else if (b.type === 'item' && b.ordered && !found.has(b.list)) found.set(b.list, b);
    }
}

async function build(doc: MeetingDocument, options: MeetingDocxOptions): Promise<ArrayBuffer> {
    const { AlignmentType, BorderStyle, Document, FileChild, Footer, HeadingLevel, LevelFormat, Packer, PageNumber, Paragraph, ParagraphProperties, ShadingType, Table, TableCell, TableRow, TextRun, WidthType, XmlComponent } = await import('docx');
    const { labels } = options;
    const font = options.fontFace ?? 'Calibri';
    const body = points(options.fontSize, DOCUMENT_FONT_SIZE);
    const tablePoints = Math.max(body - 1, points(options.tableMinFont, 0));
    const tableSize = tablePoints * 2;
    const hex = options.headingColor ? safeHex(options.headingColor, '') : undefined;
    const color = hex?.ok ? hex.hex : undefined;

    const runs = (list: readonly Run[], extra: { bold?: boolean; italics?: boolean; size?: number; color?: string } = {}): DocxTextRun[] => list.map((r) => new TextRun({
        text: xmlSafe(r.text), ...extra, ...(r.newLine ? { break: 1 } : {}), ...(r.bold ? { bold: true } : {}), ...(r.italic ? { italics: true } : {}), ...(r.strike ? { strike: true } : {}),
    }));
    const LEVELS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4];
    const gap = (): DocxParagraph => new Paragraph({ children: [], spacing: { before: 0, after: 60, line: 120 } });
    const none = { style: BorderStyle.NONE, size: 0, color: 'auto' };
    const thin = { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' };

    const table = (rows: Run[][][], widths: number[]): DocxTable => new Table({
        width: { size: widths.reduce((x, y) => x + y, 0), type: WidthType.DXA },
        columnWidths: widths,
        borders: { top: thin, bottom: thin, left: none, right: none, insideHorizontal: thin, insideVertical: none },
        rows: rows.map((row, i) => new TableRow({
            tableHeader: i === 0,
            cantSplit: true,
            children: row.map((cell, c) => new TableCell({
                width: { size: widths[c], type: WidthType.DXA },
                margins: { top: 60, bottom: 60, left: 100, right: 100 },
                ...(i === 0 ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'EDEDED' } } : {}),
                children: [new Paragraph({ children: runs(cell, { size: tableSize, ...(i === 0 ? { bold: true } : {}) }), spacing: { after: 0 } })],
            })),
        })),
    });
    /** The mark Word keeps on a heading that opens folded. The library has no option for it, so the heading is written from its own parts. */
    class Folded extends XmlComponent { constructor() { super('w15:collapsed'); } }
    class FoldedHeading extends FileChild {
        constructor(o: IParagraphOptions, text: DocxTextRun[]) {
            super('w:p');
            const properties = new ParagraphProperties(o);
            properties.push(new Folded());
            this.root.push(properties, ...text);
        }
    }
    const HEADING_SPACE = { before: 200, after: 80 };
    /** "Chair: Louis": a line of facts, kept close to its neighbours. */
    const isFact = (b: Block | undefined): boolean => b?.type === 'paragraph' && b.runs[0]?.bold === true && /:\s*$/.test(b.runs[0].text);

    /** `sink` is the document or, inside a box, the box's cell. `least`: headings are never above this level (0 is Heading 1). */
    const render = (blocks: readonly Block[], sink: DocxFileChild[], inBox: boolean, least = 1): void => {
        blocks.forEach((b, i) => {
            // A little air after a list; its own lines stay close.
            if (!inBox && b.type !== 'item' && b.type !== 'heading' && blocks[i - 1]?.type === 'item') sink.push(gap());
            const para = (o: IParagraphOptions): void => { sink.push(new Paragraph({ spacing: { after: inBox ? 60 : 120 }, ...o })); };
            switch (b.type) {
                case 'heading':
                    if (inBox) para({ children: runs(b.runs, { bold: true }), keepNext: true });
                    else para({ children: runs(b.runs), heading: LEVELS[Math.min(Math.max(b.level - 1, least), 3)], keepNext: true, spacing: HEADING_SPACE });
                    break;
                case 'paragraph':
                    para({
                        children: runs(b.runs, b.quote ? { italics: true } : {}), ...(b.quote ? { indent: { left: 360 } } : {}),
                        ...(isFact(b) && isFact(blocks[i + 1]) ? { spacing: { after: 20 } } : {}),
                    });
                    break;
                case 'item': {
                    const { level } = b;
                    para({ children: runs(b.runs), spacing: { after: 40 }, ...(b.ordered ? { numbering: { reference: `list-${b.list}`, level } } : { numbering: { reference: 'bullets', level } }) });
                    break;
                }
                case 'code':
                    for (const l of b.lines) para({ children: [new TextRun({ text: xmlSafe(l), font: 'Consolas' })], spacing: { after: 0 } });
                    break;
                case 'table':
                    sink.push(table(b.rows, columnWidths(b.rows, inBox ? WIDTH - 300 : WIDTH, tablePoints * 11)), gap());
                    break;
                case 'box': {
                    const tone = TONES.get(b.tone) ?? GREY;
                    const title = b.title.length > 0 ? [new Paragraph({ children: runs(b.title, { bold: true, color: tone }), keepNext: true, spacing: { before: inBox ? 60 : 0, after: 60 } })] : [];
                    if (inBox) { sink.push(...title); render(b.blocks, sink, true); break; }
                    const inner: DocxFileChild[] = [...title];
                    render(b.blocks, inner, true);
                    sink.push(new Table({
                        width: { size: WIDTH, type: WidthType.DXA },
                        columnWidths: [WIDTH],
                        borders: { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none },
                        rows: [new TableRow({ children: [new TableCell({
                            width: { size: WIDTH, type: WidthType.DXA },
                            margins: { top: 80, bottom: 40, left: 180, right: 120 },
                            borders: { top: none, bottom: none, right: none, left: { style: BorderStyle.SINGLE, size: 24, color: tone } },
                            shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'F7F8FA' },
                            // Only topics are written as a bare FileChild, and they are never inside a box
                            children: inner as Array<DocxParagraph | DocxTable>,
                        })] })],
                    }), gap());
                    break;
                }
            }
        });
    };

    /** Each topic is a heading that opens folded, with what was said under it. Headings inside a topic stay below it, or they would end the fold. */
    const renderTopics = (blocks: readonly Block[], sink: DocxFileChild[]): void => {
        for (const b of blocks) {
            if (!isTopic(b)) { render([b], sink, false); continue; }
            const o: IParagraphOptions = { heading: HeadingLevel.HEADING_2, keepNext: true, spacing: HEADING_SPACE };
            sink.push(b.blocks.length > 0 ? new FoldedHeading(o, runs(b.title)) : new Paragraph({ ...o, children: runs(b.title) }));
            render(b.blocks, sink, false, 2);
        }
    };

    /** By person, as in the copy for Teams, so both read the same */
    const renderActions = (actions: readonly DocumentAction[], sink: DocxFileChild[]): void => {
        for (const g of doc.kind === 'meeting' ? actionGroups(actions) : [{ owner: null, away: false, actions }]) {
            if (doc.kind === 'meeting') sink.push(new Paragraph({ children: runs(personRuns(g, labels), { bold: true }), keepNext: true, spacing: { before: 120, after: 40 } }));
            for (const x of g.actions) sink.push(new Paragraph({ children: runs(actionRuns(x, labels)), spacing: { after: 40 }, numbering: { reference: 'bullets', level: 0 } }));
        }
    };

    const children: DocxFileChild[] = [new Paragraph({ children: [new TextRun(xmlSafe(doc.title))], heading: HeadingLevel.TITLE, spacing: { after: 80 } })];
    if (doc.date) children.push(new Paragraph({ children: [new TextRun({ text: labels.formatDate(doc.date, 'long'), color: GREY })], spacing: { after: 200 } }));
    const ordered = new Map<number, OrderedItem>();
    for (const s of doc.sections) {
        children.push(new Paragraph({ children: [new TextRun(sectionTitle(doc, s.id, labels.sections))], heading: HeadingLevel.HEADING_1, keepNext: true, spacing: { before: 280, after: 120 } }));
        if (s.id === 'actions') renderActions(s.actions, children);
        else {
            orderedLists(s.blocks, ordered);
            if (s.id === 'topics') renderTopics(s.blocks, children); else render(s.blocks, children, false);
        }
    }

    const heading = (size: number): { run: { font: string; size: number; bold: boolean; color?: string } } => ({ run: { font, size: size * 2, bold: true, ...(color ? { color } : {}) } });
    const indentAt = (level: number): { left: number; hanging: number } => ({ left: 360 * (level + 1), hanging: 260 });
    const file = new Document({
        title: xmlSafe(doc.title),
        creator: 'AI Organiser',
        styles: { default: { document: { run: { font, size: body * 2 } }, title: heading(body + 9), heading1: heading(body + 4), heading2: heading(body + 2), heading3: heading(body + 1), heading4: heading(body) } },
        numbering: {
            config: [{
                reference: 'bullets',
                levels: Array.from({ length: MAX_LIST_LEVEL + 1 }, (_, level) => ({
                    level, format: LevelFormat.BULLET, text: level % 2 === 0 ? '\u2022' : '\u2013', alignment: AlignmentType.START, style: { paragraph: { indent: indentAt(level) } },
                })),
            }, ...[...ordered].map(([list, first]) => ({
                reference: `list-${list}`,
                levels: Array.from({ length: MAX_LIST_LEVEL + 1 }, (_, level) => ({
                    level, format: LevelFormat.DECIMAL, text: `%${level + 1}.`, alignment: AlignmentType.START, start: level === first.level ? first.start : 1,
                    style: { paragraph: { indent: indentAt(level) } },
                })),
            }))],
        },
        sections: [{
            properties: { page: { size: { width: PAGE.width, height: PAGE.height }, margin: { top: PAGE.margin, bottom: PAGE.margin, left: PAGE.margin, right: PAGE.margin } } },
            footers: { default: new Footer({ children: [new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [new TextRun({ children: [PageNumber.CURRENT, ' / ', PageNumber.TOTAL_PAGES], size: 18, color: GREY })],
            })] }) },
            children,
        }],
    });
    return Packer.toArrayBuffer(file);
}

/** The document as `.docx` bytes; anything the Word library throws is `meeting-word-failed`. */
export async function generateMeetingDocx(doc: MeetingDocument, options: MeetingDocxOptions): Promise<Result<ArrayBuffer>> {
    try {
        return ok(await build(doc, options));
    } catch (e) {
        logger.error('MeetingWord', 'the Word file could not be made', e);
        return err('meeting-word-failed');
    }
}
