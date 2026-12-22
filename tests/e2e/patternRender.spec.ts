/**
 * Real-Chromium proof that the pattern renderers' layout survives the presentation sanitizer.
 *
 * happy-dom/jsdom enumerate CSSOM longhands differently from Chromium (and have no layout), so a
 * property that is missing from `ALLOWED_CSS_PROPERTIES` as a LONGHAND passes the unit tests and is
 * stripped in the real browser (this is how `gap` once vanished). Here the REAL sanitizer is bundled
 * with esbuild, run inside the page, and the result is checked with `getComputedStyle`.
 *
 * Also saves one screenshot per pattern (typical case) to `.audit/pattern-review/<pattern>.png`
 * and the computed-style evidence to `.audit/pattern-review/computed-style.json`.
 *
 * Run: npx playwright test tests/e2e/patternRender.spec.ts
 */
import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderDeckToHtml } from '../../src/services/presentationIr/irToHtml';
import { ALL_PATTERNS, type PatternId } from '../../src/services/presentationIr/patternBlocks';
import { resolveTheme } from '../../src/services/export/exportTheme';
import { fixture, deckOf } from '../helpers/patternFixtures';

const ROOT = resolve(__dirname, '..', '..');
const OUT = resolve(ROOT, '.audit', 'pattern-review');
const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);

let sanitizerBundle = '';
test.beforeAll(async () => {
    const r = await build({
        stdin: { contents: "export { sanitizePresentation } from './src/services/chat/presentationSanitizer';", resolveDir: ROOT, loader: 'ts' },
        bundle: true, write: false, format: 'iife', globalName: 'PS', platform: 'browser', logLevel: 'silent',
    });
    sanitizerBundle = r.outputFiles[0].text;
    mkdirSync(OUT, { recursive: true });
});

test.describe.configure({ mode: 'serial' });   // one worker, so the evidence file collects every pattern
const evidence: Record<string, unknown> = {};
test.afterAll(() => { writeFileSync(resolve(OUT, 'computed-style.json'), JSON.stringify(evidence, null, 2)); });

function rawHtml(p: PatternId): string {
    const r = renderDeckToHtml(deckOf(fixture(p, 'typical')), theme);
    if (!r.ok) throw new Error(r.error);
    return r.value.html;
}

/** Sanitize inside the page with the real engine and mount the result; report CSS properties the
 *  sanitizer dropped (raw CSSOM declarations vs what survived) so a missing longhand is visible. */
async function mount(page: Page, html: string): Promise<{ status: string; dropped: string[] }> {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.setContent('<!doctype html><html><body style="margin:0"><div id="host"></div></body></html>');
    await page.addScriptTag({ content: sanitizerBundle });
    return page.evaluate((raw) => {
        const PS = (window as unknown as { PS: { sanitizePresentation(h: string): { html: string; status: string } } }).PS;
        const res = PS.sanitizePresentation(raw);
        const props = (root: Element): Set<string> => {
            const s = new Set<string>();
            root.querySelectorAll('[style]').forEach((el) => {
                const st = (el as HTMLElement).style;
                for (let i = 0; i < st.length; i++) s.add(st.item(i));
            });
            return s;
        };
        const before = document.createElement('div'); before.innerHTML = raw;
        (document.getElementById('host') as HTMLElement).innerHTML = res.html;
        const after = props(document.getElementById('host') as HTMLElement);
        const dropped = [...props(before)].filter((p) => !after.has(p)).sort();
        return { status: res.status, dropped };
    }, html);
}

/** Properties the sanitizer drops from EVERY deck today (not introduced by the pattern renderers). */
const PRE_EXISTING_DROPS = new Set([
    'border-collapse', 'border-image-source', 'border-image-slice', 'border-image-width', 'border-image-outset', 'border-image-repeat',
    // Expansion residue of the slide root's `background:` shorthand (all initial values).
    'background-attachment', 'background-clip', 'background-origin', 'background-position-x', 'background-position-y',
]);

const cs = (page: Page, selector: string, props: string[], nth = 0) => page.evaluate(({ selector, props, nth }) => {
    const el = document.querySelectorAll(selector)[nth];
    if (!el) return null;
    const c = getComputedStyle(el);
    return Object.fromEntries(props.map((p) => [p, c.getPropertyValue(p)]));
}, { selector, props, nth });

for (const p of ALL_PATTERNS) {
    test(`${p}: layout longhands survive the sanitizer in Chromium`, async ({ page }) => {
        const { status, dropped } = await mount(page, rawHtml(p));
        const box = `[data-type="pattern-${p}"]`;
        await expect(page.locator(box)).toHaveCount(1);
        // Nothing the pattern renderer relies on is stripped (only today's known, deck-wide drops).
        const unexpected = dropped.filter((d) => !PRE_EXISTING_DROPS.has(d));
        expect(unexpected, `status=${status}`).toEqual([]);

        const boxStyle = await cs(page, box, ['position', 'flex-shrink', 'width', 'height']);
        expect(boxStyle?.position).toBe('relative');
        expect(Number.parseFloat(boxStyle?.height ?? '0')).toBeGreaterThan(50);

        // Every absolutely positioned child kept its position, size and coordinates.
        const geometry = await page.evaluate((sel) => {
            const kids = Array.from(document.querySelectorAll(`${sel} > *`)) as HTMLElement[];
            return kids.map((k) => { const c = getComputedStyle(k); return { tag: k.tagName, position: c.position, w: c.width, h: c.height }; });
        }, box);
        expect(geometry.length).toBeGreaterThan(0);
        for (const g of geometry) {
            expect(g.position, g.tag).toBe('absolute');
            expect(Number.parseFloat(g.w), g.tag).toBeGreaterThan(0);
        }
        evidence[p] = { sanitizerStatus: status, droppedPropertiesDeckWide: dropped, boxStyle, children: geometry.length };

        // Per-pattern properties that the design relies on.
        if (p === 'key-figure' || p === 'kpi-row') {
            const num = await cs(page, `${box} [style*="font-variant-numeric"]`, ['font-variant-numeric', 'display', 'align-items', 'justify-content', 'font-weight']);
            expect(num?.['font-variant-numeric']).toContain('tabular-nums');
            expect(num?.display).toBe('flex');
            expect(num?.['align-items']).toBe('center');
            (evidence[p] as Record<string, unknown>).value = num;
        }
        if (p === 'kpi-row' || p === 'from-to' || p === 'status-cards') {
            const card = await cs(page, `${box} > div[style*="radius"]`, ['border-top-left-radius', 'border-bottom-right-radius', 'border-top-width', 'border-top-style', 'background-color', 'box-sizing']);
            expect(Number.parseFloat(card?.['border-top-left-radius'] ?? '0')).toBeGreaterThan(5);
            expect(Number.parseFloat(card?.['border-bottom-right-radius'] ?? '0')).toBeGreaterThan(5);
            if (p !== 'from-to') { expect(card?.['border-top-style']).toBe('solid'); expect(Number.parseFloat(card?.['border-top-width'] ?? '0')).toBeGreaterThan(0); }
            (evidence[p] as Record<string, unknown>).card = card;
        }
        if (p === 'chevron-process') {
            const n = await page.locator(`${box} svg polygon`).count();
            expect(n).toBe(4);
            const svg = await cs(page, `${box} svg`, ['position', 'width', 'height']);
            expect(svg?.position).toBe('absolute');
            const pts = await page.locator(`${box} svg polygon`).first().getAttribute('points');
            expect(pts?.split(' ').length).toBe(6);
            (evidence[p] as Record<string, unknown>).svg = { svg, points: pts };
        }
        if (p === 'from-to') {
            expect(await page.locator(`${box} svg polygon`).count()).toBeGreaterThanOrEqual(3);   // one arrow per row
        }
        if (p === 'status-cards') {
            expect(await page.locator(`${box} svg`).count()).toBeGreaterThanOrEqual(3);            // a mark shape per status
        }
        if (p === 'options-recommendation') {
            const widths = await page.evaluate((sel) => Array.from(document.querySelectorAll(`${sel} > div[style*="border"]`))
                .map((e) => getComputedStyle(e).borderTopWidth).filter((w) => w !== '0px'), box);
            expect(widths).toContain('6px');       // the recommended card's accent border
            expect(widths).toContain('2px');       // the others
            (evidence[p] as Record<string, unknown>).borderWidths = widths;
        }
        if (p === 'comparison-columns' || p === 'next-steps') {
            const th = await cs(page, `${box} th`, ['display', 'background-color', 'color', 'font-weight', 'padding-top', 'padding-left']);
            expect(th?.display).toBe('table-cell');
            expect(th?.['font-weight']).toBe('700');
            expect(th?.['background-color']).not.toBe('rgba(0, 0, 0, 0)');
            expect(th?.['padding-left']).not.toBe('1px');
            if (p === 'comparison-columns') {
                const first = await cs(page, `${box} tbody td`, ['font-weight', 'vertical-align']);
                expect(first?.['font-weight']).toBe('700');
                expect(first?.['vertical-align']).toBe('middle');
            }
            (evidence[p] as Record<string, unknown>).th = th;
        }
        if (p === 'before-after') {
            expect(await page.locator(`${box} svg polygon`).count()).toBe(1);                    // the arrow between the panels
            expect(await page.locator(`${box} > div[style*="radius"]`).count()).toBeGreaterThanOrEqual(2);   // the two panels
        }
        if (p === 'agenda') {
            expect(await page.locator(`${box} svg`).count()).toBe(5);                            // one numbered mark per section
            const widths = await page.evaluate((sel) => Array.from(document.querySelectorAll(`${sel} > div`))
                .filter((e) => getComputedStyle(e).borderTopStyle === 'solid').map((e) => Number.parseFloat(getComputedStyle(e).borderTopWidth)), box);
            expect(widths).toHaveLength(1);                                                      // only the current row is outlined
            expect(widths[0]).toBeGreaterThan(2);
        }
        if (p === 'quote') {
            const sizes = await page.evaluate((sel) => Array.from(document.querySelectorAll(`${sel} > div`)).map((e) => Number.parseFloat(getComputedStyle(e).fontSize)), box);
            expect(Math.max(...sizes)).toBeGreaterThanOrEqual(36);                               // the quote mark and words are display size
        }
        if (p === 'risk-matrix') {
            expect(await page.locator(`${box} svg`).count()).toBeGreaterThanOrEqual(10);         // a chip per risk in the grid and in the legend
            const tint = await page.evaluate((sel) => Array.from(document.querySelectorAll(`${sel} > div`)).filter((e) => getComputedStyle(e).borderTopWidth === '6px').length, box);
            expect(tint).toBeGreaterThanOrEqual(1);                                              // the high-high cell's heavier border
        }
        if (p === 'pros-cons') {
            const glyph = await cs(page, `${box} div[style*="font-weight"]`, ['font-weight', 'color', 'display']);
            expect(glyph?.display).toBe('flex');
        }

        // Screenshot of the slide for review (typical case).
        await page.locator('[data-slide]').first().screenshot({ path: resolve(OUT, `${p}.png`) });
    });
}
