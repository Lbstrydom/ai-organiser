import { describe, it, expect } from 'vitest';
import { layoutTimeline, TIMELINE_LAYOUT_WORDS, type TimelineLayout, type TimelineDrawing } from '../src/services/presentationIr/timelineLayout';
import { normaliseTimelineBlock, type TimelineBlock } from '../src/services/presentationIr/timelineBlocks';
import { patternFonts, PATTERN_MAX_H, type LayoutItem, type LayoutShape, type LayoutText } from '../src/services/presentationIr/patternLayout';
import { resolveTheme } from '../src/services/export/exportTheme';
import { DisplayTextLeak } from '../src/services/presentationIr/displayText';

const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);
const fonts = patternFonts(theme);
const P = { kind: 'planned' } as const;

function tl(dates: string[], label = (i: number) => `Milestone ${i + 1}`, scale: 'dates' | 'phases' = 'dates', extra: Record<string, unknown> = {}): TimelineBlock {
    const n = normaliseTimelineBlock({
        kind: 'timeline', scale,
        milestones: dates.map((d, i) => (scale === 'dates' ? { label: label(i), date: d, provenance: P, ...extra } : { label: label(i), phase: d, provenance: P, ...extra })),
    });
    if (!n.block) throw new Error(`fixture degraded: ${n.warnings.join()}`);
    return n.block;
}
const run = (b: TimelineBlock, w = 11.8, o: { maxH?: number; small?: number } = {}): TimelineDrawing =>
    layoutTimeline(b, { w, maxH: o.maxH ?? PATTERN_MAX_H, fonts: { ...fonts, small: o.small ?? fonts.small } });
function drawn(d: TimelineDrawing): TimelineLayout {
    if (d.kind !== 'drawn') throw new Error('expected a drawing');
    return d.layout;
}
const shapes = (l: TimelineLayout): LayoutShape[] => l.items.filter((i): i is LayoutShape => i.k === 'shape');
const texts = (l: TimelineLayout): LayoutText[] => l.items.filter((i): i is LayoutText => i.k === 'text');
const cx = (s: LayoutShape): number => s.x + s.w / 2;
const box = (i: LayoutItem): [number, number, number, number] => [(i as LayoutText).x, (i as LayoutText).y, (i as LayoutText).x + (i as LayoutText).w, (i as LayoutText).y + (i as LayoutText).h];
const hit = (a: LayoutItem, b: LayoutItem): boolean => {
    const [ax0, ay0, ax1, ay1] = box(a); const [bx0, by0, bx1, by1] = box(b);
    return ax0 < bx1 - 1e-6 && bx0 < ax1 - 1e-6 && ay0 < by1 - 1e-6 && by0 < ay1 - 1e-6;
};
/** Everything is inside the rectangle, and no two text boxes (labels) collide. */
function expectSound(l: TimelineLayout, w: number, maxH = PATTERN_MAX_H): void {
    expect(l.height).toBeLessThanOrEqual(maxH + 1e-6);
    for (const i of l.items) {
        const [x0, y0, x1, y1] = box(i);
        expect(x0).toBeGreaterThanOrEqual(-1e-6);
        expect(y0).toBeGreaterThanOrEqual(-1e-6);
        expect(x1).toBeLessThanOrEqual(w + 1e-6);
        expect(y1).toBeLessThanOrEqual(l.height + 1e-6);
    }
    const ts = texts(l);
    for (let a = 0; a < ts.length; a++) for (let b = a + 1; b < ts.length; b++) expect(hit(ts[a], ts[b]), `${ts[a].lines} vs ${ts[b].lines}`).toBe(false);
}

describe('one true time scale', () => {
    it('very uneven intervals: marker spacing is proportional to the days between dates, never nudged', () => {
        const l = drawn(run(tl(['2025-01-01', '2025-02-01', '2025-12-01'])));
        const [a, b, c] = shapes(l).map(cx);
        expect((b - a) / (c - b)).toBeCloseTo(31 / 303, 3);
        expectSound(l, 11.8);
    });
    it('a partial date sits at the start of its period on the same scale', () => {
        const l = drawn(run(tl(['2025', '2025-07', '2026'])));
        const [a, b, c] = shapes(l).map(cx);
        expect((b - a) / (c - a)).toBeCloseTo(181 / 365, 2);
    });
    it('equal dates share ONE marker with stacked labels', () => {
        const l = drawn(run(tl(['2025-03', '2025-03', '2025-09'], (i) => `Task ${['A', 'B', 'C'][i]}`)));
        expect(shapes(l)).toHaveLength(2);
        const stacked = texts(l).find((t) => t.lines.length === 2);
        expect(stacked?.lines.join(' ')).toMatch(/Task A.*Task B/);
        expectSound(l, 11.8);
    });
    it('phases are evenly spaced and the layout says so', () => {
        const l = drawn(run(tl(['Discover', 'Design', 'Deliver', 'Review'], undefined, 'phases')));
        const xs = shapes(l).map(cx);
        const gaps = xs.slice(1).map((x, i) => x - xs[i]);
        for (const g of gaps) expect(g).toBeCloseTo(gaps[0], 6);
        // Changed with the display-text fix: the spacing note is a notice for the deck's checks, not slide text.
        const d = run(tl(['Discover', 'Design', 'Deliver', 'Review'], undefined, 'phases'));
        expect(d.notes).toContain(TIMELINE_LAYOUT_WORDS.evenlySpaced);
        expect(texts(l).some((t) => t.lines.join().includes(TIMELINE_LAYOUT_WORDS.evenlySpaced))).toBe(false);
    });
});

describe('labels: lanes, clamping, fallbacks', () => {
    it('neighbours closer than a label width alternate above and below the axis, with leaders, without a collision', () => {
        const b = tl(Array.from({ length: 10 }, (_, i) => `2025-${String(i + 1).padStart(2, '0')}-01`));
        const l = drawn(run(b));
        expect(l.mode).toBe('axis');
        const ys = new Set(texts(l).filter((t) => t.bold).map((t) => Math.round(t.y * 100)));
        expect(ys.size).toBeGreaterThan(1);                 // both sides of the axis
        const axisY = l.items.find((i) => i.k === 'rect')!.y;
        const sides = new Set(texts(l).filter((t) => t.bold).map((t) => (t.y < axisY ? 'above' : 'below')));
        expect(sides.size).toBe(2);
        expect(l.items.filter((i) => i.k === 'rect').length).toBe(1 + 10);   // the axis + one leader per marker
        expectSound(l, 11.8);
    });
    it('a tight cluster (leaders would cross nearer labels) falls to a column or the table, never an overlap', () => {
        const d = run(tl(['2025-03-01', '2025-03-03', '2025-03-05', '2025-03-07', '2025-09-01', '2026-01-01']));
        expect(['drawn', 'table']).toContain(d.kind);
        if (d.kind === 'drawn') expectSound(d.layout, 11.8);
    });
    it('uses at most 3 lanes per side', () => {
        const l = drawn(run(tl(['2025-03-01', '2025-03-02', '2025-03-03', '2025-03-04', '2025-03-05', '2025-03-06'])));
        const dateYs = [...new Set(texts(l).filter((t) => t.bold).map((t) => t.y))].sort((p, q) => p - q);
        expect(dateYs.length).toBeLessThanOrEqual(6);
        expectSound(l, 11.8);
    });
    it('a long first and last label stays inside the rectangle; the marker never moves', () => {
        const longL = (i: number) => (i === 0 || i === 3 ? 'An unusually long milestone label for the very first and last milestones of the plan' : `Mid ${i}`);
        const b = tl(['2025-01-01', '2025-04-01', '2025-08-01', '2025-12-31'], longL);
        const l = drawn(run(b, 9));
        expectSound(l, 9);
        const [first, , , last] = shapes(l).map(cx);
        expect(first).toBeLessThan(0.5);                    // at the true start of the scale
        expect(last).toBeGreaterThan(9 - 0.5);
        const dates = texts(l).filter((t) => t.bold);
        expect(Math.min(...dates.map((t) => t.x))).toBeGreaterThanOrEqual(0);
        expect(Math.max(...dates.map((t) => t.x + t.w))).toBeLessThanOrEqual(9 + 1e-6);
    });
    it('a narrow chart-commentary slot still lays out or falls back, never overflows', () => {
        const w = 5.2;
        const d = run(tl(['2025-01', '2025-03', '2025-05', '2025-07', '2025-09']), w);
        if (d.kind === 'drawn') expectSound(d.layout, w);
        else expect(d.kind).toBe('table');
    });
    it('lane exhaustion falls to a label column: numbered markers, labels listed in order with their dates', () => {
        const dates = Array.from({ length: 9 }, (_, i) => `2025-03-${String(i + 1).padStart(2, '0')}`);
        const wide = run(tl(dates), 11.8);
        expect(wide.kind).toBe('drawn');
        const l = drawn(wide);
        // Nine markers a day apart on a year-long scale cannot be numbered side by side: when the
        // axis lanes are exhausted the result is a column (spread dates) or the table, never overlap.
        expect(['axis', 'column']).toContain(l.mode);
        expectSound(l, 11.8);

        const spread = tl(Array.from({ length: 9 }, (_, i) => `2025-${String(i + 1).padStart(2, '0')}-01`).concat(['2025-10-01']), (i) => `Long label ${i + 1} of the plan with detail that wraps a lane`);
        const d = run(spread, 11.8, { maxH: 3.2 });
        const col = drawn(d);
        expect(col.mode).toBe('column');
        const numbers = texts(col).filter((t) => /^\d+$/.test(t.lines[0]));
        expect(numbers.map((t) => t.lines[0])).toEqual(spread.milestones.map((_, i) => String(i + 1)));
        const rows = texts(col).filter((t) => /^\d+\. /.test(t.lines[0]));
        expect(rows).toHaveLength(10);
        rows.forEach((r, i) => expect(r.lines[0]).toContain(`${spread.milestones[i].date}`));
        expectSound(col, 11.8, 3.2);
    });
    it('then the table: when the column does not fit either, the layout says so (lossless fallback)', () => {
        const b = tl(Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, '0')}-01`), (i) => `A quite long descriptive milestone label number ${i + 1}`);
        expect(run(b, 11.8, { maxH: 1.4 }).kind).toBe('table');
        expect(run(b, 3.0).kind).toBe('table');             // no room for a column beside the axis
    });
    it('a brand with a large minimum font gets fewer lanes, then a column or the table, never a clipped label', () => {
        const b = tl(['2025-01', '2025-02', '2025-03', '2025-04', '2025-05', '2025-06']);
        const small = run(b, 11.8);
        const big = run(b, 11.8, { small: 26 });
        expect(small.kind).toBe('drawn');
        if (big.kind === 'drawn') expectSound(big.layout, 11.8);
        for (const fontPt of [20, 26, 32]) {
            const d = run(b, 11.8, { small: fontPt });
            if (d.kind === 'drawn') expectSound(d.layout, 11.8);
        }
    });
});

// Changed with the display-text fix: status is a typed field drawn deliberately (marker shape plus
// a legend word, or its own word in the label column), and provenance and the unverified reason are
// notes for the renderer's notices; a label is only the milestone's own words.
describe('what a timeline says (status in its own item, reviewer notes as notices)', () => {
    const MIXED = () => normaliseTimelineBlock({
        kind: 'timeline', scale: 'dates', milestones: [
            { label: 'Pilot', date: '2025-03', status: 'done', provenance: { kind: 'sourced', temporalRefId: 'x' } },
            { label: 'Launch', date: '2025-09', status: 'planned', provenance: P },
            { label: 'Review', date: '2026-01', status: 'current', provenance: P, invalid: 'date differs from its evidence' },
        ],
    }).block as TimelineBlock;

    it('labels carry only their own words; status is a legend word next to its marker shape', () => {
        const d = run(MIXED());
        const l = drawn(d);
        const all = texts(l).flatMap((t) => t.lines);
        expect(all).toContain('Pilot');
        expect(all).toContain('Launch');
        expect(all.join(' | ')).not.toMatch(/\((done|planned|current|proposed)\)|unverified/i);
        for (const w of ['Done', 'Current', 'Planned']) expect(all).toContain(w);
        // Three status shapes on the axis, the same three in the legend, plus the unverified diamond mark.
        expect(new Set(shapes(l).map((s) => `${s.shape}/${s.color}`))).toEqual(new Set(['circle/primary', 'ring/primary', 'circle/accent', 'diamond/neg']));
    });

    it('provenance and the unverified reason are notes (for notices), never text', () => {
        const d = run(MIXED());
        expect(d.notes.some((n) => n.startsWith('Proposed') && n.includes('"Launch"'))).toBe(true);
        expect(d.notes).toContain('Milestone "Review" is unverified: date differs from its evidence');
    });

    it('a group mixing statuses falls to the label column, which prints each status as its own word', () => {
        const b = normaliseTimelineBlock({ kind: 'timeline', scale: 'dates', milestones: [
            { label: 'Alpha', date: '2025-03', status: 'done', provenance: P }, { label: 'Beta', date: '2025-03', status: 'planned', provenance: P }, { label: 'Gamma', date: '2025-09', status: 'current', provenance: P },
        ] }).block as TimelineBlock;
        const l = drawn(run(b));
        expect(l.mode).toBe('column');
        const t = texts(l);
        expect(t.some((x) => x.lines[0] === 'Planned' && x.bold)).toBe(true);
        expect(t.some((x) => x.lines[0].endsWith('Beta'))).toBe(true);
    });

    it('a forced leak into a label is rejected by the display-text guard', () => {
        const b = tl(['2025-01', '2025-06'], (i) => (i === 0 ? 'Kickoff — unverified: no source' : 'Close'));
        expect(() => run(b)).toThrow(DisplayTextLeak);
    });
});

// Audit M17: axis-mode eligibility counted the legend's height but not its width, so a narrow
// timeline using several statuses drew its legend past the rectangle's right edge.
describe('the status legend stays inside the rectangle', () => {
    const statused = (): TimelineBlock => {
        const n = normaliseTimelineBlock({
            kind: 'timeline', scale: 'dates', milestones: [
                { label: 'Dock survey', date: '2025-01', status: 'done', provenance: P },
                { label: 'Crane trial', date: '2025-09', status: 'current', provenance: P },
                { label: 'Full service', date: '2026-06', status: 'planned', provenance: P },
            ],
        });
        if (!n.block) throw new Error('fixture degraded');
        return n.block;
    };

    it('at every width an axis drawing is sound: the legend wraps or the timeline falls back', () => {
        for (const w of [1.4, 1.8, 2.2, 2.6, 3, 3.5, 4, 5, 6, 8, 11.8]) {
            const d = run(statused(), w);
            if (d.kind === 'drawn') expectSound(d.layout, w);
        }
    });

    it('a narrow axis drawing keeps all three legend words, each inside the rectangle', () => {
        const w = 2.2;
        const d = run(statused(), w);
        if (d.kind !== 'drawn' || d.layout.mode !== 'axis') return;
        const words = texts(d.layout).filter((t) => ['done', 'current', 'planned'].some((s) => t.lines.join(' ').toLowerCase() === s));
        expect(words).toHaveLength(3);
        for (const t of words) expect(t.x + t.w).toBeLessThanOrEqual(w + 1e-6);
    });

    it('a wide timeline keeps its one-row legend (unchanged geometry)', () => {
        const l = drawn(run(statused(), 11.8));
        const words = texts(l).filter((t) => ['done', 'current', 'planned'].includes(t.lines.join(' ').toLowerCase()));
        expect(new Set(words.map((t) => t.y)).size).toBe(1);
    });
});
