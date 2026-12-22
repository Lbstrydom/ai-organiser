// @vitest-environment happy-dom
/**
 * Two-column slides under a brand safe area (audit M5/M13, M8). The columns split the SAME safe
 * content rectangle as a full-width block: the exhibit fit decision (`exhibitWidth`) and the
 * PowerPoint positions both come from `splitColumns(area)`, so a wide side margin and a logo
 * reserve narrow and shift the columns exactly as they narrow the full width.
 */
import { describe, it, expect } from 'vitest';
import { exhibitWidth, HTML_COLUMN_W_IN, HTML_CONTENT_W_IN } from '../src/services/presentationIr/exhibitEnv';
import { CANVAS, COL_GAP, CONTENT_WIDTH, MARGIN, splitColumns, safeContentWidth } from '../src/services/presentationIr/irLayout';
import { renderDeckToPptx } from '../src/services/presentationIr/irToPptx';
import { validateDeckIr, type SlideDeckIr } from '../src/services/presentationIr/slideIr';
import { resolveTheme, type ExportTheme } from '../src/services/export/exportTheme';
import { CapPptx } from './helpers/pptxCapture';

const WIDE = { headerBandIn: 0.9, contentTopIn: 1.6, footerBandIn: 6.9, logoReserveIn: 1, sideMarginIn: 2 };
const base = resolveTheme('navy-gold', '', '', 'Inter', 14);
const BRANDED: ExportTheme = { ...base, safeArea: WIDE };

describe('splitColumns takes the content rectangle', () => {
    it('no rectangle: the unbranded zone, unchanged', () => {
        const { left, right } = splitColumns();
        expect(left.x).toBe(MARGIN);
        expect(left.w).toBeCloseTo((CONTENT_WIDTH - COL_GAP) / 2, 9);
        expect(right.x).toBeCloseTo(MARGIN + left.w + COL_GAP, 9);
    });

    it('a rectangle: both columns inside it, a gap between them', () => {
        const area = { x: 2, w: 8.33 };
        const { left, right } = splitColumns(area);
        expect(left.x).toBe(2);
        expect(right.x + right.w).toBeCloseTo(area.x + area.w, 9);
        expect(right.x - (left.x + left.w)).toBeCloseTo(COL_GAP, 9);
    });
});

describe('exhibitWidth: a column is a split of the SAME safe width as full', () => {
    it('side margin 2 in, logo reserve 1 in: column = (8.33 - gap) / 2', () => {
        const full = safeContentWidth(WIDE, true);
        expect(full).toBeCloseTo(CANVAS.w - 4 - 1, 9);
        expect(exhibitWidth(BRANDED, 'full')).toBeCloseTo(full, 9);
        expect(exhibitWidth(BRANDED, 'column')).toBeCloseTo((full - COL_GAP) / 2, 9);
    });

    it('no brand: the preview column, as before', () => {
        expect(exhibitWidth(base, 'column')).toBeCloseTo(HTML_COLUMN_W_IN, 9);
        expect(HTML_COLUMN_W_IN).toBeCloseTo((HTML_CONTENT_W_IN - COL_GAP) / 2, 9);
    });

    it('for any safe area, a column never exceeds half the full width less the gap', () => {
        for (const side of [0.3, 0.5, 1, 1.5, 2, 3]) for (const logo of [0, 0.5, 1, 2]) {
            const t: ExportTheme = { ...base, safeArea: { ...WIDE, sideMarginIn: side, logoReserveIn: logo } };
            expect(exhibitWidth(t, 'column')).toBeLessThanOrEqual((exhibitWidth(t, 'full') - COL_GAP) / 2 + 1e-9);
        }
    });
});

const milestones = (prefix: string) => [
    { label: `${prefix} survey`, date: '2025-01', status: 'done', provenance: { kind: 'planned' } },
    { label: `${prefix} pilot`, date: '2025-09', status: 'current', provenance: { kind: 'planned' } },
    { label: `${prefix} rollout`, date: '2026-06', status: 'planned', provenance: { kind: 'planned' } },
];

function twoColumnDeck(): SlideDeckIr {
    const r = validateDeckIr({
        schemaVersion: 2, title: 'Quayside', slides: [
            { id: 'c', type: 'content', title: 'Two quays', blocks: [{
                kind: 'two-column',
                left: [{ kind: 'timeline', scale: 'dates', milestones: milestones('North quay') }],
                right: [{ kind: 'timeline', scale: 'dates', milestones: milestones('South quay') }],
            }] },
        ],
    }, { policy: { timeline: true, tree: true } });
    if (!r.ok) throw new Error(r.error);
    return r.value;
}

describe('PPTX two-column slide under a wide brand side margin (M8)', () => {
    it('both native timelines sit inside the safe rectangle, one per column', async () => {
        const inst: CapPptx[] = [];
        class P extends CapPptx { constructor() { super(); inst.push(this); } }
        const r = await renderDeckToPptx(twoColumnDeck(), BRANDED, { pptxModule: P as unknown as never });
        expect(r.ok).toBe(true);
        const calls = inst[0].slides[0].calls;
        type Geo = { x: number; y: number; w: number; h: number };
        const drawn = calls
            .filter((c) => c.method === 'addShape' || c.method === 'addText')
            .map((c) => c.args[1] as Geo)
            .filter((g) => g.y >= WIDE.contentTopIn - 1e-6);
        // The timelines are drawn natively (several markers each), not a fallback table.
        expect(calls.some((c) => c.method === 'addTable')).toBe(false);
        expect(drawn.length).toBeGreaterThan(10);
        const right = CANVAS.w - WIDE.sideMarginIn - WIDE.logoReserveIn;
        for (const g of drawn) {
            expect(g.x, JSON.stringify(g)).toBeGreaterThanOrEqual(WIDE.sideMarginIn - 1e-6);
            expect(g.x + g.w, JSON.stringify(g)).toBeLessThanOrEqual(right + 1e-6);
        }
        // Each column holds its own timeline: nothing straddles the gap between the columns.
        const { left: lc, right: rc } = splitColumns({ x: WIDE.sideMarginIn, w: right - WIDE.sideMarginIn });
        for (const g of drawn) {
            const inLeft = g.x >= lc.x - 1e-6 && g.x + g.w <= lc.x + lc.w + 1e-6;
            const inRight = g.x >= rc.x - 1e-6 && g.x + g.w <= rc.x + rc.w + 1e-6;
            expect(inLeft || inRight, JSON.stringify(g)).toBe(true);
        }
    });
});
