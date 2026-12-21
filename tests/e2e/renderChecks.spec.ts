/**
 * Real-Chromium proof of the code-measured render checks (slide designer plan, section 5).
 *
 * jsdom/happy-dom have no layout, so every rule is proven here: the marked HTML from
 * `renderDeckToHtml(..., { markers: true })` goes through the REAL sanitizer, is mounted at a
 * preview scale, and `runRenderChecks` reads the real geometry. Each rule has a defective fixture
 * and a clean twin: the check fires on the defect and stays quiet on the twin.
 *
 * Run: npx playwright test tests/e2e/renderChecks.spec.ts
 */
import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { renderDeckToHtml } from '../../src/services/presentationIr/irToHtml';
import { IR_SCHEMA_VERSION, type SlideDeckIr } from '../../src/services/presentationIr/slideIr';
import { resolveTheme } from '../../src/services/export/exportTheme';
import type { RenderCheckResult } from '../../src/services/presentationIr/renderChecks';

const ROOT = resolve(__dirname, '..', '..');
const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);

let bundle = '';
test.beforeAll(async () => {
    const r = await build({
        stdin: {
            contents: "export { sanitizePresentation } from './src/services/chat/presentationSanitizer';\nexport { runRenderChecks } from './src/services/presentationIr/renderChecks';",
            resolveDir: ROOT, loader: 'ts',
        },
        bundle: true, write: false, format: 'iife', globalName: 'RC', platform: 'browser', logLevel: 'silent',
    });
    bundle = r.outputFiles[0].text;
});

interface SlideSpec { title?: string; blocks?: unknown[]; sources?: string[]; footnotes?: string[] }

function deck(spec: SlideSpec = {}): SlideDeckIr {
    return {
        schemaVersion: IR_SCHEMA_VERSION,
        title: 'Harbour review',
        slides: [{
            id: 'slide-harbour',
            type: 'content',
            title: spec.title ?? 'Harbour freight rose in the second quarter',
            blocks: spec.blocks ?? [
                { kind: 'paragraph', text: 'Containers handled at Brightwater Quay grew steadily through the period.' },
                { kind: 'bullets', items: ['Northern berth reopened in April', 'Crane downtime fell by a third', 'Two new rail slots added'] },
            ],
            sources: spec.sources ?? ['Brightwater Port Authority annual summary'],
            ...(spec.footnotes ? { footnotes: spec.footnotes } : {}),
        }],
    } as unknown as SlideDeckIr;
}

function markedHtml(d: SlideDeckIr): string {
    const r = renderDeckToHtml(d, theme, { markers: true });
    if (!r.ok) throw new Error(r.error);
    return r.value.html;
}

/** Sanitize with the real engine, mount at `scale` and leave the page ready for checks. */
async function mount(page: Page, html: string, scale = 1): Promise<void> {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.setContent('<!doctype html><html><body style="margin:0"><div id="host"></div></body></html>');
    await page.addScriptTag({ content: bundle });
    await page.evaluate(({ raw, scale }) => {
        const RC = (window as unknown as { RC: { sanitizePresentation(h: string): { html: string } } }).RC;
        const host = document.getElementById('host') as HTMLElement;
        host.style.cssText = `width:${1920 * scale}px;height:${1080 * scale}px;overflow:visible;`;
        const inner = document.createElement('div');
        inner.id = 'inner';
        inner.style.cssText = `width:1920px;transform:scale(${scale});transform-origin:0 0;`;
        inner.innerHTML = RC.sanitizePresentation(raw).html;
        host.appendChild(inner);
    }, { raw: html, scale });
}

/** Mutate the mounted DOM (a defect that only exists in layout), then run the checks. */
async function check(page: Page, mutate?: string, minFontPx?: { title?: number; body?: number; footnote?: number }): Promise<RenderCheckResult> {
    return page.evaluate(({ mutate, minFontPx }) => {
        if (mutate) new Function(mutate)();
        const RC = (window as unknown as { RC: { runRenderChecks(c: unknown): unknown } }).RC;
        return RC.runRenderChecks({ doc: document, minFontPx });
    }, { mutate, minFontPx }) as Promise<RenderCheckResult>;
}

const rules = (r: RenderCheckResult): string[] => r.findings.map((f) => f.rule).sort();

test.describe('markers survive the sanitizer in Chromium', () => {
    test('slide id and every role are present after sanitising', async ({ page }) => {
        await mount(page, markedHtml(deck({ footnotes: ['Figures are provisional'] })));
        const roles = await page.evaluate(() => Array.from(document.querySelectorAll('[data-aio-role]')).map((e) => e.getAttribute('data-aio-role')));
        expect(await page.locator('[data-aio-slide="slide-harbour"]').count()).toBe(1);
        for (const r of ['title', 'block', 'source', 'footnote']) expect(roles).toContain(r);
    });
});

test.describe('clean twin is quiet', () => {
    for (const scale of [0.4, 0.75, 1]) {
        test(`no findings at scale ${scale}`, async ({ page }) => {
            await mount(page, markedHtml(deck({ footnotes: ['Figures are provisional'] })), scale);
            const r = await check(page, undefined, { title: 30, body: 14, footnote: 10 });
            expect(r.findings).toEqual([]);
            expect(r.outcome).toBe('complete');
        });
    }
});

const manyBullets = Array.from({ length: 24 }, (_, i) => `Berth utilisation item ${i + 1} describes a long chain of handling steps at the quay`);

test.describe('render-overflow', () => {
    for (const scale of [0.4, 0.75, 1]) {
        test(`fires on an overflowing block at scale ${scale}`, async ({ page }) => {
            await mount(page, markedHtml(deck({ blocks: [{ kind: 'bullets', items: manyBullets }] })), scale);
            const r = await check(page);
            const f = r.findings.filter((x) => x.rule === 'render-overflow');
            expect(f.length).toBeGreaterThan(0);
            expect(f[0].slideId).toBe('slide-harbour');
            expect(f[0].severity).toBe('HIGH');
        });
    }
});

test('P0: an overflowing block and a covered source line give two code findings naming the slide (no model call)', async ({ page }) => {
    await mount(page, markedHtml(deck({ blocks: [{ kind: 'bullets', items: manyBullets.slice(0, 16) }] })));
    // Cover the source line with an unrelated painted element.
    const r = await check(page, `
        const src = document.querySelector('[data-aio-role="source"]');
        const b = src.getBoundingClientRect();
        const c = document.createElement('div');
        c.style.cssText = 'position:fixed;background:#fff;left:' + (b.left - 5) + 'px;top:' + (b.top - 5) + 'px;width:' + (b.width + 10) + 'px;height:' + (b.height + 10) + 'px;';
        document.body.appendChild(c);`);
    expect(r.findings.map((f) => f.rule).sort()).toEqual(['render-overflow', 'source-hidden']);
    for (const f of r.findings) expect(f.slideId).toBe('slide-harbour');
});

test.describe('source-hidden', () => {
    /** Cover `part` of the source TEXT (measured from its Range rect, not the full-width box). */
    const cover = (part: 'end' | 'all'): string => `
        const src = document.querySelector('[data-aio-role="source"]');
        const rg = document.createRange(); rg.selectNodeContents(src);
        const t = rg.getBoundingClientRect();
        const c = document.createElement('div');
        const w = ${part === 'end' ? '30' : 't.width + 8'};
        const left = ${part === 'end' ? 't.right - 30' : 't.left - 4'};
        c.style.cssText = 'position:fixed;background:#fff;top:' + t.top + 'px;height:' + t.height + 'px;left:' + left + 'px;width:' + w + 'px;';
        document.body.appendChild(c);`;

    test('fires when only the END of the line is covered (hit test at both ends)', async ({ page }) => {
        await mount(page, markedHtml(deck()));
        const r = await check(page, cover('end'));
        expect(rules(r)).toEqual(['source-hidden']);
    });

    test('fires when the whole line is covered', async ({ page }) => {
        await mount(page, markedHtml(deck()));
        const r = await check(page, cover('all'));
        expect(rules(r)).toEqual(['source-hidden']);
    });

    test('fires when the source or an ancestor is transparent, or it is invisible (audit C r2 H4)', async ({ page }) => {
        for (const css of [
            `document.querySelector('[data-aio-role="source"]').style.opacity = '0';`,
            `document.querySelector('[data-aio-role="source"]').parentElement.style.opacity = '0';`,
            `document.querySelector('[data-aio-role="source"]').style.visibility = 'hidden';`,
            `document.querySelector('[data-aio-role="source"]').style.color = 'transparent';`,
        ]) {
            await mount(page, markedHtml(deck()));
            expect(rules(await check(page, css))).toEqual(['source-hidden']);
        }
    });

    test('fires when the source is outside the slide', async ({ page }) => {
        await mount(page, markedHtml(deck()));
        const r = await check(page, `const s = document.querySelector('[data-aio-role="source"]'); s.style.position='relative'; s.style.top='900px';`);
        expect(rules(r)).toContain('source-hidden');
    });

    test('a source line scrolled out of the viewport is brought in and the scroll restored', async ({ page }) => {
        await page.setViewportSize({ width: 1920, height: 400 });
        await mount(page, markedHtml(deck()));
        await page.setViewportSize({ width: 1920, height: 400 });
        const before = await page.evaluate(() => window.scrollY);
        const r = await check(page);
        expect(rules(r)).toEqual([]);
        expect(r.outcome).toBe('complete');
        expect(await page.evaluate(() => window.scrollY)).toBe(before);
    });
});

test.describe('render-clipped', () => {
    test('fires on text cut by an overflow:hidden container; twin is quiet', async ({ page }) => {
        const html = markedHtml(deck({ blocks: [{ kind: 'paragraph', text: 'Containers handled at Brightwater Quay grew steadily.' }] }));
        await mount(page, html);
        expect(rules(await check(page))).toEqual([]);
        await mount(page, html);
        const r = await check(page, `
            const blk = document.querySelector('[data-aio-role="block"]');
            const wrap = document.createElement('div');
            wrap.style.cssText = 'overflow:hidden;height:12px;';
            wrap.textContent = 'A line of text that is much taller than the box that holds it, and wraps onto several lines of the narrow container so that it is cut.';
            wrap.style.width = '120px';
            blk.appendChild(wrap);`);
        expect(rules(r)).toContain('render-clipped');
    });
});

test.describe('title-too-long', () => {
    const long = 'Harbour freight volumes rose strongly through the second quarter as the northern berth reopened, crane downtime fell and two new rail slots lifted throughput well beyond every forecast made last year';
    test('fires on a title over two lines', async ({ page }) => {
        await mount(page, markedHtml(deck({ title: long })));
        expect(rules(await check(page))).toContain('title-too-long');
    });
    test('quiet on a short title', async ({ page }) => {
        await mount(page, markedHtml(deck()));
        expect(rules(await check(page))).not.toContain('title-too-long');
    });
});

test.describe('font-below-minimum', () => {
    test('fires when the footer font is below the footnote minimum; quiet when the minimum is met', async ({ page }) => {
        await mount(page, markedHtml(deck()));
        const px = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector('[data-aio-role="source"]') as Element).fontSize));
        expect(px).toBeGreaterThan(0);
        expect(rules(await check(page, undefined, { footnote: px - 1 }))).toEqual([]);
        expect(rules(await check(page, undefined, { footnote: px + 4 }))).toContain('font-below-minimum');
    });

    test('a nested marked label is measured under its own role, not its block (audit C r3 M1)', async ({ page }) => {
        await mount(page, markedHtml(deck()));
        const setup = `const b = document.querySelector('[data-aio-role="block"]'); b.style.fontSize = '30px';
            const l = document.createElement('span'); l.setAttribute('data-aio-role', 'chart-label'); l.textContent = 'Axis label'; l.style.fontSize = '12px'; b.appendChild(l);`;
        expect(rules(await check(page, setup, { body: 20, footnote: 10 }))).toEqual([]);
        await mount(page, markedHtml(deck()));
        expect(rules(await check(page, setup, { body: 20, footnote: 14 }))).toContain('font-below-minimum');
    });
});

test.describe('block-collision', () => {
    test('fires when sibling blocks overlap by more than 2 px; quiet on the twin', async ({ page }) => {
        const html = markedHtml(deck());
        await mount(page, html);
        expect(rules(await check(page))).toEqual([]);
        await mount(page, html);
        const r = await check(page, `
            const bs = document.querySelectorAll('[data-aio-role="block"]');
            bs[1].style.position = 'relative'; bs[1].style.top = '-40px';`);
        expect(rules(r)).toContain('block-collision');
    });
});

test.describe('reading-order', () => {
    test('fires when the visual order differs from the DOM order; quiet on the twin', async ({ page }) => {
        const html = markedHtml(deck());
        await mount(page, html);
        expect(rules(await check(page))).toEqual([]);
        await mount(page, html);
        const r = await check(page, `document.querySelectorAll('[data-aio-role="block"]')[1].style.order = '-1';`);
        expect(rules(r)).toContain('reading-order');
    });
});

test.describe('measurement is never a silent pass', () => {
    test('a slide with no layout (display:none) is partial/unavailable, not clean', async ({ page }) => {
        await mount(page, markedHtml(deck()));
        const r = await check(page, `document.querySelector('[data-aio-slide]').style.display = 'none';`);
        expect(r.outcome).toBe('unavailable');
        expect(r.unmeasured).toEqual(['slide-harbour']);
    });
});
