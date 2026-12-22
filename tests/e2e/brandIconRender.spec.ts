/**
 * Real-Chromium proof that a brand-only icon survives the presentation sanitizer and is painted, and that the
 * PowerPoint writer embeds the same PNG. The icon is invented.
 *
 * Saves `.audit/brand-icon-review/preview.png` and `deck.pptx`.
 *
 * Run: npx playwright test tests/e2e/brandIconRender.spec.ts
 */
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import JSZip from 'jszip';
import { renderDeckToHtml } from '../../src/services/presentationIr/irToHtml';
import { renderDeckToPptx } from '../../src/services/presentationIr/irToPptx';
import { IR_SCHEMA_VERSION, type SlideDeckIr } from '../../src/services/presentationIr/slideIr';
import { resolveTheme } from '../../src/services/export/exportTheme';

const ROOT = resolve(__dirname, '..', '..');
const OUT = resolve(ROOT, '.audit', 'brand-icon-review');
const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="256" height="256"><path fill="#1A1A2E" d="M12 2l10 18H2z"/></svg>';

const deck: SlideDeckIr = {
    schemaVersion: IR_SCHEMA_VERSION,
    slides: [{
        id: 's1', type: 'content', title: 'Invented plant',
        blocks: [{ kind: 'stat-grid', cards: [{ value: '10', label: 'Alpha', icon: 'widget' }, { value: '2', label: 'Beta', icon: 'leaf' }] }],
    }],
};

test('a brand-only icon shows in the preview and the PowerPoint file', async ({ page }) => {
    mkdirSync(OUT, { recursive: true });
    const bundle = await build({
        stdin: { contents: "export { sanitizePresentation } from './src/services/chat/presentationSanitizer';", resolveDir: ROOT, loader: 'ts' },
        bundle: true, write: false, format: 'iife', globalName: 'PS', platform: 'browser', logLevel: 'silent',
    });
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.setContent('<!doctype html><html><body style="margin:0"><div id="host"></div></body></html>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const png = await page.evaluate(async (svg) => {
        const img = new Image();
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 256;
        canvas.getContext('2d')!.drawImage(img, 0, 0, 256, 256);
        return canvas.toDataURL('image/png');
    }, SVG);
    const brandIcons = new Map([['widget', { darkPng: png }]]);

    const html = renderDeckToHtml(deck, theme, { brandIcons });
    if (!html.ok) throw new Error(html.error);
    const painted = await page.evaluate(async (raw) => {
        const PS = (window as unknown as { PS: { sanitizePresentation(h: string): { html: string } } }).PS;
        document.getElementById('host')!.innerHTML = PS.sanitizePresentation(raw).html;
        await Promise.all(Array.from(document.images, (i) => i.decode()));
        return Array.from(document.querySelectorAll<HTMLImageElement>('img.ai-organiser-brand-icon'))
            .map((i) => ({ src: i.src, width: i.getBoundingClientRect().width, natural: i.naturalWidth }));
    }, html.value.html);
    expect(painted).toHaveLength(1);
    expect(painted[0].src).toBe(png);
    expect(painted[0].natural).toBe(256);
    expect(painted[0].width).toBeGreaterThan(20);
    await page.screenshot({ path: resolve(OUT, 'preview.png') });

    const pptx = await renderDeckToPptx(deck, theme, { brandAssets: { icons: brandIcons } });
    if (!pptx.ok) throw new Error(pptx.error);
    const bytes = Buffer.from(pptx.value.buffer);
    writeFileSync(resolve(OUT, 'deck.pptx'), bytes);
    const zip = await JSZip.loadAsync(bytes);
    const media = await Promise.all(Object.keys(zip.files).filter((n) => n.startsWith('ppt/media/')).map((n) => zip.files[n].async('base64')));
    expect(media).toContain(png.split(',')[1]);
});
