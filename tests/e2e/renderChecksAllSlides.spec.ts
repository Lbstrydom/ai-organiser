/**
 * Real-Chromium proof that the render checks measure EVERY slide, not only the one on screen.
 *
 * The preview shows one slide and hides the others with `display:none` (`pres-nav-hidden`), so a
 * hidden slide has no layout. This spec builds the preview the same way (sandboxed srcdoc iframe,
 * real sanitizer, real CSP, the same hide class and rule) with slide 1 on screen, gives slide 3 a
 * title that wraps to many lines, and proves `checkDeckLayout` reports it, whichever slide is shown,
 * and leaves nothing behind.
 *
 * Run: npx playwright test tests/e2e/renderChecksAllSlides.spec.ts
 */
import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderDeckToHtml } from '../../src/services/presentationIr/irToHtml';
import { IR_SCHEMA_VERSION, type SlideDeckIr } from '../../src/services/presentationIr/slideIr';
import { resolveTheme } from '../../src/services/export/exportTheme';
import type { RenderCheckResult } from '../../src/services/presentationIr/renderChecks';
import type { Result } from '../../src/core/result';

const ROOT = resolve(__dirname, '..', '..');
const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);
const HIDE = 'pres-nav-hidden';   // SlideIframePreview's PREVIEW_HIDDEN_CLASS
/** The default theme's slide box (brandThemeService), so the preview document has the real 16:9 size. */
const BRAND_CSS = '.deck{width:100%}.slide{width:1920px;height:1080px;padding:80px 100px;display:flex;flex-direction:column;position:relative;font-size:28px;line-height:1.5;overflow:hidden}';

let bundle = '';
let hostCss = '';
test.beforeAll(async () => {
    const r = await build({
        stdin: {
            contents: [
                "export { sanitizePresentation, injectCSP } from './src/services/chat/presentationSanitizer';",
                "export { wrapInDocument } from './src/services/prompts/presentationChatPrompts';",
                "export { runRenderChecks } from './src/services/presentationIr/renderChecks';",
                "export { checkDeckLayout, RENDER_CHECK_HOST_CLASS } from './src/services/presentationIr/renderCheckHost';",
            ].join('\n'),
            resolveDir: ROOT, loader: 'ts',
        },
        bundle: true, write: false, format: 'iife', globalName: 'RC', platform: 'browser', logLevel: 'silent',
    });
    bundle = r.outputFiles[0].text;
    // The plugin's own off-screen host rule, so the host is measured where it really sits.
    const css = readFileSync(resolve(ROOT, 'styles.css'), 'utf8');
    const m = /\.ai-organiser-render-check-host\s*\{[^}]*\}/.exec(css);
    if (!m) throw new Error('off-screen host rule missing from styles.css');
    hostCss = m[0];
});

const LONG_TITLE = 'Harbour freight volumes rose strongly through the second quarter as the northern berth reopened, crane downtime fell and two new rail slots lifted throughput well beyond every forecast made last year by the planning team';

function deck(longTitleOn: 's1' | 's3' | 'none'): SlideDeckIr {
    const slide = (id: string, title: string) => ({
        id, type: 'content', title: longTitleOn === id ? LONG_TITLE : title,
        blocks: [{ kind: 'bullets', items: ['Northern berth reopened in April', 'Crane downtime fell by a third'] }],
        sources: ['Brightwater Port Authority annual summary'],
    });
    return {
        schemaVersion: IR_SCHEMA_VERSION,
        title: 'Harbour review',
        slides: [slide('s1', 'Freight rose in the second quarter'), slide('s2', 'Rail slots doubled'), slide('s3', 'Next steps for the quay')],
    } as unknown as SlideDeckIr;
}

function markedHtml(d: SlideDeckIr): string {
    const r = renderDeckToHtml(d, theme, { markers: true });
    if (!r.ok) throw new Error(r.error);
    return r.value.html;
}

/** Mount the deck the way SlideIframePreview does, with slide `onScreen` (0-based) shown. */
async function mountPreview(page: Page, raw: string, onScreen = 0): Promise<void> {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.setContent('<!doctype html><html><head></head><body style="margin:0"><div id="panel"></div></body></html>');
    await page.addScriptTag({ content: bundle });
    await page.addStyleTag({ content: hostCss });
    await page.evaluate(async ({ raw, onScreen, hide, brandCss }) => {
        type RCT = { sanitizePresentation(h: string): { html: string }; injectCSP(h: string): string; wrapInDocument(h: string, css: string): string };
        const RC = (window as unknown as { RC: RCT }).RC;
        const srcdoc = RC.injectCSP(RC.wrapInDocument(RC.sanitizePresentation(raw).html, brandCss));
        const iframe = document.createElement('iframe');
        iframe.id = 'preview';
        iframe.setAttribute('sandbox', 'allow-same-origin');
        // Native 1920 x 1080 box, transform-scaled to the panel (as updateScale does).
        iframe.setAttribute('width', '1920');
        iframe.setAttribute('height', '1080');
        iframe.style.cssText = 'border:0;transform:scale(0.33);transform-origin:0 0;';
        const loaded = new Promise<void>((r) => iframe.addEventListener('load', () => r(), { once: true }));
        iframe.srcdoc = srcdoc;
        document.getElementById('panel')?.appendChild(iframe);
        await loaded;
        const doc = iframe.contentDocument as Document;
        const style = doc.createElement('style');
        style.textContent = `.${hide} { display: none !important; }`;
        doc.head.appendChild(style);
        doc.querySelectorAll('.slide').forEach((s, i) => s.classList.toggle(hide, i !== onScreen));
    }, { raw, onScreen, hide: HIDE, brandCss: BRAND_CSS });
}

/** The measurement the slides preview runs (PresentationModeHandler.runRenderChecksWhenReady). */
async function measure(page: Page): Promise<Result<RenderCheckResult>> {
    return page.evaluate(async (hide) => {
        const RC = (window as unknown as { RC: { checkDeckLayout(i: unknown): Promise<unknown> } }).RC;
        const doc = (document.getElementById('preview') as HTMLIFrameElement).contentDocument;
        return RC.checkDeckLayout({ sourceDoc: doc, hostDoc: document, revealClass: hide });
    }, HIDE) as Promise<Result<RenderCheckResult>>;
}

const titleFindings = (r: RenderCheckResult) => r.findings.filter((f) => f.rule === 'title-too-long').map((f) => [f.slideId, f.slideIndex]);

test.describe('render checks measure every slide, not only the one on screen', () => {
    test('a hidden slide 3 with a wrapping title is found while slide 1 is on screen', async ({ page }) => {
        await mountPreview(page, markedHtml(deck('s3')), 0);
        const r = await measure(page);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.outcome).toBe('complete');
        expect(r.value.slideCount).toBe(3);
        expect(r.value.unmeasured ?? []).toEqual([]);
        expect(titleFindings(r.value)).toEqual([['s3', 2]]);
    });

    test('the result does not depend on which slide is on screen', async ({ page }) => {
        const html = markedHtml(deck('s3'));
        const runs: unknown[] = [];
        for (const onScreen of [0, 1, 2]) {
            await mountPreview(page, html, onScreen);
            const r = await measure(page);
            expect(r.ok).toBe(true);
            if (r.ok) runs.push(r.value);
        }
        expect(runs[1]).toEqual(runs[0]);
        expect(runs[2]).toEqual(runs[0]);
    });

    test('a clean three-slide deck is complete with no findings (the twin is quiet)', async ({ page }) => {
        await mountPreview(page, markedHtml(deck('none')), 0);
        const r = await measure(page);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value).toEqual({ outcome: 'complete', findings: [], slideCount: 3 });
    });

    test('the off-screen host is removed and the preview is left as it was', async ({ page }) => {
        await mountPreview(page, markedHtml(deck('s3')), 0);
        await measure(page);
        const after = await page.evaluate((hide) => {
            const RC = (window as unknown as { RC: { RENDER_CHECK_HOST_CLASS: string } }).RC;
            const doc = (document.getElementById('preview') as HTMLIFrameElement).contentDocument as Document;
            return {
                hosts: document.querySelectorAll(`.${RC.RENDER_CHECK_HOST_CLASS}`).length,
                iframes: document.querySelectorAll('iframe').length,
                hidden: Array.from(doc.querySelectorAll('.slide')).map((s) => s.classList.contains(hide)),
            };
        }, HIDE);
        expect(after).toEqual({ hosts: 0, iframes: 1, hidden: [false, true, true] });
    });

    test('why the host exists: measuring the preview itself misses the hidden slide', async ({ page }) => {
        await mountPreview(page, markedHtml(deck('s3')), 0);
        const r = await page.evaluate(() => {
            const RC = (window as unknown as { RC: { runRenderChecks(c: unknown): unknown } }).RC;
            return RC.runRenderChecks({ doc: (document.getElementById('preview') as HTMLIFrameElement).contentDocument });
        }) as RenderCheckResult;
        expect(r.outcome).toBe('partial');
        expect(r.unmeasured).toEqual(['s2', 's3']);
        expect(titleFindings(r)).toEqual([]);
    });
});
