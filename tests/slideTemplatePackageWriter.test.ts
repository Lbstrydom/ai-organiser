import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { insertPlaceholders, relativeTarget, writeTemplatePackage, type WriteInput, type WriterSlide } from '../src/services/slideTemplate/templatePackageWriter';
import { scanTemplate } from '../src/services/slideTemplate/templateScanner';
import { deck, PNG_1PX, rezip } from './helpers/meetingDocFixtures';
import { buildTemplate, layoutPath, parseXml, scannedProfile, xmlPorts, type FixtureOptions } from './helpers/slideTemplateFixture';

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

async function generated(count = 3): Promise<Uint8Array> {
    return deck((p) => {
        p.defineLayout({ name: 'T', width: 13.333, height: 7.5 });
        p.layout = 'T';
        p.addSlide().addNotes('Cover notes');
        if (count < 2) return;
        p.addSlide();
        if (count < 3) return;
        const s = p.addSlide();
        s.addChart(p.ChartType.bar, [{ name: 'Sales', labels: ['A', 'B'], values: [1, 2] }], { x: 0.7, y: 1.6, w: 6, h: 4 });
        s.addImage({ data: `image/png;base64,${PNG_1PX}`, x: 7, y: 1.6, w: 1, h: 1 });
        s.addText('Read more', { x: 7, y: 3, w: 3, h: 0.5, hyperlink: { url: 'https://example.com/report' } });
        s.addNotes('Chart notes');
    });
}

async function setup(opts: FixtureOptions = {}, gen?: Uint8Array) {
    const { profile, inspection } = await scannedProfile(opts);
    const template = await buildTemplate(opts);
    const b = profile.bindings;
    const slides: WriterSlide[] = [
        { layoutPath: b['title-slide']!.layoutPath, binding: b['title-slide']!.slots, slots: { title: 'Strategy review', subtitle: 'Board & staff <draft>' } },
        { layoutPath: b['content-slide']!.layoutPath, binding: b['content-slide']!.slots, slots: { title: 'Why now', body: [{ text: 'Costs fell', bullet: true }, { text: 'So we act', bullet: false, bold: true }] } },
        { layoutPath: b['content-slide']!.layoutPath, binding: b['content-slide']!.slots, slots: { title: 'The numbers' } },
    ];
    const input: WriteInput = { template, generated: gen ?? await generated(), slides, inspection, title: 'Strategy review' };
    return { input, profile, inspection };
}

async function write(input: WriteInput): Promise<JSZip> {
    const r = await writeTemplatePackage(input, xmlPorts);
    if (!r.ok) throw new Error(r.error);
    return JSZip.loadAsync(r.value);
}

const text = async (z: JSZip, name: string): Promise<string> => (await z.file(name)?.async('string')) ?? '';

async function slidesOf(z: JSZip): Promise<string[]> {
    const pres = await text(z, 'ppt/presentation.xml');
    const rels = await text(z, 'ppt/_rels/presentation.xml.rels');
    return [...pres.matchAll(/<p:sldId [^>]*r:id="([^"]+)"/g)].map((m) => {
        const t = new RegExp(`Id="${m[1]}"[^>]*Target="([^"]+)"`).exec(rels) ?? new RegExp(`Target="([^"]+)"[^>]*Id="${m[1]}"`).exec(rels);
        return `ppt/${t![1]}`;
    });
}

describe('writeTemplatePackage', () => {
    it('grafts each slide onto the chosen template layout and drops the template slides', async () => {
        const { input } = await setup();
        const z = await write(input);
        const slides = await slidesOf(z);
        expect(slides).toHaveLength(3);
        for (const [i, s] of slides.entries()) {
            const rels = await text(z, s.replace(/slides\//, 'slides/_rels/') + '.rels');
            const target = rels.match(/Type="[^"]*slideLayout"[^>]*Target="\.\.\/([^"]+)"/)?.[1];
            expect(`ppt/${target}`).toBe(input.slides[i].layoutPath);
        }
        const all = Object.keys(z.files);
        expect(all.filter((n) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(n))).toHaveLength(7);
        expect(all.some((n) => n.includes('Sample'))).toBe(false);
        for (const s of slides) expect(await text(z, s)).not.toContain('Sample slide');
    });

    it('writes title, subtitle and body into real placeholders that inherit the layout', async () => {
        const { input } = await setup();
        const z = await write(input);
        const [cover, content] = await slidesOf(z);
        const c = await text(z, cover);
        expect(c).toContain('<p:ph type="ctrTitle"/>');
        expect(c).toContain('<p:ph type="subTitle" idx="1"/>');
        expect(c).toContain('Board &amp; staff &lt;draft&gt;');
        // A subtitle never takes the master's body bullet.
        expect(c).toContain('<a:pPr marL="0" indent="0"><a:buNone/></a:pPr><a:r><a:rPr lang="en-US" dirty="0"/><a:t>Board &amp; staff');
        expect(c).toMatch(/<p:ph type="ctrTitle"\/><\/p:nvPr><\/p:nvSpPr><p:spPr\/>/);
        const b = await text(z, content);
        expect(b).toContain('<p:ph idx="10"/>');
        expect(b).toContain('<a:t>Costs fell</a:t>');
        expect(b).toMatch(/<a:buNone\/><\/a:pPr><a:r><a:rPr lang="en-US" dirty="0" b="1"\/><a:t>So we act/);
        expect(b).not.toContain('hasCustomPrompt');
    });

    it('adds the slide number and footer the layout has', async () => {
        const { input } = await setup();
        const z = await write(input);
        const content = await text(z, (await slidesOf(z))[1]);
        expect(content).toContain('<p:ph type="sldNum" idx="12"/>');
        expect(content).toContain('type="slidenum"');
        expect(content).toContain('<p:ph type="ftr" idx="11"/>');
        expect(content).toContain('Generic footer');
    });

    it('gives placeholder shapes fresh ids above the drawn shapes', async () => {
        const { input } = await setup();
        const z = await write(input);
        for (const s of await slidesOf(z)) {
            const ids = [...(await text(z, s)).matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g)].map((m) => m[1]);
            expect(new Set(ids).size).toBe(ids.length);
        }
    });

    it('brings charts, their workbook, pictures, notes and hyperlinks along', async () => {
        const { input } = await setup();
        const z = await write(input);
        const third = (await slidesOf(z))[2];
        const rels = await text(z, third.replace(/slides\//, 'slides/_rels/') + '.rels');
        expect(rels).toMatch(/Type="[^"]*\/chart" Target="\.\.\/charts\/aio-chart1\.xml"/);
        expect(rels).toMatch(/Type="[^"]*\/image" Target="\.\.\/media\/aio-image-1-\d*\.png"|Type="[^"]*\/image" Target="\.\.\/media\/aio-[^"]+\.png"/);
        expect(rels).toContain('TargetMode="External"');
        expect(rels).toContain('https://example.com/report');
        const chartRels = await text(z, 'ppt/charts/_rels/aio-chart1.xml.rels');
        expect(chartRels).toMatch(/Target="\.\.\/embeddings\/aio-Microsoft_Excel_Worksheet1?\.xlsx"/);
        const notesRel = /Type="[^"]*\/notesSlide" Target="\.\.\/notesSlides\/([^"]+)"/.exec(rels)![1];
        const back = await text(z, `ppt/notesSlides/_rels/${notesRel}.rels`);
        expect(back).toContain(`Target="../slides/${third.split('/').pop()}"`);
        const ct = await text(z, '[Content_Types].xml');
        expect(ct).toContain('PartName="/ppt/charts/aio-chart1.xml"');
    });

    it('turns a .potx into a presentation and cleans template metadata', async () => {
        const { input } = await setup({ potx: true });
        const z = await write(input);
        const ct = await text(z, '[Content_Types].xml');
        expect(ct).toContain('presentationml.presentation.main+xml');
        expect(ct).not.toContain('template.main+xml');
        const names = Object.keys(z.files);
        expect(names.some((n) => n.startsWith('customXml/'))).toBe(false);
        expect(names).not.toContain('docProps/thumbnail.jpeg');
        expect(await text(z, '_rels/.rels')).not.toContain('thumbnail');
        const pres = await text(z, 'ppt/presentation.xml');
        expect(pres).not.toContain('custDataLst');
        expect(await text(z, 'ppt/_rels/presentation.xml.rels')).not.toContain('customXml');
        const custom = await text(z, 'docProps/custom.xml');
        expect(custom).toContain('MSIP_Label_0000_Enabled');
        expect(custom).not.toContain('InternalProjectCode');
        const core = await text(z, 'docProps/core.xml');
        expect(core).toContain('<dc:title>Strategy review</dc:title>');
        expect(core).not.toContain('Template Author');
        expect(await text(z, 'docProps/app.xml')).toContain('<Slides>3</Slides>');
    });

    it('writes a title with dollar signs into core.xml as text, never as a replacement pattern', async () => {
        for (const title of ['$2bn growth plan', '$1M budget', 'Costs $& savings', "Plan $' and $`"]) {
            const { input } = await setup();
            const r = await writeTemplatePackage({ ...input, title }, xmlPorts);
            if (!r.ok) throw new Error(r.error);
            const core = await text(await JSZip.loadAsync(r.value), 'docProps/core.xml');
            expect(() => parseXml(core)).not.toThrow();
            expect(core).toContain(`<dc:title>${title.replace(/&/g, '&amp;')}</dc:title>`);
        }
    });

    it('drops the custom properties part when no label property remains', async () => {
        const { input } = await setup({ tamper: async (zip) => {
            const xml = (await zip.file('docProps/custom.xml')?.async('string')) ?? '';
            zip.file('docProps/custom.xml', xml.replace(/<property[^>]*MSIP_Label[\s\S]*?<\/property>/, ''));
        } });
        const z = await write(input);
        expect(Object.keys(z.files)).not.toContain('docProps/custom.xml');
        expect(await text(z, '_rels/.rels')).not.toContain('custom.xml');
        expect(await text(z, '[Content_Types].xml')).not.toContain('custom.xml');
    });

    it('removes template sections', async () => {
        const { input } = await setup({ tamper: async (zip) => {
            const xml = (await zip.file('ppt/presentation.xml')?.async('string')) ?? '';
            zip.file('ppt/presentation.xml', xml.replace('</p:presentation>', '<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"><p14:section name="Intro" id="{00000000-0000-0000-0000-000000000002}"><p14:sldIdLst><p14:sldId id="256"/></p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst></p:presentation>'));
        } });
        const z = await write(input);
        expect(await text(z, 'ppt/presentation.xml')).not.toContain('sectionLst');
    });

    it('adds a notes master when the template has none', async () => {
        const { input } = await setup({ tamper: async (zip) => {
            const pres = (await zip.file('ppt/presentation.xml')?.async('string')) ?? '';
            zip.file('ppt/presentation.xml', pres.replace(/<p:notesMasterIdLst>[\s\S]*?<\/p:notesMasterIdLst>/, ''));
            const rels = (await zip.file('ppt/_rels/presentation.xml.rels')?.async('string')) ?? '';
            zip.file('ppt/_rels/presentation.xml.rels', rels.replace(/<Relationship [^>]*notesMaster"[^>]*\/>/, ''));
            for (const n of Object.keys(zip.files)) if (n.includes('notesMaster') || n.includes('notesSlide')) zip.remove(n);
            const sr = (await zip.file('ppt/slides/_rels/slide1.xml.rels')?.async('string')) ?? '';
            zip.file('ppt/slides/_rels/slide1.xml.rels', sr.replace(/<Relationship [^>]*notesSlide"[^>]*\/>/, ''));
        } });
        const z = await write(input);
        const pres = await text(z, 'ppt/presentation.xml');
        expect(pres).toMatch(/<p:notesMasterIdLst><p:notesMasterId r:id="rIdAioNotes"\/><\/p:notesMasterIdLst>/);
        expect(pres.indexOf('notesMasterIdLst')).toBeLessThan(pres.indexOf('sldIdLst'));
    });

    it('writes a package the scanner reads back as the same template', async () => {
        const { input, inspection } = await setup();
        const r = await writeTemplatePackage(input, xmlPorts);
        if (!r.ok) throw new Error(r.error);
        const again = await scanTemplate(r.value, { parseXml });
        if (!again.ok) throw new Error(again.error);
        expect(again.value.layouts.map((l) => l.name)).toEqual(inspection.layouts.map((l) => l.name));
    });

    it('refuses when the slide list and the drawn slides disagree', async () => {
        const { input } = await setup({}, await generated(2));
        expect(await writeTemplatePackage(input, xmlPorts)).toEqual({ ok: false, error: 'slide-template-write-failed' });
    });

    it('refuses an outside link that is not a hyperlink, and a macro workbook (D12)', async () => {
        const ext = await rezip(await generated(), async (zip) => {
            const p = 'ppt/slides/_rels/slide3.xml.rels';
            const xml = (await zip.file(p)?.async('string')) ?? '';
            zip.file(p, xml.replace('</Relationships>', `<Relationship Id="rIdX" Type="${REL}/image" Target="https://tracker.example/p.png" TargetMode="External"/></Relationships>`));
        });
        expect(await writeTemplatePackage((await setup({}, ext)).input, xmlPorts)).toEqual({ ok: false, error: 'slide-template-active-content' });
        const macroBook = await rezip(await generated(), async (zip) => {
            const name = Object.keys(zip.files).find((n) => n.endsWith('.xlsx'))!;
            const book = await rezip(await zip.file(name)!.async('uint8array'), (wb) => { wb.file('xl/vbaProject.bin', 'x'); });
            zip.file(name, book);
        });
        expect(await writeTemplatePackage((await setup({}, macroBook)).input, xmlPorts)).toEqual({ ok: false, error: 'slide-template-active-content' });
    });

    it('refuses an unknown relationship type on a drawn slide', async () => {
        const odd = await rezip(await generated(), async (zip) => {
            const p = 'ppt/slides/_rels/slide3.xml.rels';
            const xml = (await zip.file(p)?.async('string')) ?? '';
            zip.file(p, xml.replace('</Relationships>', `<Relationship Id="rIdX" Type="${REL}/diagramData" Target="../media/x.xml"/></Relationships>`));
            zip.file('ppt/media/x.xml', '<x/>');
        });
        expect(await writeTemplatePackage((await setup({}, odd)).input, xmlPorts)).toEqual({ ok: false, error: 'slide-template-write-failed' });
    });

    it('never throws on garbage input', async () => {
        const { input } = await setup();
        expect(await writeTemplatePackage({ ...input, generated: new Uint8Array([1, 2]) }, xmlPorts)).toEqual({ ok: false, error: 'slide-template-unreadable' });
        expect((await writeTemplatePackage({ ...input, slides: [{ ...input.slides[0], layoutPath: 'ppt/slideLayouts/nope.xml' }, ...input.slides.slice(1)] }, xmlPorts)).ok).toBe(false);
    });
});

describe('helpers', () => {
    it('writes relationship targets relative to the owning part', () => {
        expect(relativeTarget('ppt/slides/slide1.xml', 'ppt/slideLayouts/slideLayout2.xml')).toBe('../slideLayouts/slideLayout2.xml');
        expect(relativeTarget('ppt/presentation.xml', 'ppt/slides/slide1.xml')).toBe('slides/slide1.xml');
        expect(relativeTarget('ppt/charts/c.xml', 'ppt/charts/d.xml')).toBe('d.xml');
    });

    it('refuses a slide without a shape tree header', () => {
        expect(insertPlaceholders('<p:sld/>', [{ spec: { key: 'title:-', role: 'title', body: '' }, attrs: 'type="title"' }])).toEqual({ ok: false, error: 'slide-template-write-failed' });
    });

    it('uses layout paths from the fixture', () => {
        expect(layoutPath(2)).toBe('ppt/slideLayouts/slideLayout2.xml');
    });
});

describe('relationship types', () => {
    it('keeps every relationship type URI as written, in rewritten root and imported parts', async () => {
        const ms = 'http://schemas.microsoft.com/office/2011/relationships/chartStyle';
        const gen = await rezip(await generated(), async (zip) => {
            const p = Object.keys(zip.files).find((n) => /^ppt\/charts\/_rels\/.+\.rels$/.test(n))!;
            const xml = (await zip.file(p)?.async('string')) ?? '';
            zip.file(p, xml.replace('</Relationships>', `<Relationship Id="rIdS" Type="${ms}" Target="style1.xml"/></Relationships>`));
            zip.file('ppt/charts/style1.xml', '<cs:chartStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle" id="201"/>');
            const ct = (await zip.file('[Content_Types].xml')?.async('string')) ?? '';
            zip.file('[Content_Types].xml', ct.replace('</Types>', '<Override PartName="/ppt/charts/style1.xml" ContentType="application/vnd.ms-office.chartstyle+xml"/></Types>'));
        });
        const { input } = await setup({}, gen);
        const z = await write(input);
        const chartRels = Object.keys(z.files).filter((n) => /charts\/_rels\/.+\.rels$/.test(n));
        expect(chartRels).toHaveLength(1);
        expect(await text(z, chartRels[0])).toContain(`Type="${ms}"`);
        const root = await text(z, '_rels/.rels');
        expect(root).toContain('Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties"');
    });
});
