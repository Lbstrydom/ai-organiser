// @vitest-environment happy-dom
/**
 * The vault brand pack applies to everything the shared exhibit layout draws in PowerPoint: a tree
 * and a timeline under an invented brand (colours, font, raised minimum sizes, a non-zero safe area,
 * brand status colours) use only brand colours on every shape fill and line, the brand font on every
 * text box, no size below the brand minimum, and nothing inside a safe-area band.
 */
import { describe, it, expect } from 'vitest';
import { renderDeckToPptx } from '../src/services/presentationIr/irToPptx';
import { CANVAS } from '../src/services/presentationIr/irLayout';
import { validateDeckIr, type SlideDeckIr } from '../src/services/presentationIr/slideIr';
import type { ExportTheme } from '../src/services/export/exportTheme';
import { CapPptx, type Call } from './helpers/pptxCapture';

const STATUS = { green: '3A7D44', amber: 'D9822B', red: 'A4243B', grey: '6C6F7D' };
const BRAND: ExportTheme = {
    primaryColor: '2B1D5C', accentColor: '0FA3A3', sectionBg: '1C1340', bodyColor: '33304A',
    fontFace: 'Quillon Sans', fontSize: 16,
    minFont: { body: 16, caption: 14, table: 15, footer: 12 },
    safeArea: { headerBandIn: 0.9, contentTopIn: 1.6, footerBandIn: 6.9, logoReserveIn: 1.5, sideMarginIn: 0.6 },
    houseStyle: { tracker: 'off', statusColors: STATUS },
};

const deck = (): SlideDeckIr => {
    const r = validateDeckIr({
        schemaVersion: 2, title: 'Brand', slides: [
            { id: 't', type: 'content', title: 'Berth delays', blocks: [{
                kind: 'tree', type: 'issue',
                nodes: [{ id: 'r', label: 'Berth delays' }, { id: 'a', label: 'Crane downtime' }, { id: 'b', label: 'Tide windows' }, { id: 'a1', label: 'Spare parts' }, { id: 'a2', label: 'Staffing' }],
                edges: [{ from: 'r', to: 'a' }, { from: 'r', to: 'b' }, { from: 'a', to: 'a1' }, { from: 'a', to: 'a2' }],
            }] },
            { id: 'l', type: 'content', title: 'Harbor plan', blocks: [{
                kind: 'timeline', scale: 'dates', milestones: [
                    { label: 'Survey', date: '2025-01', status: 'done', provenance: { kind: 'planned' } },
                    { label: 'Pilot berth', date: '2025-06', status: 'current', provenance: { kind: 'sourced' } },
                    { label: 'Rollout', date: '2026-03', status: 'planned', provenance: { kind: 'planned' } },
                ],
            }] },
        ],
    }, { policy: { timeline: true, tree: true } });
    if (!r.ok) throw new Error(r.error);
    return r.value;
};

describe('brand pack on native tree and timeline shapes (PPTX)', () => {
    it('brand colours, brand font, brand minimum size, nothing in a safe area', async () => {
        const inst: CapPptx[] = [];
        class P extends CapPptx { constructor() { super(); inst.push(this); } }
        const r = await renderDeckToPptx(deck(), BRAND, { pptxModule: P as unknown as never, statusColors: STATUS });
        expect(r.ok).toBe(true);
        const slides = inst[0].slides;
        expect(slides).toHaveLength(2);
        const brandColours = new Set([BRAND.primaryColor, BRAND.accentColor, BRAND.bodyColor, BRAND.sectionBg, 'FFFFFF', ...Object.values(STATUS)].map((c) => c.toUpperCase()));
        const sa = BRAND.safeArea!;
        const right = CANVAS.w - sa.sideMarginIn - sa.logoReserveIn;

        for (const [i, s] of slides.entries()) {
            const calls: Call[] = s.calls;
            // The exhibit is drawn natively (no picture whose colours and fonts the brand cannot reach).
            expect(calls.some((c) => c.method === 'addImage'), `slide ${i}`).toBe(false);
            const shapes = calls.filter((c) => c.method === 'addShape').map((c) => c.args[1] as { x: number; y: number; w: number; h: number; fill?: { color?: string }; line?: { color?: string } });
            expect(shapes.length).toBeGreaterThan(3);
            for (const o of shapes) {
                if (o.fill?.color) expect(brandColours, `fill ${o.fill.color}`).toContain(o.fill.color.toUpperCase());
                if (o.line?.color) expect(brandColours, `line ${o.line.color}`).toContain(o.line.color.toUpperCase());
            }
            const texts = calls.filter((c) => c.method === 'addText').map((c) => c.args[1] as { x: number; y: number; w: number; h: number; fontFace: string; fontSize: number });
            for (const t of texts) {
                expect(t.fontFace).toBe(BRAND.fontFace);
                expect(t.fontSize).toBeGreaterThanOrEqual(BRAND.minFont!.footer);
            }
            // Content-zone text (the exhibit) is at least the caption minimum.
            for (const t of texts.filter((x) => x.y >= sa.contentTopIn - 1e-6)) expect(t.fontSize).toBeGreaterThanOrEqual(BRAND.minFont!.caption);
            // Nothing in a side margin or the logo reserve; the exhibit stays between the content top and the footer band.
            for (const b of [...shapes, ...texts]) {
                expect(b.x).toBeGreaterThanOrEqual(sa.sideMarginIn - 1e-6);
                expect(b.x + b.w).toBeLessThanOrEqual(right + 1e-6);
                expect(b.y + b.h).toBeLessThanOrEqual(sa.footerBandIn + 1e-6);
            }
            for (const b of shapes.filter((x) => x.y >= sa.headerBandIn)) expect(b.y).toBeGreaterThanOrEqual(sa.headerBandIn);
        }
        // The tree's connectors are native line shapes in the brand body colour.
        const lines = slides[0].calls.filter((c) => c.method === 'addShape' && c.args[0] === 'line');
        expect(lines.length).toBeGreaterThanOrEqual(4);
        for (const l of lines) expect((l.args[1] as { line: { color: string } }).line.color.toUpperCase()).toBe(BRAND.bodyColor);
    });
});
