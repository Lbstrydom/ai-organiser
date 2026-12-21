import { describe, expect, it } from 'vitest';
import { budgetFor, charsPerLine, linesIn, slideBodyBudget, slotCap, slotsOf } from '../src/services/presentationIr/slotBudgets';
import { VISUAL_CAPABILITIES } from '../src/services/presentationIr/visualCapabilities';
import { estimateTextHeight } from '../src/services/presentationIr/irLayout';

describe('formula is the inverse of estimateTextHeight', () => {
    it.each([[6, 14], [12.33, 16], [3.9, 14], [1.8, 11], [0.3, 12]])('width %d in at %d pt', (w, pt) => {
        const cpl = charsPerLine(w, pt);
        // One full line fits in one line's height; one more character wraps to two lines.
        const oneLine = estimateTextHeight('x'.repeat(cpl), w, pt);
        const twoLines = estimateTextHeight('x'.repeat(cpl + 1), w, pt);
        expect(twoLines).toBeGreaterThan(oneLine);
        const lineHeight = (pt * 1.35) / 72;
        expect(linesIn(oneLine, pt)).toBe(1);
        expect(linesIn(twoLines, pt)).toBe(2);
        expect(twoLines - oneLine).toBeCloseTo(lineHeight, 6);
    });
    it('a budget\'s worth of text never measures taller than the slot\'s lines', () => {
        const check = (w: number, pt: number, lines: number) => {
            const text = 'x'.repeat(charsPerLine(w, pt) * lines);
            expect(estimateTextHeight(text, w, pt)).toBeLessThanOrEqual(lines * ((pt * 1.35) / 72) + 0.05 + 1e-9);
        };
        check(6.0, 16, 2);
        check(2.2, 14, 3);
    });
});

describe('budgetFor', () => {
    it('gives a positive budget for every slot of every primitive that has slots', () => {
        let slots = 0;
        for (const c of VISUAL_CAPABILITIES) {
            for (const slot of slotsOf(c.id)) {
                const b = budgetFor(c.id, slot);
                expect(b, `${c.id}.${slot}`).toBeGreaterThan(0);
                const cap = slotCap(c.id, slot);
                if (cap !== undefined) expect(b, `${c.id}.${slot}`).toBeLessThanOrEqual(cap);
                slots++;
            }
        }
        expect(slots).toBeGreaterThan(30);
    });
    it('the title budget is two rows of the slide title font', () => {
        expect(budgetFor('slide-title')).toBe(charsPerLine(12.33, 24) * 2);
    });
    it('no slot name = the primary slot; unknown primitive or slot = undefined', () => {
        expect(budgetFor('stat-grid')).toBe(budgetFor('stat-grid', 'label'));
        expect(budgetFor('nope')).toBeUndefined();
        expect(budgetFor('stat-grid', 'nope')).toBeUndefined();
        expect(budgetFor('image')).toBeUndefined();
    });
    it('pattern caps are the plan\'s §6.1 limits and geometry only tightens them', () => {
        expect(slotCap('chevron-process', 'label')).toBe(24);
        expect(slotCap('from-to', 'side')).toBe(60);
        expect(budgetFor('next-steps', 'action')).toBe(80);
        expect(budgetFor('chevron-process', 'detail')).toBeLessThanOrEqual(80);
    });
    it('is deterministic', () => {
        expect(budgetFor('kpi-row', 'label')).toBe(budgetFor('kpi-row', 'label'));
    });
});

describe('slideBodyBudget', () => {
    it('text-heavy kinds hold more than graphic ones', () => {
        const para = slideBodyBudget('paragraph') as number;
        const bullets = slideBodyBudget('bullets') as number;
        expect(para).toBeGreaterThan(bullets);
        for (const graphic of ['bar-chart', 'line-chart', 'waterfall', 'stat-grid', 'pyramid', 'process-flow']) {
            expect(slideBodyBudget(graphic) as number, graphic).toBeLessThan(bullets);
        }
    });
    it('every registry IR kind has a body budget (so FILL checks are never silently skipped)', () => {
        for (const c of VISUAL_CAPABILITIES) {
            if (c.irKind === 'two-column') continue;
            expect(slideBodyBudget(c.irKind), c.irKind).toBeGreaterThan(0);
        }
        expect(slideBodyBudget('two-column')).toBeGreaterThan(0);
    });
    it('unknown kind: budget unknown', () => {
        expect(slideBodyBudget('nope')).toBeUndefined();
    });
    it('a slide body is bounded by the content zone (5.8 in × 12.33 in)', () => {
        expect(slideBodyBudget('paragraph') as number).toBeLessThan(charsPerLine(12.33, 16) * linesIn(5.8, 16));
    });
});
