/**
 * Real-Chromium proof that the timeline and tree renderers' layout survives the presentation
 * sanitizer (same method as patternRender.spec.ts): the REAL sanitizer is bundled with esbuild and
 * run in the page, the dropped CSS properties are listed, and the geometry is read back with
 * `getComputedStyle` / `getBoundingClientRect`. happy-dom/jsdom enumerate CSSOM longhands
 * differently from Chromium, so a missing longhand passes the unit tests and is stripped here.
 *
 * Also saves a screenshot per case to `.audit/timeline-tree-review/` and the evidence to
 * `computed-style.json`.
 *
 * Run: npx playwright test tests/e2e/timelineTree.spec.ts
 */
import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderDeckToHtml } from '../../src/services/presentationIr/irToHtml';
import { validateDeckIr } from '../../src/services/presentationIr/slideIr';
import { resolveTheme } from '../../src/services/export/exportTheme';

const ROOT = resolve(__dirname, '..', '..');
const OUT = resolve(ROOT, '.audit', 'timeline-tree-review');
const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);
const ON = { timeline: true, tree: true };

let sanitizerBundle = '';
test.beforeAll(async () => {
    const r = await build({
        stdin: { contents: "export { sanitizePresentation } from './src/services/chat/presentationSanitizer';", resolveDir: ROOT, loader: 'ts' },
        bundle: true, write: false, format: 'iife', globalName: 'PS', platform: 'browser', logLevel: 'silent',
    });
    sanitizerBundle = r.outputFiles[0].text;
    mkdirSync(OUT, { recursive: true });
});
test.describe.configure({ mode: 'serial' });
const evidence: Record<string, unknown> = {};
test.afterAll(() => { writeFileSync(resolve(OUT, 'computed-style.json'), JSON.stringify(evidence, null, 2)); });

const P = { kind: 'planned' } as const;
const dated = (n: number, label = (i: number) => `Milestone ${i + 1} R&D`) => ({
    kind: 'timeline', scale: 'dates',
    milestones: Array.from({ length: n }, (_, i) => ({ label: label(i), date: `2025-${String(i + 1).padStart(2, '0')}-01`, status: (['done', 'current', 'planned'] as const)[i % 3], provenance: P })),
});
const TREE = {
    kind: 'tree', type: 'issue',
    nodes: [
        { id: 'r', label: 'Berth delays R&D', role: 'root' }, { id: 'a', label: 'Crane downtime', role: 'branch' }, { id: 'b', label: 'Tide windows', role: 'branch' },
        { id: 'a1', label: 'Spare parts', role: 'leaf' }, { id: 'a2', label: 'Staffing', role: 'leaf' }, { id: 'b1', label: 'Pilot availability', role: 'leaf' },
    ],
    edges: [{ from: 'r', to: 'a' }, { from: 'r', to: 'b' }, { from: 'a', to: 'a1' }, { from: 'a', to: 'a2' }, { from: 'b', to: 'b1' }],
};

function rawHtml(block: unknown): string {
    const v = validateDeckIr({ schemaVersion: 2, title: 'T', slides: [{ id: 's1', type: 'content', title: 'Harbor plan', blocks: [block] }] }, { policy: ON });
    if (!v.ok) throw new Error(v.error);
    const r = renderDeckToHtml(v.value, theme);
    if (!r.ok) throw new Error(r.error);
    return r.value.html;
}

async function mount(page: Page, html: string): Promise<{ status: string; dropped: string[] }> {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.setContent('<!doctype html><html><body style="margin:0"><div id="host"></div></body></html>');
    await page.addScriptTag({ content: sanitizerBundle });
    return page.evaluate((raw) => {
        const PS = (window as unknown as { PS: { sanitizePresentation(h: string): { html: string; status: string } } }).PS;
        const res = PS.sanitizePresentation(raw);
        const props = (root: Element): Set<string> => {
            const s = new Set<string>();
            root.querySelectorAll('[style]').forEach((el) => { const st = (el as HTMLElement).style; for (let i = 0; i < st.length; i++) s.add(st.item(i)); });
            return s;
        };
        const before = document.createElement('div'); before.innerHTML = raw;
        (document.getElementById('host') as HTMLElement).innerHTML = res.html;
        const after = props(document.getElementById('host') as HTMLElement);
        return { status: res.status, dropped: [...props(before)].filter((p) => !after.has(p)).sort() };
    }, html);
}

/** Properties the sanitizer drops from EVERY deck today (not introduced by these renderers). */
const PRE_EXISTING_DROPS = new Set([
    'border-collapse', 'border-image-source', 'border-image-slice', 'border-image-width', 'border-image-outset', 'border-image-repeat',
    'background-attachment', 'background-clip', 'background-origin', 'background-position-x', 'background-position-y',
]);

const CASES: Array<[string, unknown]> = [
    ['timeline-typical', dated(5)],
    ['timeline-ten-monthly', dated(10)],
];

for (const [name, block] of CASES) {
    test(`${name}: layout longhands survive the sanitizer; labels sit inside the box and collide with nothing`, async ({ page }) => {
        const { status, dropped } = await mount(page, rawHtml(block));
        expect(dropped.filter((d) => !PRE_EXISTING_DROPS.has(d)), `status=${status}`).toEqual([]);
        const box = '[data-type="timeline"]';
        await expect(page.locator(box)).toHaveCount(1);

        const geo = await page.evaluate((sel) => {
            const root = document.querySelector(sel) as HTMLElement;
            const rr = root.getBoundingClientRect();
            const kids = Array.from(root.children) as HTMLElement[];
            const items = kids.map((k) => {
                const c = getComputedStyle(k); const r = k.getBoundingClientRect();
                return { tag: k.tagName, position: c.position, text: (k.textContent ?? '').trim(), x0: r.left - rr.left, y0: r.top - rr.top, x1: r.right - rr.left, y1: r.bottom - rr.top, bg: c.backgroundColor };
            });
            return { box: { w: rr.width, h: rr.height, position: getComputedStyle(root).position }, items, markers: root.querySelectorAll('svg').length, polygons: root.querySelectorAll('svg polygon, svg circle').length };
        }, box);
        expect(geo.box.position).toBe('relative');
        expect(geo.box.h).toBeGreaterThan(80);
        expect(geo.items.length).toBeGreaterThan(5);
        for (const it of geo.items) {
            expect(it.position, it.tag).toBe('absolute');
            // Everything is inside the timeline's own rectangle (labels are clamped, leaders and markers too).
            expect(it.x0, it.text).toBeGreaterThanOrEqual(-1);
            expect(it.x1, it.text).toBeLessThanOrEqual(geo.box.w + 1);
            expect(it.y0, it.text).toBeGreaterThanOrEqual(-1);
            expect(it.y1, it.text).toBeLessThanOrEqual(geo.box.h + 1);
        }
        // The axis and leaders kept their (accent/primary) background colour.
        expect(geo.items.some((i) => i.bg !== 'rgba(0, 0, 0, 0)' && i.text === '')).toBe(true);
        expect(geo.markers).toBeGreaterThanOrEqual((block as { milestones: unknown[] }).milestones.length);
        // No two label text boxes overlap in the real layout.
        const labels = geo.items.filter((i) => i.text.length > 0);
        for (let a = 0; a < labels.length; a++) for (let b = a + 1; b < labels.length; b++) {
            const A = labels[a]; const B = labels[b];
            const overlap = A.x0 < B.x1 - 1 && B.x0 < A.x1 - 1 && A.y0 < B.y1 - 1 && B.y0 < A.y1 - 1;
            expect(overlap, `${A.text} / ${B.text}`).toBe(false);
        }
        // The text really is drawn inside each label box (no clipping by its own height).
        const clipped = await page.evaluate((sel) => Array.from(document.querySelectorAll(`${sel} > div`)).filter((d) => (d.textContent ?? '').trim().length > 0)
            .filter((d) => (d as HTMLElement).scrollHeight > (d as HTMLElement).clientHeight + 2).map((d) => (d.textContent ?? '').slice(0, 30)), box);
        expect(clipped).toEqual([]);
        evidence[name] = { sanitizerStatus: status, droppedPropertiesDeckWide: dropped, box: geo.box, items: geo.items.length, markers: geo.markers };
        await page.locator('[data-slide]').first().screenshot({ path: resolve(OUT, `${name}.png`) });
    });
}

// Changed with the display-text fix: the "dates not parsed" and spacing notes are notices, not slide text.
test('timeline with a phase scale and an unparsable date: labels drawn, no internal note on the slide', async ({ page }) => {
    const bad = { kind: 'timeline', scale: 'dates', milestones: [{ label: 'One', date: 'Q3-ish' }, { label: 'Two', date: '2026' }, { label: 'Three', date: 'later' }] };
    const { dropped } = await mount(page, rawHtml(bad));
    expect(dropped.filter((d) => !PRE_EXISTING_DROPS.has(d))).toEqual([]);
    await expect(page.locator('[data-type="timeline"]')).toContainText('Q3-ish');
    await expect(page.locator('[data-type="timeline"]')).not.toContainText('Dates not parsed');
    await expect(page.locator('[data-type="timeline"]')).not.toContainText('evenly spaced');
    await page.locator('[data-slide]').first().screenshot({ path: resolve(OUT, 'timeline-phases-note.png') });
});

test('timeline status is drawn as markers and a legend; no status tag, provenance word or unverified reason in the text', async ({ page }) => {
    const mixed = { kind: 'timeline', scale: 'dates', milestones: [
        { label: 'Survey', date: '2025-01', status: 'done', provenance: { kind: 'sourced' } },
        { label: 'Pilot berth', date: '2025-06', status: 'current', provenance: P },
        { label: 'Rollout', date: '2026-03', status: 'planned', provenance: P },
    ] };
    const { dropped } = await mount(page, rawHtml(mixed));
    expect(dropped.filter((d) => !PRE_EXISTING_DROPS.has(d))).toEqual([]);
    const text = await page.locator('[data-type="timeline"]').innerText();
    expect(text).not.toMatch(/\((done|planned|current|proposed)\)|unverified|evenly spaced/i);
    for (const w of ['Survey', 'Pilot berth', 'Rollout', 'Done', 'Current', 'Planned']) expect(text).toContain(w);
    await page.locator('[data-slide]').first().screenshot({ path: resolve(OUT, 'timeline-status-legend.png') });
});

// Changed with the structural fix: the tree is the shared layout items (positioned boxes and text,
// one SVG polyline per connector), the geometry PowerPoint draws natively; no SVG picture.
test('tree: boxes, labels and polyline connectors survive the sanitizer; every label sits inside its box; connectors join the boxes', async ({ page }) => {
    const { status, dropped } = await mount(page, rawHtml(TREE));
    expect(dropped.filter((d) => !PRE_EXISTING_DROPS.has(d)), `status=${status}`).toEqual([]);
    const sel = '[data-type="tree"]';
    await expect(page.locator(sel)).toHaveCount(1);
    const info = await page.evaluate((s) => {
        const root = document.querySelector(s) as HTMLElement;
        const rr = root.getBoundingClientRect();
        const rel = (r: DOMRect) => ({ x0: r.left - rr.left, y0: r.top - rr.top, x1: r.right - rr.left, y1: r.bottom - rr.top });
        const kids = Array.from(root.children) as HTMLElement[];
        const boxes = kids.filter((k) => k.tagName === 'DIV' && (k.textContent ?? '').trim() === '' && getComputedStyle(k).borderTopWidth !== '0px')
            .map((k) => ({ ...rel(k.getBoundingClientRect()), bg: getComputedStyle(k).backgroundColor, radius: getComputedStyle(k).borderTopLeftRadius }));
        const labels = kids.filter((k) => k.tagName === 'DIV' && (k.textContent ?? '').trim() !== '').map((k) => {
            const inner = k.firstElementChild as HTMLElement;
            return { text: (k.textContent ?? '').trim(), ...rel(inner.getBoundingClientRect()), fs: getComputedStyle(k).fontSize, overflow: k.scrollHeight > k.clientHeight + 2 || k.scrollWidth > k.clientWidth + 2 };
        });
        const polys = Array.from(root.querySelectorAll('svg polyline')).map((pl) => {
            const svg = (pl as unknown as SVGElement).ownerSVGElement as SVGSVGElement;
            const sr = svg.getBoundingClientRect();
            const pts = (pl.getAttribute('points') ?? '').split(' ').map((p) => p.split(',').map(Number));
            return { pts: pts.map(([x, y]) => [x + sr.left - rr.left, y + sr.top - rr.top]), stroke: getComputedStyle(pl).stroke, w: (pl as unknown as SVGGraphicsElement).getBBox().width, h: (pl as unknown as SVGGraphicsElement).getBBox().height };
        });
        const positions = kids.map((k) => getComputedStyle(k).position);
        return { box: { w: rr.width, h: rr.height, position: getComputedStyle(root).position }, boxes, labels, polys, positions };
    }, sel);
    expect(info.box.position).toBe('relative');
    expect(info.box.w).toBeGreaterThan(500);
    expect(info.box.h).toBeGreaterThan(100);
    for (const p of info.positions) expect(p).toBe('absolute');
    expect(info.boxes).toHaveLength(6);
    for (const b of info.boxes) expect(Number.parseFloat(b.radius)).toBeGreaterThan(0);
    expect(info.labels.map((l) => l.text).sort()).toEqual(['Berth delays R&D', 'Crane downtime', 'Pilot availability', 'Spare parts', 'Staffing', 'Tide windows'].sort());
    // Every label's rendered text sits inside its own node box, at ≥ 10 pt (20 px on the 144 px/in canvas), not cut.
    for (const l of info.labels) {
        const home = info.boxes.find((b) => l.x0 >= b.x0 - 1 && l.x1 <= b.x1 + 1 && l.y0 >= b.y0 - 1 && l.y1 <= b.y1 + 1);
        expect(home, `label "${l.text}" sits inside a node`).toBeDefined();
        expect(Number.parseFloat(l.fs)).toBeGreaterThanOrEqual(20);
        expect(l.overflow, l.text).toBe(false);
    }
    // Five connectors, each orthogonal, starting on a box's right edge and ending on another's left edge.
    expect(info.polys).toHaveLength(5);
    for (const p of info.polys) {
        expect(p.stroke).not.toBe('none');
        for (let i = 1; i < p.pts.length; i++) {
            const [a, b] = [p.pts[i - 1], p.pts[i]];
            expect(Math.abs(a[0] - b[0]) < 1.5 || Math.abs(a[1] - b[1]) < 1.5).toBe(true);
        }
        const [s0, e0] = [p.pts[0], p.pts[p.pts.length - 1]];
        expect(info.boxes.some((b) => Math.abs(b.x1 - s0[0]) < 3 && s0[1] > b.y0 && s0[1] < b.y1), 'starts on a right edge').toBe(true);
        expect(info.boxes.some((b) => Math.abs(b.x0 - e0[0]) < 3 && e0[1] > b.y0 && e0[1] < b.y1), 'ends on a left edge').toBe(true);
    }
    evidence.tree = { sanitizerStatus: status, droppedPropertiesDeckWide: dropped, box: info.box, nodes: info.boxes.length, connectors: info.polys.length };
    await page.locator('[data-slide]').first().screenshot({ path: resolve(OUT, 'tree.png') });
});

test('tree with dense labels renders numbered nodes and a label column in Chromium', async ({ page }) => {
    const long = 'A very long node label that cannot fit a box of three lines at the node font size at all really';
    const dense = { kind: 'tree', type: 'org', nodes: [{ id: 'r', label: long, role: 'root' }, { id: 'a', label: `${long} two`, role: 'leaf' }, { id: 'b', label: `${long} three`, role: 'leaf' }],
        edges: [{ from: 'a', to: 'r', kind: 'reports-to' }, { from: 'b', to: 'r', kind: 'reports-to' }] };
    await mount(page, rawHtml(dense));
    const t = await page.evaluate(() => Array.from(document.querySelectorAll('[data-type="tree"] > div')).map((e) => (e.textContent ?? '').trim()).filter(Boolean));
    expect(t.filter((x) => /^\d$/.test(x))).toEqual(['1', '2', '3']);
    expect(t.some((x) => x.startsWith('1. '))).toBe(true);
    expect(await page.locator('[data-type="tree"] svg polyline').count()).toBe(2);
    await page.locator('[data-slide]').first().screenshot({ path: resolve(OUT, 'tree-numbered.png') });
});
