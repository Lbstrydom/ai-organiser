// @vitest-environment jsdom
// jsdom (not happy-dom): exercises sanitizePresentation()/DOMPurify — see
// https://github.com/capricorn86/happy-dom/issues/1810.
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { renderDeckToHtml } from '../src/services/presentationIr/irToHtml';
import { renderDeckToPptx } from '../src/services/presentationIr/irToPptx';
import { sanitizePresentation } from '../src/services/chat/presentationSanitizer';
import { resolveTheme, type ExportTheme } from '../src/services/export/exportTheme';
import { validateDeckIr, type SlideDeckIr } from '../src/services/presentationIr/slideIr';
import {
    ALL_PATTERNS, parsePatternBlock, patternTexts, type PatternBlock, type PatternId,
} from '../src/services/presentationIr/patternBlocks';
import { layoutPattern, patternFonts, PATTERN_MAX_H } from '../src/services/presentationIr/patternLayout';
import { ptToPx } from '../src/services/presentationIr/irRenderSpec';
import { coffeeDeckIr } from './fixtures/coffeeDeckIr';
import { fixture, deckOf, VARIANTS, T, type Raw } from './helpers/patternFixtures';

const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);
function strict(block: Raw): PatternBlock {
    const b = parsePatternBlock(block);
    if (!b) throw new Error(`fixture does not fit its pattern: ${JSON.stringify(block).slice(0, 200)}`);
    return b;
}

function htmlOf(deck: SlideDeckIr, th: ExportTheme = theme): string {
    const r = renderDeckToHtml(deck, th);
    if (!r.ok) throw new Error(r.error);
    return r.value.html;
}

const esc = (x: string): string => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const fontPx = (html: string): number[] => [...html.matchAll(/font-size:(\d+)px/g)].map((m) => Number(m[1]));
const isNative = (html: string, p: PatternId): boolean => html.includes(`data-type="pattern-${p}"`);
/** A quote's schema caps it (240 characters) below what its slot holds, so its "overfull" case still fits natively. */
const fitsNatively = (p: PatternId, v: string): boolean => (v !== 'overfull' || p === 'quote') && !(p === 'chevron-process' && v === 'long');

// ── PPTX capture stub ────────────────────────────────────────────────────────

interface Call { method: string; args: unknown[] }
async function pptxCalls(deck: SlideDeckIr, th: ExportTheme = theme): Promise<Call[]> {
    const calls: Call[] = [];
    class Slide {
        background: unknown;
        addText(...a: unknown[]) { calls.push({ method: 'addText', args: a }); }
        addShape(...a: unknown[]) { calls.push({ method: 'addShape', args: a }); }
        addTable(...a: unknown[]) { calls.push({ method: 'addTable', args: a }); }
        addChart() { /* unused */ }
        addImage(...a: unknown[]) { calls.push({ method: 'addImage', args: a }); }
        addNotes() { /* unused */ }
    }
    class Pptx { layout = ''; addSlide() { return new Slide(); } async write() { return new ArrayBuffer(8); } }
    const r = await renderDeckToPptx(deck, th, { pptxModule: Pptx as unknown as never });
    if (!r.ok) throw new Error(r.error);
    return calls;
}
type Cell = { text?: string };
function placedStrings(calls: Call[]): string[] {
    const out: string[] = [];
    for (const c of calls) {
        if (c.method === 'addText') {
            const t = c.args[0];
            if (typeof t === 'string') out.push(t); else if (Array.isArray(t)) out.push(...(t as Cell[]).map((x) => x.text ?? ''));
        }
        if (c.method === 'addTable') for (const row of c.args[0] as Cell[][]) for (const cell of row) out.push(cell.text ?? '');
    }
    return out;
}
const shapes = (calls: Call[]): string[] => calls.filter((c) => c.method === 'addShape').map((c) => String(c.args[0]));

// ── Tests ────────────────────────────────────────────────────────────────────

describe('pattern blocks render natively (HTML)', () => {
    for (const p of ALL_PATTERNS) {
        for (const v of VARIANTS) {
            it(`${p} / ${v}: every text present and escaped; never below the type floor`, () => {
                const block = fixture(p, v);
                const b = strict(block);
                const html = htmlOf(deckOf(block));
                for (const t of patternTexts(b)) expect(html, t.text).toContain(esc(t.text));
                expect(html).not.toContain('<x>');
                // Never smaller than the smallest role floor the pattern or its fallback uses.
                const f = patternFonts(theme);
                const floor = ptToPx(Math.min(f.small, f.table, f.body));
                const patternBits = html.slice(html.indexOf('<section data-slide-index="0"'));
                const sizes = fontPx(patternBits.replace(/<h1[^>]*>.*?<\/h1>/, ''));
                expect(Math.min(...sizes)).toBeGreaterThanOrEqual(floor);
                // Overfull content falls back; so do chevron labels too long for two lines.
                const expectNative = fitsNatively(p, v);
                expect(isNative(html, p)).toBe(expectNative);
            });

            it(`${p} / ${v}: survives the presentation sanitizer with every text`, () => {
                const block = fixture(p, v);
                const b = strict(block);
                const san = sanitizePresentation(htmlOf(deckOf(block)));
                expect(san.hasSlides).toBe(true);
                const host = document.createElement('div');
                host.innerHTML = san.html;
                const textContent = host.textContent ?? '';
                for (const t of patternTexts(b)) expect(textContent, t.text).toContain(t.text);
                if (fitsNatively(p, v)) expect(host.querySelector(`[data-type="pattern-${p}"]`)).not.toBeNull();
            });
        }
    }

    it('chevron steps and status marks are drawn as inline SVG polygons / shapes, not clip-path', () => {
        const chev = htmlOf(deckOf(fixture('chevron-process', 'typical')));
        expect((chev.match(/<polygon /g) ?? []).length).toBe(4);
        expect(chev).not.toContain('clip-path');
        const cards = htmlOf(deckOf(fixture('status-cards', 'max')));
        // Five distinct statuses → five distinct mark shapes, each beside its word.
        for (const w of ['On track', 'At risk', 'Off track', 'Done', 'Not started']) expect(cards).toContain(w);
        expect(cards).toContain('<circle');
        expect(cards).toContain('<rect x="0"');
    });

    it('kpi direction is a glyph AND a word, never colour alone', () => {
        const html = htmlOf(deckOf(fixture('kpi-row', 'typical')));
        expect(html).toContain('▲ Up');
        expect(html).toContain('▼ Down');
        expect(html).toContain('▶ Flat');
    });

    it('options-recommendation labels the recommended option with an accent border', () => {
        const html = htmlOf(deckOf(fixture('options-recommendation', 'typical')));
        expect((html.match(/Recommended/g) ?? []).length).toBe(1);
        expect(html).toContain('border:6px solid');
    });

    it('a status-less card shows no mark and no status word', () => {
        const block = { kind: 'pattern', pattern: 'status-cards', cards: [{ title: T('A') }, { title: T('B') }] };
        const html = htmlOf(deckOf(block));
        expect(isNative(html, 'status-cards')).toBe(true);
        expect(html).not.toMatch(/On track|At risk|Off track|Not started|<polygon|<circle/);
    });

    it('a pattern inside a two-column block lays out to the column width', () => {
        const deck = deckOf({ kind: 'two-column', left: [fixture('key-figure', 'typical')], right: [{ kind: 'paragraph', text: 'Right side' }] });
        const html = htmlOf(deck);
        const w = Number(/data-type="pattern-key-figure" style="position:relative;width:(\d+)px/.exec(html)?.[1]);
        expect(w).toBeGreaterThan(0);
        expect(w).toBeLessThan(900);
    });

    it('a brand minimum font raises pattern type; nothing renders below it', () => {
        const brand = { ...theme, minFont: { body: 14, caption: 14, table: 14, footer: 14 } } as ExportTheme;
        for (const p of ALL_PATTERNS) {
            const html = htmlOf(deckOf(fixture(p, 'typical')), brand);
            const sizes = fontPx(html.slice(html.indexOf('data-type="pattern-')).split('</div></div>')[0] ?? '');
            expect(sizes.length).toBeGreaterThan(0);
            expect(Math.min(...sizes), p).toBeGreaterThanOrEqual(ptToPx(14));
        }
    });

    it('a pattern deck validates, and a deck with no pattern block renders byte-identical to before', () => {
        for (const p of ALL_PATTERNS) expect(validateDeckIr(deckOf(fixture(p, 'typical')), { policy: null }).ok, p).toBe(true);
        const html = htmlOf(coffeeDeckIr);
        expect(createHash('sha256').update(html).digest('hex')).toBe('252d6195773763bfd644b94527da5f02925109cfd0d625e23a3af1a00815ad7b');
        expect(html.length).toBe(15774);   // pinned under jsdom (node env renders icons differently); equal to HEAD before the pattern renderers
    });
});

describe('pattern layout contract', () => {
    for (const p of ALL_PATTERNS) {
        it(`${p}: typical fits the budget, overfull returns null (split, never shrink)`, () => {
            const env = { w: 11.8, maxH: PATTERN_MAX_H, fonts: patternFonts(theme) };
            const typical = layoutPattern(strict(fixture(p, 'typical')), env);
            expect(typical).not.toBeNull();
            expect(typical!.height).toBeLessThanOrEqual(PATTERN_MAX_H);
            // Overfull returns null (split, never shrink); a quote cannot overflow, its schema stops short of the slot.
            if (p === 'quote') expect(layoutPattern(strict(fixture(p, 'overfull')), env)).not.toBeNull();
            else expect(layoutPattern(strict(fixture(p, 'overfull')), env)).toBeNull();
            // Every drawn text item is at or above the smallest role floor.
            const floor = Math.min(env.fonts.small, env.fonts.table, env.fonts.body);
            for (const it of typical!.items) if (it.k === 'text' || it.k === 'table') expect(it.pt).toBeGreaterThanOrEqual(floor);
        });
    }
});

describe('pattern blocks render natively (PPTX)', () => {
    for (const p of ALL_PATTERNS) {
        for (const v of VARIANTS) {
            it(`${p} / ${v}: renders, places every text, editable native objects`, async () => {
                const block = fixture(p, v);
                const b = strict(block);
                const calls = await pptxCalls(deckOf(block));
                const placed = placedStrings(calls).join('\n');
                for (const t of patternTexts(b)) expect(placed, t.text).toContain(t.text);
                // Autofit stays off: nothing asks PowerPoint to shrink text.
                for (const c of calls) if (c.method === 'addText') {
                    const o = c.args[1] as Record<string, unknown>;
                    expect(o.fit).toBeUndefined();
                    expect(o.autoFit).toBeUndefined();
                }
                // Font floor: pattern text never below the smallest role floor.
                const f = patternFonts(theme);
                const floor = Math.min(f.small, f.table, f.body);
                for (const c of calls) if (c.method === 'addText') expect((c.args[1] as { fontSize: number }).fontSize).toBeGreaterThanOrEqual(floor);
                const kinds = shapes(calls);
                if (!fitsNatively(p, v)) return;
                if (p === 'chevron-process') expect(kinds.filter((k) => k === 'chevron').length).toBe((b as { steps: unknown[] }).steps.length);
                if (p === 'from-to' || p === 'before-after') expect(kinds).toContain('rightArrow');
                if (p === 'agenda' || p === 'risk-matrix') expect(kinds).toContain('ellipse');
                if (p === 'kpi-row' || p === 'status-cards' || p === 'options-recommendation') expect(kinds).toContain('roundRect');
                if (p === 'comparison-columns' || p === 'next-steps') expect(calls.some((c) => c.method === 'addTable')).toBe(true);
            });
        }
    }

    it('status cards use five distinct preset marks', async () => {
        const calls = await pptxCalls(deckOf(fixture('status-cards', 'max')));
        const k = shapes(calls);
        for (const m of ['ellipse', 'triangle', 'diamond']) expect(k).toContain(m);
        expect(k.filter((x) => x === 'ellipse').length).toBe(3);   // two on-track circles + the not-started ring
    });

    it('the recommended option has an accent border thicker than the others and a label', async () => {
        const calls = await pptxCalls(deckOf(fixture('options-recommendation', 'typical')));
        const widths = calls.filter((c) => c.method === 'addShape').map((c) => (c.args[1] as { line?: { width?: number } }).line?.width);
        expect(widths).toContain(3);
        expect(placedStrings(calls)).toContain('Recommended');
    });
});

describe('PPTX bullet runs (audit B-r1 H1)', () => {
    it('ends every bullet run but the last with a line break, so each is its own paragraph', async () => {
        const calls = await pptxCalls(deckOf(strict(fixture('options-recommendation', 'typical'))));
        const runs = calls.filter((c) => c.method === 'addText' && Array.isArray(c.args[0]))
            .map((c) => c.args[0] as { options?: { bullet?: unknown; breakLine?: boolean } }[])
            .filter((r) => r.length > 1 && r.every((x) => x.options?.bullet));
        expect(runs.length).toBeGreaterThan(0);
        for (const r of runs) {
            expect(r.slice(0, -1).every((x) => x.options?.breakLine === true)).toBe(true);
            expect(r[r.length - 1].options?.breakLine).toBeUndefined();
        }
    });
});
