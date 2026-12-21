import { describe, it, expect } from 'vitest';
import { renderDeckToPptx } from '../src/services/presentationIr/irToPptx';
import { resolveTheme } from '../src/services/export/exportTheme';
import type { SlideDeckIr } from '../src/services/presentationIr/slideIr';
import { reflowFloorPt, roleSteps } from '../src/services/presentationIr/typeScale';

const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);

interface Call { method: string; args: unknown[]; slide: number }
async function render(deck: SlideDeckIr, overflowPolicy?: 'legacy' | 'reflow') {
    const calls: Call[] = [];
    let slide = -1;
    class Slide {
        background: unknown;
        constructor() { slide++; }
        addText(...a: unknown[]) { calls.push({ method: 'addText', args: a, slide }); }
        addShape(...a: unknown[]) { calls.push({ method: 'addShape', args: a, slide }); }
        addTable(...a: unknown[]) { calls.push({ method: 'addTable', args: a, slide }); }
        addChart() { /* unused */ }
        addImage(...a: unknown[]) { calls.push({ method: 'addImage', args: a, slide }); }
        addNotes() { /* unused */ }
    }
    class Pptx { layout = ''; addSlide() { return new Slide(); } async write() { return new ArrayBuffer(8); } }
    const r = await renderDeckToPptx(deck, theme, { pptxModule: Pptx as unknown as never, ...(overflowPolicy ? { overflowPolicy } : {}) });
    if (!r.ok) throw new Error(r.error);
    return { calls, slides: slide + 1, notices: r.value.notices };
}

const rows = (n: number): string[][] => Array.from({ length: n }, (_, i) => [`Region ${i + 1}`, `${10 + i}`]);
const deck = (n: number): SlideDeckIr => ({
    schemaVersion: 1,
    slides: [{ id: 's1', type: 'content', title: 'Sales by region', sources: ['Annual report'], blocks: [{ kind: 'table', headers: ['Region', 'Sales'], rows: rows(n) }] }],
} as unknown as SlideDeckIr);
const bodyRows = (calls: Call[]): string[][] => calls.filter((c) => c.method === 'addTable')
    .flatMap((c) => (c.args[0] as { text: string }[][]).slice(1).map((r) => r.map((x) => x.text)));

describe('overflow policy (plan §5.2)', () => {
    it('legacy is today\'s output: identical calls with the option absent or legacy, rows truncated with a notice', async () => {
        const absent = await render(deck(40));
        const legacy = await render(deck(40), 'legacy');
        expect(JSON.stringify(legacy.calls)).toBe(JSON.stringify(absent.calls));
        expect(absent.slides).toBe(1);
        expect(bodyRows(absent.calls).length).toBeLessThan(40);
        expect(absent.notices.some((n) => /truncated/.test(n.description))).toBe(true);
        const footer = absent.calls.find((c) => c.method === 'addText' && String(c.args[0]).includes('Annual report'));
        expect((footer?.args[1] as { fit?: string }).fit).toBe('shrink');
    });

    it('reflow keeps every row, in order, on continuation slides with the header and source repeated', async () => {
        const r = await render(deck(40), 'reflow');
        expect(r.slides).toBeGreaterThan(1);
        expect(bodyRows(r.calls).map((x) => x[0])).toEqual(rows(40).map((x) => x[0]));
        const tables = r.calls.filter((c) => c.method === 'addTable');
        for (const t of tables) expect((t.args[0] as { text: string }[][])[0].map((x) => x.text)).toEqual(['Region', 'Sales']);
        const titles = r.calls.filter((c) => c.method === 'addText' && typeof c.args[0] === 'string' && String(c.args[0]).startsWith('Sales by region'));
        expect(titles.map((t) => t.args[0])).toContain('Sales by region (continued, page 2)');
        const sources = r.calls.filter((c) => c.method === 'addText' && String(c.args[0]).includes('Annual report'));
        expect(new Set(sources.map((c) => c.slide)).size).toBe(r.slides);
        expect(r.notices.some((n) => /truncated/.test(n.description))).toBe(false);
    });

    it('reflow never shrinks the source line and keeps tables and footers at or above their floor', async () => {
        const r = await render(deck(3), 'reflow');
        const footer = r.calls.find((c) => c.method === 'addText' && String(c.args[0]).includes('Annual report'));
        expect((footer?.args[1] as { fit?: string }).fit).toBeUndefined();
        expect((footer?.args[1] as { fontSize: number }).fontSize).toBeGreaterThanOrEqual(12);
        const table = r.calls.find((c) => c.method === 'addTable');
        expect((table?.args[1] as { fontSize: number }).fontSize).toBeGreaterThanOrEqual(12);
        expect(r.slides).toBe(1);
    });

    it('reflow measures wrapped rows: long cells move to a continuation instead of overflowing (audit C r1 H4)', async () => {
        const long = 'A detailed explanation of the regional result that wraps over several lines in its cell. '.repeat(8);
        const d = { schemaVersion: 1, slides: [{ id: 's1', type: 'content', title: 'Sales by region', blocks: [{ kind: 'table', headers: ['Region', 'Notes'], rows: Array.from({ length: 8 }, (_, i) => [`Region ${i + 1}`, long]) }] }] } as unknown as SlideDeckIr;
        const r = await render(d, 'reflow');
        expect(r.slides).toBeGreaterThan(1);
        expect(bodyRows(r.calls).map((x) => x[0])).toEqual(Array.from({ length: 8 }, (_, i) => `Region ${i + 1}`));
    });

    it('reflow keeps a long footer at full height and reports it when it cannot fit (audit C r1 H1)', async () => {
        const many = Array.from({ length: 40 }, (_, i) => `Source document number ${i + 1} with a long descriptive title`);
        const d = { schemaVersion: 1, slides: [{ id: 's1', type: 'content', title: 'Sales', footnotes: many, blocks: [{ kind: 'paragraph', text: 'Body' }] }] } as unknown as SlideDeckIr;
        const r = await render(d, 'reflow');
        expect(r.notices.some((n) => n.description.startsWith('core-text-overfull'))).toBe(true);
        const legacy = await render(d);
        expect(legacy.notices.some((n) => n.description.startsWith('core-text-overfull'))).toBe(false);
    });

    it('reflow starts the next block under the measured table (audit C r2 H1)', async () => {
        const long = 'A detailed explanation that wraps over several lines in its cell. '.repeat(4);
        const d = { schemaVersion: 1, slides: [{ id: 's1', type: 'content', title: 'Sales', blocks: [
            { kind: 'table', headers: ['Region', 'Notes'], rows: [['North', long], ['South', long]] },
            { kind: 'paragraph', text: 'After the table' },
        ] }] } as unknown as SlideDeckIr;
        const r = await render(d, 'reflow');
        const table = r.calls.find((c) => c.method === 'addTable');
        const para = r.calls.find((c) => c.method === 'addText' && JSON.stringify(c.args[0]).includes('After the table'));
        const ty = (table?.args[1] as { y: number }).y;
        const py = (para?.args[1] as { y: number }).y;
        // two wrapped rows plus the header are clearly taller than three fixed 0.35 in rows
        expect(py - ty).toBeGreaterThan(3 * 0.35 + 0.2);
    });

    it('reflow reports a single row too tall for the slide (audit C r3 H1)', async () => {
        const huge = 'A very long cell that wraps over many lines at the minimum font size. '.repeat(120);
        const d = { schemaVersion: 1, slides: [{ id: 's1', type: 'content', title: 'Notes', blocks: [{ kind: 'table', headers: ['Item', 'Notes'], rows: [['One', huge]] }] }] } as unknown as SlideDeckIr;
        const r = await render(d, 'reflow');
        expect(r.notices.some((n) => n.description.startsWith('core-text-overfull'))).toBe(true);
    });

    it('reflow has no page cap: a very long table is exported in full (audit C r4 H3)', async () => {
        const r = await render(deck(1500), 'reflow');
        expect(bodyRows(r.calls).length).toBe(1500);
        expect(r.notices.some((n) => n.description.startsWith('core-text-overfull'))).toBe(false);
    });

    it('the type scale floors core text at 14 and everything at 12, raised to the brand minimum', () => {
        expect(reflowFloorPt('core', theme)).toBe(14);
        expect(reflowFloorPt('secondary', theme, 'footer')).toBe(12);
        expect(reflowFloorPt('secondary', { ...theme, minFont: { body: 16, caption: 13, table: 15, footer: 13 } }, 'table')).toBe(15);
        expect(roleSteps('core')).toEqual([16, 14]);
    });
});
