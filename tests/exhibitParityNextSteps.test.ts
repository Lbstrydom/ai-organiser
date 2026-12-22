// @vitest-environment happy-dom
/**
 * Fit parity for a next-steps pattern (persona run, slide 6 of a Straight-to-slides deck; names
 * invented). The PowerPoint export showed "2 shapes + 1 table" and was read as a table substitute.
 * It is not: `patternLayout`'s next-steps drawing IS a native table (Action / Owner / Date columns),
 * and both renderers take that same pattern path. The two shapes are the slide title and its
 * accent underline. This test pins the parity: the preview draws the pattern (its table inside the
 * pattern box), PowerPoint draws the pattern's table with the same rows, and neither records the
 * pattern fallback.
 */
import { describe, it, expect } from 'vitest';
import { renderDeckToPptx } from '../src/services/presentationIr/irToPptx';
import { renderDeckToHtml } from '../src/services/presentationIr/irToHtml';
import { layoutPattern } from '../src/services/presentationIr/patternLayout';
import { normalisePatternBlock } from '../src/services/presentationIr/patternBlocks';
import { exhibitEnv } from '../src/services/presentationIr/exhibitEnv';
import { resolveTheme } from '../src/services/export/exportTheme';
import type { SlideDeckIr } from '../src/services/presentationIr/slideIr';
import { CapPptx } from './helpers/pptxCapture';

const STEPS = [
    'Approve the 70/30 split recommendation',
    'Secure a second carrier for the 30% share',
    'Negotiate a one-year Quayline renewal with delivery penalties',
];
const deck = {
    schemaVersion: 2, title: 'Quayline renewal', slides: [{
        id: 's6', type: 'content', title: 'Next steps: agree the approach ahead of the March renewal',
        blocks: [{ kind: 'pattern', pattern: 'next-steps', steps: STEPS.map((text) => ({ action: { text } })) }],
    }],
} as unknown as SlideDeckIr;

describe('next-steps pattern: the same drawing in the preview and in PowerPoint', () => {
    for (const fontFace of ['Calibri', 'Inter']) {
        it(`both renderers take the pattern path, never the fallback (${fontFace})`, async () => {
            const theme = resolveTheme('navy-gold', '', '', fontFace, 16);
            // The shared decision: the pattern lays out (a native table) at the full slot.
            const norm = normalisePatternBlock(deck.slides[0].blocks[0] as never);
            expect(norm.pattern).toBeTruthy();
            const lay = layoutPattern(norm.pattern!, exhibitEnv(theme, 'full'));
            expect(lay?.items.map((i) => i.k)).toEqual(['table']);

            const html = renderDeckToHtml(deck, theme);
            if (!html.ok) throw new Error(html.error);
            expect(html.value.html).toContain('data-type="pattern-next-steps"');
            expect(html.value.notices).toEqual([]);

            const inst: CapPptx[] = [];
            class P extends CapPptx { constructor() { super(); inst.push(this); } }
            const r = await renderDeckToPptx(deck, theme, { pptxModule: P as unknown as never });
            if (!r.ok) throw new Error(r.error);
            // A fallback would add a pattern note; the pattern path adds none.
            expect(r.value.notices).toEqual([]);
            const calls = inst[0].slides[0].calls;
            expect(calls.map((c) => c.method)).toEqual(['addText', 'addShape', 'addTable']);
            const rows = calls[2].args[0] as Array<Array<{ text: string }>>;
            expect(rows.map((row) => row.map((c) => c.text))).toEqual([['Action'], ...STEPS.map((s) => [s])]);
        });
    }
});
