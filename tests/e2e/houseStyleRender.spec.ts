/**
 * Real-Chromium proof of the house-style render (slide designer plan §7.2): the section tracker strip
 * and the brand's status colours, through the REAL sanitizer (its CSSOM longhand allowlist).
 *
 * Run: npx playwright test tests/e2e/houseStyleRender.spec.ts
 */
import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { renderDeckToHtml } from '../../src/services/presentationIr/irToHtml';
import { IR_SCHEMA_VERSION, type SlideDeckIr } from '../../src/services/presentationIr/slideIr';
import { resolveTheme } from '../../src/services/export/exportTheme';

const ROOT = resolve(__dirname, '..', '..');
const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);
const STATUS = { green: '11AA11', amber: 'DD8800', red: 'CC1111', grey: '555566' };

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

const sl = (id: string, type: string, title: string, blocks: unknown[] = []) => ({ id, type, title, blocks });
const status = {
    kind: 'pattern', pattern: 'status-cards',
    cards: [
        { title: { text: 'Quay crane overhaul' }, status: 'on-track' },
        { title: { text: 'Rail slot expansion' }, status: 'at-risk' },
        { title: { text: 'Berth dredging' }, status: 'off-track' },
        { title: { text: 'Gate system' }, status: 'not-started' },
    ],
};
const deck = {
    schemaVersion: IR_SCHEMA_VERSION, title: 'Harbour review',
    slides: [
        sl('t', 'title', 'Harbour review'), sl('a', 'section', 'Capacity'),
        sl('c1', 'content', 'Cranes at Brightwater Quay ran at full load', [{ kind: 'paragraph', text: 'Containers handled grew steadily through the period.' }, status]),
        sl('c2', 'content', 'Rail', [{ kind: 'bullets', items: ['Two new slots', 'Night shift added'] }]),
        sl('b', 'section', 'Outlook'), sl('c3', 'content', 'Berths', [{ kind: 'paragraph', text: 'Dredging resumes.' }]),
        sl('c4', 'content', 'Gates', [{ kind: 'paragraph', text: 'New gate system.' }]), sl('z', 'closing', 'Thanks'),
    ],
} as unknown as SlideDeckIr;

async function mount(page: Page, html: string): Promise<void> {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.setContent('<!doctype html><html><body style="margin:0"><div id="host"></div></body></html>');
    await page.addScriptTag({ content: bundle });
    await page.evaluate((raw) => {
        const RC = (window as unknown as { RC: { sanitizePresentation(h: string): { html: string } } }).RC;
        (document.getElementById('host') as HTMLElement).innerHTML = RC.sanitizePresentation(raw).html;
    }, html);
}

function render(opts: Parameters<typeof renderDeckToHtml>[2]): string {
    const r = renderDeckToHtml(deck, theme, opts);
    if (!r.ok) throw new Error(r.error);
    return r.value.html;
}

test('the tracker strip survives the sanitizer and sits above the title and the first block, inside the slide', async ({ page }) => {
    await mount(page, render({ tracker: 'on', markers: true }));
    const g = await page.evaluate(() => {
        const slide = document.querySelector('[data-aio-slide="c1"]') as HTMLElement;
        const strip = slide.querySelector('[data-aio-role="tracker"]') as HTMLElement;
        const title = slide.querySelector('[data-aio-role="title"]') as HTMLElement;
        const block = slide.querySelector('[data-aio-role="block"]') as HTMLElement;
        const r = (e: Element) => { const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
        const cells = Array.from(strip.children) as HTMLElement[];
        const cs = (e: HTMLElement) => getComputedStyle(e);
        return {
            slide: r(slide), strip: r(strip), title: r(title), block: r(block),
            pos: cs(strip).position, display: cs(strip).display,
            cells: cells.map((c) => ({ text: c.textContent, rect: r(c), weight: cs(c).fontWeight, under: cs(c).borderBottomColor, w: cs(c).borderBottomWidth })),
            count: document.querySelectorAll('[data-aio-role="tracker"]').length,
            onSection: !!document.querySelector('[data-aio-slide="a"] [data-aio-role="tracker"]'),
        };
    });
    expect(g.pos).toBe('absolute');
    expect(g.display).toBe('flex');
    expect(g.count).toBe(4);                 // four content slides, never the title / section / closing slides
    expect(g.onSection).toBe(false);
    // Inside the slide, above the title and so above the first block.
    expect(g.strip.t).toBeGreaterThanOrEqual(g.slide.t);
    expect(g.strip.l).toBeGreaterThanOrEqual(g.slide.l);
    expect(g.strip.r).toBeLessThanOrEqual(g.slide.r);
    expect(g.strip.b).toBeLessThanOrEqual(g.title.t);
    expect(g.strip.b).toBeLessThanOrEqual(g.block.t);
    // One cell per section, side by side without overlap, the slide's own section bold with the accent underline.
    expect(g.cells.map((c) => c.text)).toEqual(['Capacity', 'Outlook']);
    expect(g.cells[0].rect.r).toBeLessThanOrEqual(g.cells[1].rect.l);
    expect(Number(g.cells[0].weight)).toBeGreaterThanOrEqual(700);
    expect(Number(g.cells[1].weight)).toBeLessThan(700);
    expect(g.cells[0].under).toBe('rgb(245, 200, 66)');
    expect(g.cells[0].w).toBe('3px');
});

test('no tracker option draws no strip, and the markers-only render stays free of render-check findings with it on', async ({ page }) => {
    await mount(page, render({ markers: true }));
    expect(await page.locator('[data-aio-role="tracker"]').count()).toBe(0);
    await mount(page, render({ tracker: 'on', markers: true }));
    const r = await page.evaluate(() => (window as unknown as { RC: { runRenderChecks(c: unknown): { findings: unknown[] } } }).RC.runRenderChecks({ doc: document }));
    expect(r.findings).toEqual([]);
});

test('status colours recolour the status marks only', async ({ page }) => {
    await mount(page, render({ statusColors: STATUS }));
    const fills = await page.evaluate(() => Array.from(document.querySelectorAll('[data-slide-index="2"] svg [fill]')).map((e) => (e.getAttribute('fill') ?? '').toLowerCase()));
    for (const c of ['#11aa11', '#dd8800', '#cc1111']) expect(fills).toContain(c);
    // The not-started mark is a ring: stroked, not filled.
    const strokes = await page.evaluate(() => Array.from(document.querySelectorAll('[data-slide-index="2"] svg circle')).map((e) => (e.getAttribute('stroke') ?? '').toLowerCase()));
    expect(strokes).toContain('#555566');
    await mount(page, render({}));
    const plain = await page.evaluate(() => document.body.innerHTML.toLowerCase());
    expect(plain).not.toMatch(/11aa11|dd8800|cc1111|555566/);
});
