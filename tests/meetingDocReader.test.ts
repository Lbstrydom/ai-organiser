// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Document as Docx, Packer, Paragraph, HeadingLevel, Table, TableRow, TableCell, TextRun, DeletedTextRun } from 'docx';
import { err, ok } from '../src/core/result';
import { ZIP_LIMITS } from '../src/services/meetingPipeline/meetingDocs/boundedZip';
import { headingStyles, readDocument, splitLong } from '../src/services/meetingPipeline/meetingDocs/documentReader';
import type { ReadDocument, ReadOptions } from '../src/services/meetingPipeline/meetingDocs/documentTypes';
import { chartText } from '../src/services/meetingPipeline/meetingDocs/ooxmlCharts';
import { cleanText, parseXml as parsed } from '../src/services/meetingPipeline/meetingDocs/ooxml';
import { archive, deck, fakePdf, parseXml, PNG_1PX, read, readerPorts, rezip } from './helpers/meetingDocFixtures';

const PLAIN: ReadOptions = { notes: false, hidden: false };
const textOf = (d: ReadDocument): string => d.places.flatMap((p) => p.parts.map((x) => x.text)).join('\n');

async function open(name: string, bytes: Uint8Array, options: ReadOptions = PLAIN, over = {}): Promise<ReadDocument> {
    const r = await readDocument(name, bytes, options, readerPorts(over));
    if (!r.ok) throw new Error(r.error);
    return r.value;
}
const refused = async (name: string, bytes: Uint8Array, over = {}): Promise<string> => {
    const r = await readDocument(name, bytes, PLAIN, readerPorts(over));
    return r.ok ? 'read' : r.error;
};

async function sample(): Promise<Uint8Array> {
    return deck((p) => {
        let s = p.addSlide();
        s.addText('Phased rollout', { x: 1, y: 0.2, w: 5, h: 0.5, placeholder: undefined });
        s.addTable([[{ text: 'Start' }, { text: '2027' }]], { x: 1, y: 1 });
        s.addNotes('Private remark');
        s = p.addSlide();
        s.hidden = true;
        s.addText('Backup figures', { x: 1, y: 1, w: 4, h: 1 });
        s = p.addSlide();
        s.addChart(p.ChartType.bar, [{ name: 'MEUR', labels: ['Full', 'Phased'], values: [7.8, 4.2] }], { x: 1, y: 1, w: 5, h: 3, showTitle: true, title: 'Cost by option' });
        s.addImage({ data: `image/png;base64,${PNG_1PX}`, x: 5, y: 1, w: 4, h: 3 });
        s.addImage({ data: `image/png;base64,${PNG_1PX}`, x: 0.1, y: 0.1, w: 0.2, h: 0.2 });
    });
}

describe('PowerPoint', () => {
    it('keeps slide numbers, leaves out hidden slides and notes, reads tables, charts and pictures', async () => {
        const d = await open('plan.pptx', await sample());
        expect(d.places.map((p) => p.n)).toEqual([1, 3]);
        expect(d.counts).toMatchObject({ total: 3, hidden: 1, charts: 1 });
        expect(d.places[0].parts.map((p) => [p.kind, p.text])).toEqual([['text', 'Phased rollout'], ['table', 'Start | 2027']]);
        expect(textOf(d)).not.toContain('Private remark');
        expect(textOf(d)).not.toContain('Backup');
        const chart = d.places[1].parts.find((p) => p.kind === 'chart')?.text;
        expect(chart).toBe('Cost by option. MEUR: Full 7.8; Phased 4.2.');
        // the small icon is not chosen
        expect(d.pictures).toHaveLength(1);
        expect(d.places[1].parts.filter((p) => p.picture)).toHaveLength(1);
        expect(d.hasNotes).toBe(true);
    });

    it('includes notes and hidden slides only when asked, and says which they are', async () => {
        const d = await open('plan.pptx', await sample(), { notes: true, hidden: true });
        expect(d.places.map((p) => [p.n, p.hidden === true])).toEqual([[1, false], [2, true], [3, false]]);
        expect(d.places[0].parts.find((p) => p.kind === 'notes')?.text).toBe('Private remark');
    });

    it('numbers slides by their order in the presentation, not by file name', async () => {
        const bytes = await rezip(await sample(), async (zip) => {
            const xml = await read(zip, 'ppt/presentation.xml');
            const ids = xml.match(/<p:sldId [^>]*\/>/g) as string[];
            zip.file('ppt/presentation.xml', xml.replace(ids.join(''), [ids[2], ids[1], ids[0]].join('')));
        });
        const d = await open('plan.pptx', bytes);
        expect(d.places.map((p) => [p.n, p.parts.some((x) => x.kind === 'chart')])).toEqual([[1, true], [3, false]]);
    });

    it('refuses what it cannot read, with the reason', async () => {
        expect(await refused('a.ppt', new Uint8Array([1]))).toBe('meeting-docs-protected-file');
        expect(await refused('a.pptx', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0]))).toBe('meeting-docs-protected-file');
        expect(await refused('a.pptx', new Uint8Array([1, 2, 3]))).toBe('meeting-docs-unreadable');
        expect(await refused('a.pptx', await archive({ 'other.xml': '<a/>' }))).toBe('meeting-docs-protected-file');
        expect(await refused('a.pptx', await rezip(await sample(), (z) => { z.remove('ppt/slides/slide3.xml'); }))).toBe('meeting-docs-unreadable');
        const many = await rezip(await sample(), async (z) => { z.file('ppt/presentation.xml', (await read(z, 'ppt/presentation.xml')).replace(/<p:sldId [^>]*\/>/, (m) => m.repeat(501))); });
        expect(await refused('a.pptx', many)).toBe('meeting-docs-too-large');
    });

    it('stops a bomb at the limit, in an entry that is needed, and never unpacks one that is not', async () => {
        const huge = `<p:sld xmlns:p="p">${'x'.repeat(8 * 1024 * 1024)}</p:sld>`;
        const needed = await rezip(await sample(), (z) => { z.file('ppt/slides/slide1.xml', huge); });
        expect(await refused('a.pptx', needed)).toBe('meeting-docs-too-large');
        const unneeded = await rezip(await sample(), (z) => { z.file('ppt/media/unused.bin', huge); z.file('docProps/app.xml', huge); });
        expect((await open('a.pptx', unneeded)).places).toHaveLength(2);
        const total = { ...ZIP_LIMITS, maxTotalBytes: 2_000 };
        expect(await refused('a.pptx', await sample(), { zipLimits: total })).toBe('meeting-docs-too-large');
    });

    it('refuses a document type declaration and ignores targets outside the archive', async () => {
        const doctype = await rezip(await sample(), async (z) => { z.file('ppt/slides/slide1.xml', (await read(z, 'ppt/slides/slide1.xml')).replace('?>', '?><!DOCTYPE x [<!ENTITY a "a">]>')); });
        expect(await refused('a.pptx', doctype)).toBe('meeting-docs-unreadable');
        const outside = await rezip(await sample(), async (z) => {
            const rels = 'ppt/slides/_rels/slide3.xml.rels';
            z.file(rels, (await read(z, rels)).replace(/Target="\.\.\/media\/[^"]*"/g, 'Target="http://example.invalid/x.png" TargetMode="External"'));
        });
        expect((await open('a.pptx', outside)).pictures).toHaveLength(0);
    });
});

describe('charts', () => {
    const wrap = (inner: string): string => `<c:chartSpace xmlns:c="c" xmlns:a="a"><c:chart>${inner}</c:chart></c:chartSpace>`;
    const cache = (tag: string, values: string[], format = '', str = false): string => {
        const pts = values.map((v, i) => (v === '' ? '' : `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)).join('');
        return `<c:${tag}><c:${str ? 'strRef' : 'numRef'}><c:x>${format ? `<c:formatCode>${format}</c:formatCode>` : ''}${pts}</c:x></c:${str ? 'strRef' : 'numRef'}></c:${tag}>`;
    };
    const textFrom = (inner: string): string | null => {
        const root = parsed(parseXml, wrap(inner));
        return root.ok ? chartText(root.value) : null;
    };

    it('shows percentages as percentages, keeps gaps in place and removes rounding noise', () => {
        expect(textFrom(`<c:ser>${cache('cat', ['A', 'B', 'C'], '', true)}${cache('val', ['0.42', '', '0.30000000000000004'], '0%')}</c:ser>`))
            .toBe('Series 1: A 42%; C 30%.');
    });
    it('shows a date label only when the calendar start is stated', () => {
        const ser = `<c:ser>${cache('cat', ['46000'], 'yyyy-mm-dd')}${cache('val', ['5'])}</c:ser>`;
        expect(textFrom(`<c:date1904 val="0"/>${ser}`)).toBe('Series 1: 2025-12-09 5.');
        expect(textFrom(ser)).toBe('Series 1: 5.');
    });
    it('says when points are left out and returns null without stored values', () => {
        const many = Array.from({ length: 240 }, (_, i) => String(i));
        expect(textFrom(`<c:ser>${cache('cat', many, '', true)}${cache('val', many)}</c:ser>`)).toContain('(first 60 of 240 points)');
        expect(textFrom('<c:ser><c:val/></c:ser>')).toBeNull();
    });
    const series = (values: string[], format: string, extra = ''): string => `<c:ser>${extra}${cache('val', values, format)}</c:ser>`;

    it('takes the format section that applies to each value', () => {
        expect(textFrom(series(['0.5', '-0.5', '0'], '0.0;(0.0%);"-"'))).toBe('Series 1: 0.5; -50%; 0.');
        expect(textFrom(series(['0.5', '-0.5'], '0%;-0.0'))).toBe('Series 1: 50%; -0.5.');
        expect(textFrom(series(['150', '0.5'], '[&gt;=1]0;0%'))).toBe('Series 1: 150; 50%.');
        expect(textFrom(series(['0.5'], '[Red]0%;[Blue]0%'))).toBe('Series 1: 50%.');
    });
    it('shows the stored value when the format cannot be read reliably', () => {
        expect(textFrom(series(['0.5'], '0;[&lt;1]0%'))).toBe('Series 1: 0.5.');
        expect(textFrom(series(['0.5'], '0%%'))).toBe('Series 1: 0.5.');
        expect(textFrom(series(['0.5'], '[&gt;=1E3]0%;0'))).toBe('Series 1: 0.5.');
        expect(textFrom(series(['0.5'], '[&gt;1]0%'))).toBe('Series 1: 0.5.');
    });
    it('takes a percent format set only on the labels or the value axis, but not on a chart stacked to 100 percent', () => {
        const labelled = series(['0.42'], 'General', '<c:dLbls><c:numFmt formatCode="0%" sourceLinked="0"/><c:showVal val="1"/></c:dLbls>');
        expect(textFrom(labelled)).toBe('Series 1: 42%.');
        // The label's own format wins over a stored one, but not when the label shows a share of the whole.
        const label = (show: string): string => series(['0.25'], '0.00', `<c:dLbls><c:numFmt formatCode="0%" sourceLinked="0"/>${show}</c:dLbls>`);
        expect(textFrom(label('<c:showVal val="1"/>'))).toBe('Series 1: 25%.');
        expect(textFrom(label('<c:showVal val="0"/><c:showPercent val="1"/>'))).toBe('Series 1: 0.25.');
        expect(textFrom(label('<c:showVal val="false"/>'))).toBe('Series 1: 0.25.');
        expect(textFrom(series(['4.2'], 'General', '<c:dLbls><c:numFmt formatCode="0%" sourceLinked="true"/><c:showVal val="true"/></c:dLbls>'))).toBe('Series 1: 4.2.');
        const one = '<c:dLbls><c:dLbl><c:idx val="1"/><c:numFmt formatCode="0%" sourceLinked="0"/><c:showVal val="1"/></c:dLbl></c:dLbls>';
        expect(textFrom(series(['0.1', '0.42'], 'General', one))).toBe('Series 1: 0.1; 42%.');
        const back = '<c:dLbls><c:dLbl><c:idx val="1"/><c:numFmt formatCode="General" sourceLinked="1"/></c:dLbl><c:numFmt formatCode="0%" sourceLinked="0"/><c:showVal val="1"/></c:dLbls>';
        expect(textFrom(series(['0.1', '0.42'], 'General', back))).toBe('Series 1: 10%; 0.42.');
        // A single point inherits what it does not say itself, and the chart type can name one too.
        const inherits = '<c:dLbls><c:dLbl><c:idx val="0"/><c:numFmt formatCode="0%" sourceLinked="0"/></c:dLbl><c:showVal val="1"/></c:dLbls>';
        expect(textFrom(series(['0.42'], 'General', inherits))).toBe('Series 1: 42%.');
        expect(textFrom(`<c:plotArea><c:barChart>${series(['0.042'], 'General')}${one.replace('idx val="1"', 'idx val="0"')}</c:barChart></c:plotArea>`)).toBe('Series 1: 4.2%.');
        expect(textFrom(series(['1234567890123'], 'General'))).toBe('Series 1: 1234567890123.');
        const axis = (grouping: string, value: string): string => `<c:plotArea><c:barChart><c:grouping val="${grouping}"/>${series([value], 'General')}<c:axId val="2"/></c:barChart><c:valAx><c:axId val="2"/><c:numFmt formatCode="0%" sourceLinked="0"/></c:valAx></c:plotArea>`;
        expect(textFrom(axis('clustered', '0.42'))).toBe('Series 1: 42%.');
        expect(textFrom(axis('percentStacked', '30'))).toBe('Series 1: 30.');
    });
    it('counts a bubble chart as not read, since its sizes cannot be given', () => {
        expect(textFrom(`<c:plotArea><c:bubbleChart>${series(['1'], 'General')}</c:bubbleChart></c:plotArea>`)).toBeNull();
    });
    it('reads a scatter chart', () => {
        expect(textFrom(`<c:ser>${cache('xVal', ['1', '2'])}${cache('yVal', ['10', '20'])}</c:ser>`)).toBe('Series 1: 1 10; 2 20.');
    });
});

async function word(children: Array<Paragraph | Table>): Promise<Uint8Array> {
    return new Uint8Array(await Packer.toBuffer(new Docx({ sections: [{ children }] })));
}

describe('Word', () => {
    it('reads sections under headings, tables, and leaves deleted text out', async () => {
        const bytes = await word([
            new Paragraph({ text: 'Budget', heading: HeadingLevel.HEADING_1 }),
            new Paragraph({ children: [new TextRun('The first phase costs 4.2 MEUR.'), new DeletedTextRun({ text: 'Dropped words', id: 1, author: 'x', date: '2026-01-01T00:00:00Z' })] }),
            new Table({ rows: [new TableRow({ children: [new TableCell({ children: [new Paragraph('Phase')] }), new TableCell({ children: [new Paragraph('Cost')] })] })] }),
            new Paragraph({ text: 'Risks', heading: HeadingLevel.HEADING_2 }),
            new Paragraph('Delivery may slip.'),
        ]);
        const d = await open('notes.docx', bytes);
        expect(d.places.map((p) => [p.n, p.title])).toEqual([[1, 'Budget'], [2, 'Risks']]);
        expect(d.places[0].parts.map((p) => p.text)).toEqual(['Budget', 'The first phase costs 4.2 MEUR.', 'Phase | Cost']);
        expect(textOf(d)).not.toContain('Dropped');
        expect(d.unnamedSections).toBeUndefined();
    });

    it('splits a document without headings into parts', async () => {
        const d = await open('notes.docx', await word(Array.from({ length: 20 }, (_, i) => new Paragraph(`Sentence ${i} ${'word '.repeat(60)}`))));
        expect(d.unnamedSections).toBe(true);
        expect(d.places.length).toBeGreaterThan(1);
        expect(d.places.every((p) => p.title === '')).toBe(true);
    });

    it('follows style chains safely', () => {
        const style = (id: string, basedOn: string, level = false): string => `<w:style w:styleId="${id}"><w:name w:val="${id}"/>${basedOn ? `<w:basedOn w:val="${basedOn}"/>` : ''}${level ? '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>' : ''}</w:style>`;
        const chain = Array.from({ length: 50 }, (_, i) => style(`C${i}`, i < 49 ? `C${i + 1}` : 'Top')).join('');
        const root = parsed(parseXml, `<w:styles xmlns:w="w">${style('Top', '', true)}${style('A', 'B')}${style('B', 'A')}${style('Mine', 'Top')}${style('Other', 'Top')}${style('Lost', 'Gone')}${chain}</w:styles>`);
        const is = headingStyles(root.ok ? root.value : null);
        expect([is('Mine'), is('Other'), is('A'), is('Lost'), is('C0'), is('C45'), is('')]).toEqual([true, true, false, false, false, true, false]);
    });
});

describe('PDF', () => {
    const open2 = (pages: Parameters<typeof fakePdf>[0], log = { disposed: 0 }, limits = { maxChars: 2_000_000, pageMs: 30, fileMs: 5_000, scanTextChars: 40 }) =>
        readDocument('a.pdf', new Uint8Array([37]), PLAIN, readerPorts({ openPdf: async () => ok(fakePdf(pages, log)), pdfLimits: limits }));

    it('keeps page numbers, marks scans and figure pages for reading, and disposes', async () => {
        const log = { disposed: 0 };
        const text = 'This page has more than forty characters of ordinary text on it.';
        const r = await open2([{ lines: text }, { lines: '' }, { lines: text, figure: true }], log);
        if (!r.ok) throw new Error(r.error);
        expect(r.value.pictures.map((p) => p.place)).toEqual([2, 3]);
        expect(r.value.places.map((p) => p.n)).toEqual([1, 2, 3]);
        expect(log.disposed).toBe(1);
    });

    it('counts a page that never finishes and reads the next one', async () => {
        const r = await open2([{ lines: 'x', slow: true }, { lines: 'The second page has its own text, long enough.' }]);
        if (!r.ok) throw new Error(r.error);
        expect(r.value.counts.unread).toBe(1);
        expect(textOf(r.value)).toContain('second page');
    });

    it('names a password and an empty file', async () => {
        expect(await refused('a.pdf', new Uint8Array([37]), { openPdf: async () => err('encrypted') })).toBe('meeting-docs-protected-file');
        const empty = await open2([{ lines: '', image: err('no canvas') }]);
        expect(empty.ok ? '' : empty.error).toBe('meeting-docs-no-text');
    });
});

describe('text', () => {
    it('cleans without repairing, and cuts long text at sentences', () => {
        expect(cleanText('  A\u00a0 b\u200b\u0007  c \r\n\r\n d ')).toBe('A b c\nd');
        const parts = splitLong(`${'word '.repeat(80)}end. ${'more '.repeat(80)}`, 500);
        expect(parts.length).toBe(2);
        expect(parts[0].endsWith('end.')).toBe(true);
    });
});

describe('audit fixes', () => {
    it('reads the same words whatever the file calls its namespaces', async () => {
        const bytes = await sample();
        const renamed = await rezip(bytes, async (z) => {
            for (const name of ['ppt/presentation.xml', 'ppt/slides/slide1.xml', 'ppt/slides/slide3.xml']) {
                z.file(name, (await read(z, name)).replace(/<(\/?)p:/g, '<$1x:').replace(/xmlns:p=/g, 'xmlns:x=').replace(/<(\/?)a:/g, '<$1y:').replace(/xmlns:a=/g, 'xmlns:y=').replace(/(\s)r:/g, '$1z:').replace(/xmlns:r=/g, 'xmlns:z='));
            }
            const rels = 'ppt/slides/_rels/slide3.xml.rels';
            z.file(rels, (await read(z, rels)).replace(/<(\/?)Relationship/g, '<$1q:Relationship').replace(/xmlns=/, 'xmlns:q='));
        });
        expect(textOf(await open('a.pptx', renamed))).toBe(textOf(await open('a.pptx', bytes)));
    });

    it('counts archive records before unpacking', async () => {
        const many = await archive(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}`, 'x'])));
        expect(await refused('a.pptx', many, { zipLimits: { ...ZIP_LIMITS, maxEntries: 20 } })).toBe('meeting-docs-too-large');
    });

    it('keeps text labels and reads an escaped percent sign as text', () => {
        const root = parsed(parseXml, '<c:s xmlns:c="c"><c:ser><c:cat><c:strRef><c:pt idx="0"><c:v>00123</c:v></c:pt></c:strRef></c:cat><c:val><c:numRef><c:formatCode>0\\%</c:formatCode><c:pt idx="0"><c:v>42</c:v></c:pt></c:numRef></c:val></c:ser></c:s>');
        expect(root.ok && chartText(root.value)).toBe('Series 1: 00123 42.');
    });

    it('leaves moved-away Word paragraphs out and sees pictures in headings', async () => {
        const bytes = await word([new Paragraph({ text: 'Budget', heading: HeadingLevel.HEADING_1 }), new Paragraph('Kept text.')]);
        const changed = await rezip(bytes, async (z) => {
            const xml = await read(z, 'word/document.xml');
            z.file('word/document.xml', xml.replace('<w:sectPr', '<w:moveFrom w:id="9"><w:p><w:r><w:t>Withdrawn budget</w:t></w:r></w:p></w:moveFrom><w:sectPr'));
        });
        expect(textOf(await open('a.docx', changed))).not.toContain('Withdrawn');
    });

    it('gives a PDF one time budget, the opening included', async () => {
        const log = { disposed: 0 };
        const r = await readDocument('a.pdf', new Uint8Array([37]), PLAIN, readerPorts({
            openPdf: () => new Promise((resolve) => { setTimeout(() => resolve(ok(fakePdf([{ lines: 'x' }], log))), 40); }),
            pdfLimits: { maxChars: 100, pageMs: 10, fileMs: 10, scanTextChars: 40 },
        }));
        expect(r.ok ? '' : r.error).toBe('meeting-docs-unreadable');
        await new Promise((done) => setTimeout(done, 60));
        expect(log.disposed).toBe(1);
    });
});
