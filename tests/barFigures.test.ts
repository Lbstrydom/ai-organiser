/** The figures a bar chart shows: the real ones, on screen, in PowerPoint and in the figure checks. */
import { describe, expect, it } from 'vitest';
import { barAxisLabel, barFigures, normaliseBarChart } from '../src/services/presentationIr/barFigures';
import { wordsFit } from '../src/services/presentationIr/bodyGrowth';
import { renderDeckToHtml } from '../src/services/presentationIr/irToHtml';
import { renderDeckToPptx } from '../src/services/presentationIr/irToPptx';
import { irOccurrences, validateOccurrences } from '../src/services/presentationIr/occurrences';
import { validateDeckIr, type Block, type SlideDeckIr } from '../src/services/presentationIr/slideIr';
import { visualDataToBlock } from '../src/services/presentationIr/storyboardService';
import type { ExportTheme } from '../src/services/export/exportTheme';

const theme: ExportTheme = { primaryColor: '1F4E79', accentColor: 'C55A11', sectionBg: '1F4E79', bodyColor: '222222', fontFace: 'Arial', fontSize: 16 };
const raw = (...blocks: unknown[]) => ({ schemaVersion: 1, slides: [{ id: 's1', type: 'content', title: 'Cups grew every quarter', blocks }] });
const read = (...blocks: unknown[]): SlideDeckIr => {
    const r = validateDeckIr(raw(...blocks), { policy: null });
    if (!r.ok) throw new Error(r.error);
    return r.value;
};
const CUPS = { kind: 'bar-chart', unit: 'thousand', axisLabel: 'Cups served per quarter (thousand)', bars: [310, 340, 360, 390].map((value, i) => ({ label: `Q${i + 1}`, value })) };
const chartOf = (deck: SlideDeckIr) => deck.slides[0].blocks[0] as Extract<Block, { kind: 'bar-chart' }>;

interface Chart { data: Array<{ labels: string[]; values: number[] }>; opts: Record<string, unknown> }
async function pptx(deck: SlideDeckIr, barChartStyle: 'native' | 'bars' = 'native', look: ExportTheme = theme) {
    const charts: Chart[] = []; const texts: string[] = []; const shapes: Array<Record<string, number>> = [];
    class Pptx {
        layout = '';
        addSlide() {
            return {
                addText: (t: unknown) => { texts.push(typeof t === 'string' ? t : JSON.stringify(t)); }, addShape: (_: string, o: Record<string, number>) => { shapes.push(o); }, addTable() {}, addImage() {}, addNotes() {},
                addChart: (_: unknown, data: Chart['data'], opts: Record<string, unknown>) => { charts.push({ data, opts }); },
            };
        }
        async write() { return new ArrayBuffer(8); }
    }
    const r = await renderDeckToPptx(deck, look, { pptxModule: Pptx as never, barChartStyle });
    if (!r.ok) throw new Error(r.error);
    return { charts, texts, shapes };
}

describe('a bar chart shows its real figures', () => {
    it('on screen, with the unit, and never the relative length', () => {
        const html = renderDeckToHtml(read(CUPS), theme);
        if (!html.ok) throw new Error(html.error);
        for (const v of [310, 340, 360, 390]) expect(html.value.html).toContain(`>${v} thousand<`);
        for (const p of ['79%<', '87%<', '92%<']) expect(html.value.html).not.toContain(`>${p}`);
    });

    it('in a native PowerPoint chart, whose axis starts at zero', async () => {
        const { charts } = await pptx(read(CUPS));
        expect(charts[0].data[0].values).toEqual([390, 360, 340, 310]);
        expect(charts[0].data[0].labels).toEqual(['Q4', 'Q3', 'Q2', 'Q1']);
        expect(charts[0].opts.dataLabelFormatCode).toBe('#,##0"\u00a0thousand"');
        expect(charts[0].opts.valAxisMinVal).toBe(0);
    });

    it('in bars drawn as shapes, with lengths that follow the figures', async () => {
        const { texts, shapes } = await pptx(read({ ...CUPS, bars: [{ label: 'A', value: 200 }, { label: 'B', value: 400 }] }), 'bars');
        expect(texts).toContain('200 thousand');
        const [a, b] = [shapes[2], shapes[4]];   // underline, then track and bar per row
        expect(a.w / b.w).toBeCloseTo(0.5, 5);
    });

    it('from a storyline, with the label left as it was', () => {
        const block = visualDataToBlock({ type: 'bar', unit: 'thousand', items: [{ label: 'Q1', value: 310, evidence_span_id: 'e1' }, { label: 'Q2', value: 390, evidence_span_id: 'e1' }] });
        expect(block).toMatchObject({ unit: 'thousand', bars: [{ label: 'Q1', value: 310, pct: 79 }, { label: 'Q2', value: 390, pct: 100 }] });
    });

    it('a real percentage reads as a percentage, not as its share of the largest', async () => {
        const deck = read({ kind: 'bar-chart', unit: '%', bars: [{ label: 'A', value: 45 }, { label: 'B', value: 22.5 }] });
        expect(barFigures(chartOf(deck))!.texts).toEqual(['45.0%', '22.5%']);
        expect((await pptx(deck)).charts[0].opts.dataLabelFormatCode).toBe('#,##0.0"%"');
    });

    it('a deck saved with only relative lengths still opens and shows what it showed', async () => {
        const old = { kind: 'bar-chart', bars: [{ label: 'A', pct: 40 }, { label: 'B', pct: 80 }], axisLabel: 'Share (%)' };
        const deck = read(old);
        expect(chartOf(deck)).toEqual(old);
        const html = renderDeckToHtml(deck, theme);
        expect(html.ok && html.value.html).toContain('>40%<');
        const { charts } = await pptx(deck);
        expect(charts[0].data[0].values).toEqual([80, 40]);
        expect(charts[0].opts).not.toHaveProperty('dataLabelFormatCode');
    });

    it('figures too wide for a short bar stand beside the bars, in the text colour', async () => {
        const deck = read({ ...CUPS, bars: [{ label: 'A', value: 3 }, { label: 'B', value: 390 }] });
        expect((await pptx(deck)).charts[0].opts).toMatchObject({ dataLabelPosition: 'outEnd', dataLabelColor: '222222' });
        const html = renderDeckToHtml(deck, theme);
        expect(html.ok && html.value.html).toMatch(/flex:1;min-width:\d+px;.*color:#222222;">3 thousand</);
    });
});

describe('bars drawn as shapes in a narrow column', () => {
    it('keep room for the bars beside long figures', async () => {
        const chart = { kind: 'bar-chart', unit: 'thousand cups/wk', bars: [{ label: 'A', value: 1 }, { label: 'B', value: 1234567890123.125 }] };
        const { shapes } = await pptx(read({ kind: 'two-column', left: [chart], right: [chart] }), 'bars', { ...theme, minFont: { body: 16, caption: 14, table: 14, footer: 14 } });
        for (const s of shapes.slice(1)) expect(s.w).toBeGreaterThan(0);
        expect(shapes[1].w).toBeCloseTo(0.4, 5);
    });
    it('stay inside a very narrow area', async () => {
        const chart = { kind: 'bar-chart', unit: 'thousand cups/wk', bars: [{ label: 'A', value: 1 }, { label: 'B', value: 390 }] };
        const area = { headerBandIn: 1, contentTopIn: 1.2, footerBandIn: 6.8, logoReserveIn: 0, sideMarginIn: 5.5 };
        const { shapes } = await pptx(read(chart), 'bars', { ...theme, safeArea: area });
        const bars = shapes.slice(-4);
        for (const s of bars) { expect(s.w).toBeGreaterThan(0); expect(s.x + s.w).toBeLessThanOrEqual(13.34 - 5.5); }
        expect(bars[0].w).toBeGreaterThanOrEqual(0.399);
    });
});

describe('wordsFit', () => {
    it('reads the longest word, also in a very long text', () => {
        expect(wordsFit('a '.repeat(200_000), 5, 12)).toBe(true);
        expect(wordsFit(`a ${'b'.repeat(60)}`, 5, 12)).toBe(false);
        expect(wordsFit('and/or-'.repeat(20), 1, 12)).toBe(true);
    });
});

describe('barFigures', () => {
    const fig = (unit: string | undefined, ...values: number[]) => barFigures({ unit, bars: values.map((value) => ({ label: 'x', pct: 0, value })) })!;
    it('prints the unit the way it is read, with one precision', () => {
        expect(fig('€m', 5.9, 12).texts).toEqual(['€5.9m', '€12.0m']);
        expect(fig('EUR bn', 1234.5).texts).toEqual(['1,234.5 EUR bn']);
        expect(fig('percent', 7).texts).toEqual(['7%']);
        expect(fig(undefined, 7, -3).texts).toEqual(['7', '-3']);
        expect(fig('$', -4).texts).toEqual(['-$4']);
    });
    it('never rounds a figure away', () => {
        expect(fig(undefined, 0.00000012).texts).toEqual(['1.2e-7']);
        expect(fig('%', 0.125).texts).toEqual(['0.125%']);
        expect(fig(undefined, 1e-13, 2e-13).texts).toEqual(['1e-13', '2e-13']);
        expect(fig(undefined, 0.1 + 0.2, 0).texts).toEqual(['0.3', '0.0']);
    });
    it('puts a long unit in the axis label instead of on every bar', () => {
        const block = { unit: 'thousand cups per site', axisLabel: 'Volume', bars: [{ label: 'x', pct: 100, value: 4 }] };
        expect(barFigures(block)!.texts).toEqual(['4']);
        expect(barAxisLabel(block)).toBe('Volume (thousand cups per site)');
    });
    it('gives lengths by magnitude, and zero bars for all-zero figures', () => {
        expect(fig(undefined, -5, 10).lengths).toEqual([0.5, 1]);
        expect(fig(undefined, 0, 0).lengths).toEqual([0, 0]);
    });
});

describe('a malformed chart degrades', () => {
    const chart = (bars: unknown[], more: object = {}) => ({ kind: 'bar-chart', bars, ...more });
    it('computes the lengths itself, whatever the model wrote', () => {
        expect(chartOf(read(chart([{ label: 'A', value: 50, pct: 500 }, { label: 'B', value: 100 }]))).bars.map((b) => b.pct)).toEqual([50, 100]);
    });
    it('reads figures written as text, taking the unit they share', () => {
        expect(normaliseBarChart(chart([{ label: 'A', value: '1,200 thousand' }, { label: 'B', value: '600 thousand' }]))[0]).toMatchObject({ unit: 'thousand', bars: [{ value: 1200 }, { value: 600 }] });
        expect(normaliseBarChart(chart([{ label: 'A', value: '45%' }], { unit: '%' }))[0]).toMatchObject({ unit: '%', bars: [{ value: 45 }] });
    });
    it('shows a table of the figures as written when they cannot share one scale', () => {
        const deck = read(chart([{ label: 'A', value: '5 million' }, { label: 'B', value: 900 }, { label: 'C', pct: 30 }], { axisLabel: 'Cost', source: 'Ledger' }));
        expect(deck.slides[0].blocks).toEqual([
            { kind: 'table', headers: ['Item', 'Cost'], rows: [['A', '5 million'], ['B', '900'], ['C', '—']] },
            { kind: 'caption', text: 'Ledger' },
        ]);
        expect(read({ kind: 'two-column', left: [chart([{ label: 'A', value: '1,5' }])], right: [{ kind: 'caption', text: 'x' }] }).slides[0].blocks[0]).toMatchObject({ left: [{ kind: 'table', rows: [['A', '1,5']] }] });
    });
    it.each(['1,5', '10-12', '10 to 12', '10 to12', '10to12', '10k-12k', '10k to €12k', '€10 – €12', '10k/12k', '1e3', '5 x10^6', 'about 5', '1.2.3', '9007199254740993', '0.1234567890123456789', '9'.repeat(400)])('does not guess the number in "%s"', (value) => {
        expect(normaliseBarChart(chart([{ label: 'A', value }]))[0]).toMatchObject({ kind: 'table', rows: [['A', value]] });
    });
    it('shows gains and losses as a table, because a bar here has no direction', () => {
        expect(read(chart([{ label: 'A', value: 5 }, { label: 'B', value: -3 }], { unit: '%' })).slides[0].blocks[0]).toMatchObject({ kind: 'table', headers: ['Item', 'Value (%)'], rows: [['A', '5'], ['B', '-3']] });
        const story = visualDataToBlock({ type: 'bar', unit: '%', items: [{ label: 'A', value: 5, evidence_span_id: 'e1' }, { label: 'B', value: -3, evidence_span_id: 'e1' }] });
        expect(read(story).slides[0].blocks[0]).toMatchObject({ kind: 'table' });
        expect(normaliseBarChart(chart([{ label: 'A', value: -5 }, { label: 'B', value: -3 }]))[0]).toMatchObject({ kind: 'bar-chart' });
    });
    it('keeps a slide that is already at its block limit', () => {
        const broken = { kind: 'bar-chart', bars: [{ label: 'A', value: '1 to 2' }], source: 'Ledger' };
        const fill = (n: number) => Array.from({ length: n }, () => ({ kind: 'paragraph', text: 'x' }));
        expect(read(...fill(11), broken).slides[0].blocks.at(-1)).toMatchObject({ kind: 'table', caption: 'Ledger' });
        expect(read(...fill(9), broken, broken).slides[0].blocks).toHaveLength(12);
        expect(read(...fill(9), { ...broken, caption: 'Cost' }, broken).slides[0].blocks.at(-1)).toMatchObject({ kind: 'table', caption: 'Ledger' });
    });
    it('keeps a unit that has a digit in it', () => {
        expect(normaliseBarChart(chart([{ label: 'A', value: '40 m2' }, { label: 'B', value: '60 tCO2' }]))[0]).toMatchObject({ kind: 'table' });
        expect(normaliseBarChart(chart([{ label: 'A', value: '40 tCO2' }]))[0]).toMatchObject({ unit: 'tCO2', bars: [{ value: 40 }] });
        expect(normaliseBarChart(chart([{ label: 'A', value: '7 kWh/m2' }]))[0]).toMatchObject({ unit: 'kWh/m2', bars: [{ value: 7 }] });
    });
    it('takes one unit in different spellings as one unit', () => {
        expect(normaliseBarChart(chart([{ label: 'A', value: '10 EUR' }, { label: 'B', value: '20 eur' }], { unit: 'EUR' }))[0]).toMatchObject({ kind: 'bar-chart', unit: 'EUR', bars: [{ value: 10 }, { value: 20 }] });
    });
    it('drops an empty unit rather than the deck', () => {
        expect(chartOf(read(chart([{ label: 'A', pct: 30 }], { unit: '' })))).toEqual(chart([{ label: 'A', pct: 30 }]));
    });
    it.each([{ value: null, pct: 30 }, { value: '' }, {}])('says a figure is missing instead of inventing a bar: %j', (bar) => {
        expect(read(chart([{ label: 'A', ...bar }])).slides[0].blocks[0]).toMatchObject({ kind: 'table', rows: [['A', '—']] });
    });
});

describe('the figure checks read the real figure', () => {
    it('as it is printed, so a hidden rounding is found', () => {
        const deck = read({ kind: 'bar-chart', unit: '%', bars: [{ label: 'A', value: 45, bindingId: 'b' }, { label: 'B', value: 22.5 }] });
        expect(irOccurrences(deck).filter((o) => o.path.endsWith('.value')).map((o) => o.displayed)).toEqual(['45.0%', '22.5%']);
        expect(validateOccurrences(irOccurrences(deck), { b: { value: 45.3, unit: '%', metric: 'share' } as never }).map((f) => f.ruleId)).toEqual(['OCC-VALUE-CHANGED']);
    });
    const bound = (value: number, unit: string) => {
        const deck = read({ kind: 'bar-chart', unit: 'thousand', bars: [{ label: 'Q1', value: 310, bindingId: 'b' }, { label: 'Q2', value: 390 }] });
        return validateOccurrences(irOccurrences(deck), { b: { value, unit, metric: 'cups' } as never }).map((f) => f.ruleId);
    };
    it('accepts the bound figure and reports another one or another magnitude', () => {
        expect(bound(310, 'thousand')).toEqual([]);
        expect(bound(79, 'thousand')).toEqual(['OCC-VALUE-CHANGED']);
        expect(bound(310, 'million')).toEqual(['OCC-VALUE-CHANGED']);
    });
});
