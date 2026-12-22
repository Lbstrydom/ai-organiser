/** PowerPoint template mode in the PPTX renderer: one slide per planned slide, drawn content inside the body area. */
import { describe, expect, it } from 'vitest';
import { fitBandLines, renderDeckToPptx } from '../src/services/presentationIr/irToPptx';
import { planTemplateSlides, type TemplateRenderTarget } from '../src/services/slideTemplate/templateLayoutResolver';
import type { ExportTheme } from '../src/services/export/exportTheme';
import type { Block, SlideDeckIr, SlideIr } from '../src/services/presentationIr/slideIr';
import { scannedProfile } from './helpers/slideTemplateFixture';

interface Drawn { op: string; text?: string; x?: number; y?: number; w?: number; h?: number; rows?: unknown[] }
interface StubSlide { drawn: Drawn[]; notes: string[] }

function stub(failAt = -1) {
    const slides: StubSlide[] = [];
    const record = (sl: StubSlide, op: string, text: string | undefined, o: Record<string, unknown> | undefined) =>
        sl.drawn.push({ op, text, x: o?.x as number, y: o?.y as number, w: o?.w as number, h: o?.h as number });
    class Slide {
        background: unknown;
        constructor(private readonly sl: StubSlide) {}
        addText(t: unknown, o: Record<string, unknown>) { record(this.sl, 'text', typeof t === 'string' ? t : JSON.stringify(t), o); }
        addShape(_k: string, o: Record<string, unknown>) { record(this.sl, 'shape', undefined, o); }
        addTable(r: unknown[], o: Record<string, unknown>) { record(this.sl, 'table', undefined, o); this.sl.drawn[this.sl.drawn.length - 1].rows = r; }
        addChart(_t: unknown, _d: unknown, o: Record<string, unknown>) { record(this.sl, 'chart', undefined, o); }
        addImage(o: Record<string, unknown>) { record(this.sl, 'image', undefined, o); }
        addNotes(n: string) { this.sl.notes.push(n); }
    }
    class Pptx {
        layout = '';
        addSlide() {
            if (slides.length === failAt) throw new Error('no more slides');
            const sl: StubSlide = { drawn: [], notes: [] };
            slides.push(sl);
            return new Slide(sl);
        }
        async write() { return new ArrayBuffer(8); }
    }
    return { slides, Pptx };
}

const theme: ExportTheme = { primaryColor: '1F4E79', accentColor: 'C55A11', sectionBg: '1F4E79', bodyColor: '222222', fontFace: 'Arial', fontSize: 18 };
const P = { kind: 'planned' } as const;
const TIMELINE = {
    kind: 'timeline', scale: 'dates',
    milestones: ['Survey', 'Pilot opens', 'Contract renewed', 'Full rollout'].map((label, i) => ({ label, date: `2026-0${i + 1}`, status: 'planned', provenance: P })),
} as unknown as Block;
const TREE = {
    kind: 'tree', type: 'issue',
    nodes: [{ id: 'r', label: 'Delays', role: 'root' }, { id: 'a', label: 'Downtime', role: 'branch' }, { id: 'b', label: 'Windows', role: 'branch' }, { id: 'a1', label: 'Parts', role: 'leaf' }],
    edges: [{ from: 'r', to: 'a' }, { from: 'r', to: 'b' }, { from: 'a', to: 'a1' }],
} as unknown as Block;
const slide = (s: Partial<SlideIr>): SlideIr => ({ type: 'content', blocks: [], ...s } as SlideIr);
const deckOf = (...slides: SlideIr[]): SlideDeckIr => ({ slides } as SlideDeckIr);

async function target(deck: SlideDeckIr): Promise<TemplateRenderTarget> {
    const { profile, inspection } = await scannedProfile();
    const t = planTemplateSlides(deck, profile, inspection, 12);
    if (!t.ok) throw new Error(t.error);
    return t.value;
}

const EPS = 1e-6;
const inside = (d: Drawn, r: { x: number; y: number; w: number; h: number }) =>
    d.x! >= r.x - EPS && d.y! >= r.y - EPS && d.x! + (d.w ?? 0) <= r.x + r.w + EPS && d.y! + (d.h ?? 0) <= r.y + r.h + EPS;

describe('renderDeckToPptx in template mode', () => {
    const deck = deckOf(
        slide({ type: 'title', title: 'Harbour plan', subtitle: 'Board, March' }),
        slide({ title: 'Timeline', blocks: [TIMELINE], sources: ['Port survey 2026'], notes: 'Say the dates.' }),
        slide({ title: 'Causes', blocks: [TREE] }),
        slide({ title: 'Short', blocks: [{ kind: 'paragraph', text: 'One line.' } as Block] }),
    );

    it('draws one slide per planned slide and returns that plan for the writer', async () => {
        const t = await target(deck);
        const { slides, Pptx } = stub();
        const r = await renderDeckToPptx(deck, theme, { pptxModule: Pptx as never, template: t });
        if (!r.ok) throw new Error(r.error);
        expect(slides).toHaveLength(t.plan.length);
        expect(r.value.templatePlan).toEqual(t.plan);
        expect(r.value.slideCount).toBe(t.plan.length);
    });

    it('leaves titles and placeholder text to the template, and draws natively inside the body area', async () => {
        const t = await target(deck);
        const { slides, Pptx } = stub();
        const r = await renderDeckToPptx(deck, theme, { pptxModule: Pptx as never, template: t });
        if (!r.ok) throw new Error(r.error);
        const all = slides.flatMap((s) => s.drawn);
        for (const title of ['Harbour plan', 'Board, March', 'Timeline', 'Causes', 'Short', 'One line.']) {
            expect(all.some((d) => d.text === title)).toBe(false);
        }
        t.plan.forEach((o, i) => {
            if (o.blocks.length === 0) return;
            const drawn = slides[i].drawn.filter((d) => !(d.text ?? '').startsWith('Source'));
            expect(drawn.length).toBeGreaterThan(0);
            expect(drawn.filter((d) => d.op === 'image')).toEqual([]);
            for (const d of drawn) expect(inside(d, o.bodyRect!)).toBe(true);
        });
    });

    it('puts the source line in its band under the body, and the notes on the slide', async () => {
        const t = await target(deck);
        const { slides, Pptx } = stub();
        await renderDeckToPptx(deck, theme, { pptxModule: Pptx as never, template: t });
        const i = t.plan.findIndex((o) => o.sourceIndex === 1);
        const source = slides[i].drawn.find((d) => (d.text ?? '').includes('Port survey 2026'))!;
        expect(source).toBeDefined();
        expect(inside(source, t.plan[i].sourceBand!)).toBe(true);
        expect(slides[i].notes).toEqual(['Say the dates.']);
    });

    it('moves sources that do not fit their band to the notes, in full, and says so in the band', async () => {
        const sources = Array.from({ length: 12 }, (_, i) => `Port survey volume ${i + 1}, harbour authority annual statistics and berth delay register`);
        const d = deckOf(slide({ type: 'title', title: 'Cover' }), slide({ title: 'Many sources', blocks: [TIMELINE], sources, footnotes: ['Footnote one.'], notes: 'Say it.' }));
        const t = await target(d);
        const { slides, Pptx } = stub();
        const r = await renderDeckToPptx(d, theme, { pptxModule: Pptx as never, template: t });
        if (!r.ok) throw new Error(r.error);
        const i = t.plan.findIndex((o) => o.sourceIndex === 1);
        const band = slides[i].drawn.find((x) => inside(x, t.plan[i].sourceBand!) && x.op === 'text')!;
        expect(band.text).toContain('Sources in speaker notes.');
        const notes = slides[i].notes.join('\n');
        expect(notes.startsWith('Say it.')).toBe(true);
        expect(notes).toContain('Footnote one.');
        for (const src of sources) expect(notes).toContain(src);
        expect(r.value.notices.some((n) => n.description.includes('moved to the speaker notes'))).toBe(true);
    });

    it('stops rather than shift later slides when a slide cannot be added', async () => {
        const t = await target(deck);
        const { Pptx } = stub(1);
        const r = await renderDeckToPptx(deck, theme, { pptxModule: Pptx as never, template: t });
        expect(r.ok).toBe(false);
    });

    it('continues an overlong table on a slide of the same layout under reflow', async () => {
        const table = { kind: 'table', headers: ['Item', 'Owner'], rows: Array.from({ length: 40 }, (_, i) => [`Row ${i}`, 'Team']) } as unknown as Block;
        const long = deckOf(slide({ type: 'title', title: 'Cover' }), slide({ title: 'Register', blocks: [table] }));
        const t = await target(long);
        const { slides, Pptx } = stub();
        const r = await renderDeckToPptx(long, theme, { pptxModule: Pptx as never, template: t, overflowPolicy: 'reflow' });
        if (!r.ok) throw new Error(r.error);
        const plan = r.value.templatePlan!;
        expect(plan.length).toBeGreaterThan(t.plan.length);
        expect(slides).toHaveLength(plan.length);
        const cont = plan[t.plan.length];
        expect(cont.layoutPath).toBe(t.plan[t.plan.length - 1].layoutPath);
        expect(cont.slots.title).toMatch(/^Register \(continued, page 2\)/);
        for (const o of plan.slice(t.plan.length)) expect(o.layoutPath).toBe(cont.layoutPath);
        // Every row lands exactly once, in order: the table's header row repeats on each page, the body rows do not.
        const cellText = (c: unknown): string => (typeof c === 'object' && c !== null && 'text' in c ? String((c as { text: unknown }).text) : String(c));
        const body = slides.flatMap((sl) => sl.drawn.filter((d) => d.op === 'table').flatMap((d) => (d.rows ?? []).slice(1)))
            .map((row) => (row as unknown[]).map(cellText)[0]);
        expect(body).toEqual(Array.from({ length: 40 }, (_, i) => `Row ${i}`));
    });

    /** Every text drawn on the slides, in order. */
    const textsOf = (slides: Array<{ drawn: Array<{ op: string; text?: unknown }> }>): string => slides.flatMap((sl) => sl.drawn.filter((d) => d.op === 'text').map((d) => JSON.stringify(d.text))).join('\n');

    it('continues what does not fit on more slides of the same layout, in order and once', async () => {
        const paras = Array.from({ length: 30 }, (_, i) => ({ kind: 'paragraph', text: `Point ${i}. ${'with words '.repeat(20)}` }) as Block);
        const long = deckOf(slide({ type: 'title', title: 'Cover' }), slide({ title: 'Register', blocks: [TIMELINE, ...paras] }));
        const t = await target(long);
        const { slides, Pptx } = stub();
        const r = await renderDeckToPptx(long, theme, { pptxModule: Pptx as never, template: t });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.templatePlan!.length).toBe(slides.length);
        expect(slides.length).toBeGreaterThan(t.plan.length);
        expect([...textsOf(slides).matchAll(/Point (\d+)\./g)].map((m) => Number(m[1]))).toEqual(Array.from({ length: 30 }, (_, i) => i));
    });

    it('keeps the blocks after a long table behind its last row', async () => {
        const table = { kind: 'table', headers: ['Item'], rows: Array.from({ length: 40 }, (_, i) => [`Row ${i}`]) } as unknown as Block;
        const long = deckOf(slide({ type: 'title', title: 'Cover' }), slide({ title: 'Register', blocks: [table, { kind: 'paragraph', text: 'After the table' } as Block] }));
        const { slides, Pptx } = stub();
        const r = await renderDeckToPptx(long, theme, { pptxModule: Pptx as never, template: await target(long) });
        if (!r.ok) throw new Error(r.error);
        expect(slides.reduce((n, sl) => n + sl.drawn.filter((d) => d.op === 'table').reduce((k, d) => k + (d.rows ?? []).length - 1, 0), 0)).toBe(40);
        expect(textsOf(slides.slice(0, -1))).not.toContain('After the table');
        expect(textsOf(slides.slice(-1))).toContain('After the table');
    });

    it('keeps the caption right under its picture, inside the body area, whatever the area is', async () => {
        const picture = { kind: 'image', dataUri: 'data:image/png;base64,AAAA', alt: 'Curve' } as unknown as Block;
        for (let k = 0; k < 40; k++) {
            const d = deckOf(slide({ type: 'title', title: 'Cover' }), slide({ title: 'Prices', blocks: [{ kind: 'caption', text: 'Above' } as Block, picture, { kind: 'caption', text: 'Below' } as Block] }));
            const t = await target(d);
            const body = { x: 0.31, y: 4 / 3 + k / 77, w: 11.4, h: 47 / 9 + k / 61 };
            const at = { ...t, plan: t.plan.map((o, i) => (i === 1 ? { ...o, bodyRect: body } : o)) };
            const { slides, Pptx } = stub();
            const r = await renderDeckToPptx(d, { ...theme, fontSize: 14, minFont: { body: 12, caption: 10, table: 11, footer: 9 } }, { pptxModule: Pptx as never, template: at });
            if (!r.ok) throw new Error(r.error);
            expect(slides).toHaveLength(t.plan.length);
            const drawn = slides[1].drawn as unknown as Array<{ op: string; text?: unknown; x: number; y: number; h: number }>;
            const img = drawn.find((q) => q.op === 'image')!; const cap = drawn.find((q) => q.text === 'Below')!;
            expect(cap.y).toBeGreaterThanOrEqual(img.y + img.h);
            expect(cap.y + cap.h).toBeLessThanOrEqual(body.y + body.h + 0.002);
        }
    });

    /** Renders one content slide after a cover; the text sizes and heights drawn on it. */
    const bodyTheme: ExportTheme = { ...theme, fontSize: 14, minFont: { body: 12, caption: 10, table: 11, footer: 9 } };
    async function draw(...blocks: unknown[]) {
        const d = deckOf(slide({ type: 'title', title: 'Cover' }), slide({ title: 'Body', blocks: blocks as Block[] }));
        const t = await target(d);
        const sizes: Array<Array<{ op: string; pt?: number; o: Record<string, number>; text?: unknown }>> = [];
        class Pptx {
            layout = '';
            addSlide() {
                const on: (typeof sizes)[number] = []; sizes.push(on);
                const rec = (op: string, o: Record<string, number>, text?: unknown) => { on.push({ op, pt: o.fontSize, o, text }); };
                return { addText: (x: unknown, o: Record<string, number>) => rec('text', o, x), addShape: (_: string, o: Record<string, number>) => rec('shape', o), addTable: (r: unknown, o: Record<string, number>) => rec('table', o, r), addChart: (_: unknown, data: unknown, o: Record<string, number>) => rec('chart', o, data), addImage: (o: Record<string, number>) => rec('image', o), addNotes() {} };
            }
            async write() { return new ArrayBuffer(8); }
        }
        const r = await renderDeckToPptx(d, bodyTheme, { pptxModule: Pptx as never, template: t });
        if (!r.ok) throw new Error(r.error);
        const body = t.plan[1].bodyRect!;
        for (const s of sizes.slice(1)) for (const x of s) expect((x.o.y ?? 0) + (x.o.h ?? 0), JSON.stringify(x.text)).toBeLessThanOrEqual(body.y + body.h + 0.002);
        return { slides: sizes.slice(1), body };
    }
    const CARDS = { kind: 'stat-grid', cards: [{ value: '310', label: 'Cups' }, { value: '12', label: 'Sites' }] };
    const BARS = { kind: 'bar-chart', unit: 'k', axisLabel: 'Cups (k)', bars: [310, 340, 360, 390].map((value, i) => ({ label: `Q${i + 1}`, value, pct: 80 + i })) };
    const LINE = { kind: 'line-chart', series: [{ label: 'Cups', points: [{ x: 'Q1', y: 1 }, { x: 'Q2', y: 2 }] }] };
    const para = (n: number) => ({ kind: 'paragraph', text: 'with words '.repeat(n) });

    it('uses larger text and taller blocks when a slide has room', async () => {
        const { slides, body } = await draw({ kind: 'paragraph', text: 'One line.' }, CARDS, BARS);
        expect(slides).toHaveLength(1);
        const text = slides[0].find((x) => x.text === 'One line.')!;
        expect(text.pt).toBeGreaterThan(14);
        expect(text.pt).toBeLessThanOrEqual(20);
        const lowest = Math.max(...slides[0].map((x) => x.o.y + (x.o.h ?? 0)));
        expect(lowest - body.y).toBeGreaterThan(0.75 * body.h);
    });

    it('makes a short table taller, and its text larger', async () => {
        const { slides } = await draw({ kind: 'table', headers: ['Item', 'Owner'], rows: [['Beans', 'Ana'], ['Cups', 'Ben']] });
        const table = slides[0].find((x) => x.op === 'table')!;
        expect(table.pt).toBeGreaterThan(12);
        expect((table.o.rowH as unknown as number[])[0]).toBeGreaterThan(0.45);
    });

    it('draws a full slide as designed: same sizes, no stretch', async () => {
        const { slides } = await draw({ kind: 'table', headers: ['Item'], rows: Array.from({ length: 13 }, (_, i) => [`Row ${i}`]) });
        const table = slides[0].find((x) => x.op === 'table')!;
        expect(table.pt).toBe(12);
        expect(table.o.rowH).toBeUndefined();
    });

    it('keeps one text size across the pages of a slide that continues', async () => {
        const { slides } = await draw(...Array.from({ length: 11 }, () => para(35)));
        expect(slides.length).toBeGreaterThan(1);
        expect(new Set(slides.flat().filter((x) => x.op === 'text').map((x) => x.pt))).toEqual(new Set([14]));
    });

    it('keeps text at a size where a long word still fits its card', async () => {
        const word = 'Internationalised';
        const { slides } = await draw({ kind: 'process-flow', steps: Array.from({ length: 6 }, () => ({ title: word })) });
        const step = slides[0].find((x) => x.text === word)!;
        expect((word.length * step.pt! * 0.58) / 72).toBeLessThanOrEqual(step.o.w);
    });

    it.each([['a line chart', LINE, ['Cups', 'Q1', 'Q2']], ['a bar chart', BARS, ['310', '340', '360', '390', 'Q1', 'Q4']], ['a diagram', TIMELINE, ['Survey', 'Pilot opens', 'Contract renewed', 'Full rollout']]])('continues %s that gets too little room, whole, on the next slide', async (_, block, parts) => {
        const { slides } = await draw(para(110), para(45), block);
        expect(slides).toHaveLength(2);
        expect(slides[0].every((x) => x.op === 'text')).toBe(true);
        const there = JSON.stringify(slides[1].map((x) => x.text));
        const here = JSON.stringify(slides[0].map((x) => x.text));
        for (const p of parts) { expect(there).toContain(p); expect(here).not.toContain(p); }
    });

    it('refuses rather than ship a column with content left off, and says on which slide', async () => {
        const paras = Array.from({ length: 30 }, (_, i) => ({ kind: 'paragraph', text: `Point ${i} ${'with words '.repeat(20)}` }) as Block);
        const long = deckOf(slide({ type: 'title', title: 'Cover' }), slide({ title: 'Register', blocks: [{ kind: 'two-column', left: paras, right: [] } as unknown as Block] }));
        const { Pptx } = stub();
        const r = await renderDeckToPptx(long, theme, { pptxModule: Pptx as never, template: await target(long) });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toBe('slide-template-content-too-large:2');
    });

    it('is today\'s output when no template is given', async () => {
        const a = stub(); const b = stub();
        await renderDeckToPptx(deck, theme, { pptxModule: a.Pptx as never });
        await renderDeckToPptx(deck, theme, { pptxModule: b.Pptx as never, template: undefined });
        expect(b.slides).toEqual(a.slides);
        expect(a.slides.flatMap((s) => s.drawn).some((d) => d.text === 'Harbour plan')).toBe(true);
    });
});

describe('fitBandLines', () => {
    const measure = (l: string): number => (l === 'MOVED' ? 1 : l.length);
    it('keeps every line that fits', () => {
        expect(fitBandLines(['aa', 'bb'], 4, 'MOVED', measure)).toEqual({ lines: ['aa', 'bb'], moved: false });
    });
    it('reserves the moved line\'s height before placing source lines', () => {
        // The first line alone fills the band exactly: it gives way to the moved line rather than overflow.
        const r = fitBandLines(['aaa', 'bb'], 3, 'MOVED', measure);
        expect(r).toEqual({ lines: ['MOVED'], moved: true });
        expect(r.lines.reduce((n, l) => n + measure(l), 0)).toBeLessThanOrEqual(3);
        expect(fitBandLines(['aa', 'bb', 'cc'], 4, 'MOVED', measure)).toEqual({ lines: ['aa', 'MOVED'], moved: true });
    });
    it('shows only the moved line when nothing else fits', () => {
        expect(fitBandLines(['aaaa'], 0.5, 'MOVED', measure)).toEqual({ lines: ['MOVED'], moved: true });
    });
});
