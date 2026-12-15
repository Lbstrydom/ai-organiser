/**
 * A meeting document (`meetingDocument.ts`) as a Word file. Pure apart from lazy-loading `docx`; real Word styles, so the navigation pane
 * works and the person can restyle the document. The old minutes export keeps its own generator (`minutesDocxGenerator.ts`).
 */
import type { IParagraphOptions, Paragraph as DocxParagraph, Table as DocxTable, TextRun as DocxTextRun } from 'docx';
import { err, ok, type Result } from '../../core/result';
import { logger } from '../../utils/logger';
import { MAX_LIST_LEVEL, type Block, type DocumentAction, type MeetingDocument, type Run, type TextSectionId } from '../meetingPipeline/meetingDocument';
import { safeHex } from '../presentationIr/themeSafe';

export interface MeetingDocxLabels {
    sections: Record<TextSectionId | 'actions', string>;
    action: string; owner: string; due: string; status: string; done: string; open: string; unassigned: string;
    /** A `YYYY-MM-DD` as the reader should see it */
    formatDate: (iso: string, style: 'long' | 'short') => string;
}

export interface MeetingDocxOptions {
    labels: MeetingDocxLabels;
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
/** A4 between one inch margins, in twentieths of a point */
const WIDTH = 9026;

const points = (value: number | undefined, fallback: number): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback);

type OrderedItem = Extract<Block, { type: 'item' }>;
function orderedLists(blocks: readonly Block[], found: Map<number, OrderedItem>): void {
    for (const b of blocks) {
        if (b.type === 'box') orderedLists(b.blocks, found);
        else if (b.type === 'item' && b.ordered && !found.has(b.list)) found.set(b.list, b);
    }
}

async function build(doc: MeetingDocument, options: MeetingDocxOptions): Promise<ArrayBuffer> {
    const { AlignmentType, BorderStyle, Document, HeadingLevel, LevelFormat, Packer, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType } = await import('docx');
    const { labels } = options;
    const font = options.fontFace ?? 'Calibri';
    const body = points(options.fontSize, 11);
    const tableSize = Math.max(body, points(options.tableMinFont, 0)) * 2;
    const hex = options.headingColor ? safeHex(options.headingColor, '') : undefined;
    const color = hex?.ok ? hex.hex : undefined;

    const runs = (list: readonly Run[], extra: { bold?: boolean; italics?: boolean; size?: number; color?: string } = {}): DocxTextRun[] => list.map((r) => new TextRun({
        text: xmlSafe(r.text), ...extra, ...(r.bold ? { bold: true } : {}), ...(r.italic ? { italics: true } : {}), ...(r.strike ? { strike: true } : {}),
    }));
    const LEVELS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4];
    const gap = (): DocxParagraph => new Paragraph({ children: [], spacing: { before: 0, after: 60, line: 120 } });
    const none = { style: BorderStyle.NONE, size: 0, color: 'auto' };
    const thin = { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' };

    const table = (rows: Run[][][], widths: number[]): DocxTable => new Table({
        width: { size: WIDTH, type: WidthType.DXA },
        columnWidths: widths,
        borders: { top: thin, bottom: thin, left: thin, right: thin, insideHorizontal: thin, insideVertical: thin },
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
    const evenly = (n: number): number[] => Array.from({ length: n }, () => Math.floor(WIDTH / n));

    /** `sink` is the document or, inside a box, the box's cell. */
    const render = (blocks: readonly Block[], sink: Array<DocxParagraph | DocxTable>, inBox: boolean): void => {
        blocks.forEach((b, i) => {
            // A little air after a list; its own lines stay close.
            if (!inBox && b.type !== 'item' && b.type !== 'heading' && blocks[i - 1]?.type === 'item') sink.push(gap());
            const para = (o: IParagraphOptions): void => { sink.push(new Paragraph({ spacing: { after: inBox ? 60 : 120 }, ...o })); };
            switch (b.type) {
                case 'heading':
                    if (inBox) para({ children: runs(b.runs, { bold: true }), keepNext: true });
                    else para({ children: runs(b.runs), heading: LEVELS[Math.min(Math.max(b.level - 1, 1), 3)], keepNext: true, spacing: { before: 200, after: 80 } });
                    break;
                case 'paragraph':
                    para({ children: runs(b.runs, b.quote ? { italics: true } : {}), ...(b.quote ? { indent: { left: 360 } } : {}) });
                    break;
                case 'item': {
                    const { level } = b;
                    para({ children: runs(b.runs), spacing: { after: 40 }, ...(b.ordered ? { numbering: { reference: `list-${b.list}`, level } } : { bullet: { level } }) });
                    break;
                }
                case 'code':
                    for (const l of b.lines) para({ children: [new TextRun({ text: xmlSafe(l), font: 'Consolas' })], spacing: { after: 0 } });
                    break;
                case 'table':
                    sink.push(table(b.rows, evenly(b.rows[0].length)), gap());
                    break;
                case 'box': {
                    const tone = TONES.get(b.tone) ?? GREY;
                    const title = b.title.length > 0 ? [new Paragraph({ children: runs(b.title, { bold: true, color: tone }), keepNext: true, spacing: { before: inBox ? 60 : 0, after: 60 } })] : [];
                    if (inBox) { sink.push(...title); render(b.blocks, sink, true); break; }
                    const inner: Array<DocxParagraph | DocxTable> = [...title];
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
                            children: inner,
                        })] })],
                    }), gap());
                    break;
                }
            }
        });
    };

    const renderActions = (actions: readonly DocumentAction[], sink: Array<DocxParagraph | DocxTable>): void => {
        const owners = doc.kind === 'meeting';
        const due = actions.some((a) => a.due);
        const status = actions.some((a) => a.done);
        const cell = (text: string): Run[] => [{ text }];
        const rows = [
            [cell(labels.action), ...(owners ? [cell(labels.owner)] : []), ...(due ? [cell(labels.due)] : []), ...(status ? [cell(labels.status)] : [])],
            ...actions.map((a) => [
                a.runs,
                ...(owners ? [cell(a.owner || labels.unassigned)] : []),
                ...(due ? [cell(a.due ? labels.formatDate(a.due, 'short') : '')] : []),
                ...(status ? [cell(a.done ? labels.done : labels.open)] : []),
            ]),
        ];
        const side = [...(owners ? [1900] : []), ...(due ? [1700] : []), ...(status ? [1000] : [])];
        sink.push(table(rows, [WIDTH - side.reduce((x, y) => x + y, 0), ...side]), gap());
    };

    const children: Array<DocxParagraph | DocxTable> = [new Paragraph({ children: [new TextRun(xmlSafe(doc.title))], heading: HeadingLevel.TITLE, spacing: { after: 80 } })];
    if (doc.date) children.push(new Paragraph({ children: [new TextRun({ text: labels.formatDate(doc.date, 'long'), color: GREY })], spacing: { after: 200 } }));
    const ordered = new Map<number, OrderedItem>();
    for (const s of doc.sections) {
        children.push(new Paragraph({ children: [new TextRun(labels.sections[s.id])], heading: HeadingLevel.HEADING_1, keepNext: true, spacing: { before: 280, after: 120 } }));
        if (s.id === 'actions') renderActions(s.actions, children);
        else { orderedLists(s.blocks, ordered); render(s.blocks, children, false); }
    }

    const heading = (size: number): { run: { font: string; size: number; bold: boolean; color?: string } } => ({ run: { font, size: size * 2, bold: true, ...(color ? { color } : {}) } });
    const file = new Document({
        title: xmlSafe(doc.title),
        creator: 'AI Organiser',
        styles: { default: { document: { run: { font, size: body * 2 } }, title: heading(body + 9), heading1: heading(body + 5), heading2: heading(body + 2), heading3: heading(body + 1), heading4: heading(body) } },
        numbering: {
            config: [...ordered].map(([list, first]) => ({
                reference: `list-${list}`,
                levels: Array.from({ length: MAX_LIST_LEVEL + 1 }, (_, level) => ({
                    level, format: LevelFormat.DECIMAL, text: `%${level + 1}.`, alignment: AlignmentType.START, start: level === first.level ? first.start : 1,
                    style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
                })),
            })),
        },
        sections: [{ children }],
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
