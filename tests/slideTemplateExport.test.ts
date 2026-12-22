/**
 * The template export end to end: a deck is planned onto the confirmed layouts, rendered with the real pptxgenjs, and
 * grafted into the template package. The output is read back as a package.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { xmlPorts, scannedProfile, buildTemplate, layoutPath } from './helpers/slideTemplateFixture';

vi.mock('../src/services/slideTemplate/templateProfileService', async () => {
    const actual = await vi.importActual<typeof import('../src/services/slideTemplate/templateProfileService')>('../src/services/slideTemplate/templateProfileService');
    const fixture = await import('./helpers/slideTemplateFixture');
    return { ...actual, browserXmlPorts: () => fixture.xmlPorts };
});

import { PresentationExporter } from '../src/ui/chat/presentation/presentationExporter';
import { getTranslations } from '../src/i18n';
import type { ExportTheme } from '../src/services/export/exportTheme';
import type { Block, SlideDeckIr, SlideIr } from '../src/services/presentationIr/slideIr';
import type { ActiveTemplate } from '../src/services/slideTemplate/templateProfileService';

const theme: ExportTheme = { primaryColor: '1F4E79', accentColor: 'C55A11', sectionBg: '1F4E79', bodyColor: '222222', fontFace: 'Arial', fontSize: 18 };
const P = { kind: 'planned' } as const;
const TIMELINE = { kind: 'timeline', scale: 'dates', milestones: ['Survey', 'Pilot', 'Rollout'].map((label, i) => ({ label, date: `2026-0${i + 1}`, status: 'planned', provenance: P })) } as unknown as Block;
const TREE = {
    kind: 'tree', type: 'issue',
    nodes: [{ id: 'r', label: 'Delays', role: 'root' }, { id: 'a', label: 'Downtime', role: 'branch' }, { id: 'b', label: 'Windows', role: 'branch' }],
    edges: [{ from: 'r', to: 'a' }, { from: 'r', to: 'b' }],
} as unknown as Block;
const slide = (s: Partial<SlideIr>): SlideIr => ({ type: 'content', blocks: [], ...s } as SlideIr);
const DECK: SlideDeckIr = { slides: [
    slide({ type: 'title', title: 'Harbour plan', subtitle: 'Board, March' }),
    slide({ title: 'What we found', blocks: [{ kind: 'bullets', items: ['Berths wait for cranes', 'Tides close the channel'] } as Block] }),
    slide({ title: 'When it happens', blocks: [TIMELINE], sources: ['Port survey 2026'], notes: 'Say the dates.' }),
    slide({ title: 'Why it happens', blocks: [TREE] }),
    slide({ type: 'closing', title: 'Thank you' }),
] } as SlideDeckIr;
const HTML = '<html><head><title>Harbour plan</title></head><body></body></html>';

async function active(): Promise<ActiveTemplate> {
    const { profile, inspection } = await scannedProfile({ potx: true });
    return { bytes: await buildTemplate({ potx: true }), profile, inspection };
}

function exporter() {
    const downloads: Array<{ buffer: ArrayBuffer; name: string }> = [];
    const ex = new PresentationExporter();
    (ex as unknown as { downloadBuffer: (b: ArrayBuffer, n: string) => void }).downloadBuffer = (buffer, name) => { downloads.push({ buffer, name }); };
    const ctx = { plugin: { t: getTranslations('en'), settings: {} } };
    return { ex, downloads, ctx: ctx as never };
}

const text = async (z: JSZip, p: string): Promise<string> => (await z.file(p)?.async('string')) ?? '';
const layoutOf = async (z: JSZip, n: number): Promise<string> => {
    const rels = await text(z, `ppt/slides/_rels/slide${n}.xml.rels`);
    return /Target="\.\.\/slideLayouts\/(slideLayout\d+\.xml)"/.exec(rels)?.[1] ?? '';
};

afterEach(() => { vi.restoreAllMocks(); });

describe('exporting a deck inside the template', () => {
    it('writes a presentation on the template\'s own layouts, with titles in placeholders and native exhibits', async () => {
        const { ex, downloads, ctx } = exporter();
        const r = await ex.exportTemplatePptx({ html: HTML, deckIr: DECK, theme, template: await active(), ctx });
        expect(downloads).toHaveLength(1);
        expect(downloads[0].name).toMatch(/\.pptx$/);
        const z = await JSZip.loadAsync(downloads[0].buffer);
        const ct = await text(z, '[Content_Types].xml');
        expect(ct).toContain('presentationml.presentation.main+xml');
        expect(ct).not.toContain('template.main+xml');
        const slides = Object.keys(z.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
        expect(slides).toHaveLength(5);
        // Cover on the cover layout with its title in the ctrTitle placeholder.
        expect(await layoutOf(z, 1)).toBe(layoutPath(1).split('/').pop());
        const s1 = await text(z, 'ppt/slides/slide1.xml');
        expect(s1).toContain('type="ctrTitle"');
        expect(s1).toContain('Harbour plan');
        // Text that fits goes into the content placeholder, not a drawn text box.
        const s2 = await text(z, 'ppt/slides/slide2.xml');
        expect(s2).toContain('Berths wait for cranes');
        expect(s2).toContain('<p:ph type="title"');
        // The timeline and tree are native shapes (no pictures) on the content layout.
        for (const n of [3, 4]) {
            const xml = await text(z, `ppt/slides/slide${n}.xml`);
            expect(await layoutOf(z, n)).toBe(layoutPath(2).split('/').pop());
            expect(xml).not.toContain('<p:pic>');
            expect((xml.match(/<p:sp>/g) ?? []).length).toBeGreaterThan(3);
        }
        expect(await text(z, 'ppt/slides/slide3.xml')).toContain('Port survey 2026');
        // Every milestone and every tree node is there, as text in a native shape, exactly once.
        const runs = async (n: number): Promise<string[]> => [...(await text(z, `ppt/slides/slide${n}.xml`)).matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]);
        const timeline = await runs(3);
        for (const label of ['Survey', 'Pilot', 'Rollout', '2026-01', '2026-02', '2026-03']) expect(timeline.filter((x) => x === label)).toHaveLength(1);
        const tree = await runs(4);
        for (const label of ['Delays', 'Downtime', 'Windows']) expect(tree.filter((x) => x === label)).toHaveLength(1);
        const notes = Object.keys(z.files).filter((n) => /^ppt\/notesSlides\/[^/]+\.xml$/.test(n));
        const allNotes = (await Promise.all(notes.map((n) => text(z, n)))).join(' ');
        expect(allNotes).toContain('Say the dates.');
    });

    it('exports a slide with text and a table, every shape with its own id', async () => {
        const { ex, downloads, ctx } = exporter();
        const table = { kind: 'table', headers: ['Country', 'Value'], rows: [['North', '7'], ['South', '3']] } as unknown as Block;
        const deck = { slides: [DECK.slides[0], slide({ title: 'Trade', blocks: [{ kind: 'two-column', left: [{ kind: 'paragraph', text: 'Prices move' }], right: [{ kind: 'caption', text: 'By value' }, table] } as unknown as Block] })] } as SlideDeckIr;
        await ex.exportTemplatePptx({ html: HTML, deckIr: deck, theme, template: await active(), ctx });
        const xml = await text(await JSZip.loadAsync(downloads[0].buffer), 'ppt/slides/slide2.xml');
        for (const cell of ['Country', 'North', 'South', 'By value', 'Prices move']) expect(xml).toContain(cell);
        const ids = [...xml.matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g)].map((m) => m[1]);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it('names the slide that is too full', async () => {
        const { ex, downloads, ctx } = exporter();
        const left = Array.from({ length: 30 }, () => ({ kind: 'paragraph', text: 'with words '.repeat(20) }) as Block);
        const deck = { slides: [DECK.slides[0], slide({ title: 'Full', blocks: [{ kind: 'two-column', left, right: [] } as unknown as Block] })] } as SlideDeckIr;
        await expect(ex.exportTemplatePptx({ html: HTML, deckIr: deck, theme, template: await active(), ctx })).rejects.toThrow(/^Slide 2: Some content/);
        expect(downloads).toHaveLength(0);
    });

    it('refuses a deck without slide data rather than export without the template', async () => {
        const { ex, downloads, ctx } = exporter();
        await expect(ex.exportTemplatePptx({ html: HTML, deckIr: null, theme, template: await active(), ctx })).rejects.toThrow();
        expect(downloads).toHaveLength(0);
    });

    it('refuses a template whose cover or content layout cannot be used', async () => {
        const { ex, downloads, ctx } = exporter();
        const t = await active();
        const broken = { ...t, profile: { ...t.profile, bindings: { ...t.profile.bindings, 'content-slide': undefined } } };
        await expect(ex.exportTemplatePptx({ html: HTML, deckIr: DECK, theme, template: broken, ctx })).rejects.toThrow(/review/i);
        expect(downloads).toHaveLength(0);
    });

    it('refuses with guidance when the package cannot be written', async () => {
        const { ex, downloads, ctx } = exporter();
        const t = await active();
        await expect(ex.exportTemplatePptx({ html: HTML, deckIr: DECK, theme, template: { ...t, bytes: new Uint8Array([1, 2, 3]) }, ctx })).rejects.toThrow();
        expect(downloads).toHaveLength(0);
    });
});

void xmlPorts;
