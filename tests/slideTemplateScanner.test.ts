import { describe, expect, it } from 'vitest';
import { scanTemplate, templateZipCode } from '../src/services/slideTemplate/templateScanner';
import { buildTemplate, emu, layoutPath, parseXml } from './helpers/slideTemplateFixture';
import type { TemplateInspection } from '../src/services/slideTemplate/templateTypes';

async function scan(opts: Parameters<typeof buildTemplate>[0] = {}): Promise<TemplateInspection> {
    const r = await scanTemplate(await buildTemplate(opts), { parseXml });
    if (!r.ok) throw new Error(r.error);
    return r.value;
}

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

describe('scanTemplate', () => {
    it('reads the slide size, masters, layouts in package order and the theme', async () => {
        const t = await scan();
        expect(t.slideSize.cx).toBe(emu(13.333));
        expect(t.masters).toHaveLength(1);
        expect(t.layouts.map((l) => l.name)).toEqual(['Cover', 'Content', 'Content with subtitle', 'Two columns', 'Section divider', 'End', 'Inherited body']);
        expect(t.layouts[0].path).toBe(layoutPath(1));
        const theme = t.themes[t.masters[0].themePath!];
        expect(theme.colors.accent1).toBe('1F4E79');
        expect(theme.colors.dk1).toBe('000000');
        expect(theme.majorFont).toBe('Georgia');
        expect(theme.minorFont).toBe('Arial');
    });

    it('keeps untyped content placeholders with their own geometry and size', async () => {
        const content = (await scan()).layouts[1];
        const body = content.placeholders.find((p) => p.key === 'obj:10');
        expect(body).toMatchObject({ type: null, idx: 10, sizePt: 18, rect: { x: emu(0.6), y: emu(1.5), cx: emu(12.1), cy: emu(5.2) } });
    });

    it('inherits geometry from the master when the layout gives none (D5)', async () => {
        const t = await scan();
        const title = t.layouts[1].placeholders.find((p) => p.key === 'title:-');
        expect(title?.rect).toEqual({ x: emu(0.6), y: emu(0.4), cx: emu(12.1), cy: emu(0.9) });
        expect(title?.sizePt).toBe(28);
        const inherited = t.layouts[6].placeholders.find((p) => p.key === 'body:1');
        expect(inherited?.rect).toEqual({ x: emu(0.6), y: emu(1.5), cx: emu(12.1), cy: emu(5.2) });
        const sldNum = t.layouts[1].placeholders.find((p) => p.type === 'sldNum');
        expect(sldNum?.rect.x).toBe(emu(11.4));
    });

    it('keeps the footer text and reads the header/footer switches from the master', async () => {
        const content = (await scan()).layouts[1];
        expect(content.placeholders.find((p) => p.type === 'ftr')?.text).toBe('Generic footer');
        expect(content.hf).toEqual({ sldNum: true, ftr: true, dt: false });
    });

    it('counts layout pictures and finds the small master picture as the logo', async () => {
        const t = await scan();
        expect(t.layouts[5].pictureCount).toBe(1);
        expect(t.layouts[5].placeholders).toHaveLength(0);
        expect(t.logo?.ext).toBe('png');
        expect(t.logo?.bytes.length).toBeGreaterThan(0);
    });

    it('accepts a .potx and a second master with its own theme', async () => {
        const t = await scan({ potx: true, secondMaster: true });
        expect(t.masters).toHaveLength(2);
        expect(t.layouts.at(-1)?.masterOrdinal).toBe(2);
        expect(Object.keys(t.themes)).toHaveLength(2);
    });

    it('marks a layout whose colour map override differs from the master', async () => {
        const t = await scan({ layouts: [
            { name: 'Cover', placeholders: [{ type: 'ctrTitle', name: 'T', at: [1, 1, 10, 1] }, { type: 'subTitle', idx: 1, name: 'S', at: [1, 3, 10, 1] }] },
            { name: 'Dark', placeholders: [{ type: 'title', name: 'T' }], clrMapOvr: '<a:overrideClrMapping bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' },
        ] });
        expect(t.layouts.map((l) => l.colorMap)).toEqual(['master', 'differs']);
    });

    it('excludes a rotated placeholder and one outside the slide', async () => {
        const t = await scan({ layouts: [
            { name: 'Odd', placeholders: [{ type: 'title', name: 'T' }, { idx: 20, name: 'Off', at: [12, 1, 4, 2] }] },
        ], tamper: async (zip) => {
            const p = layoutPath(1);
            const xml = (await zip.file(p)?.async('string')) ?? '';
            zip.file(p, xml.replace('<p:spPr></p:spPr>', '<p:spPr><a:xfrm rot="5400000"><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm></p:spPr>'));
        } });
        expect(t.layouts[0].placeholders.map((p) => p.key)).not.toContain('obj:20');
        expect(t.layouts[0].placeholders.map((p) => p.key)).not.toContain('title:-');
    });

    it('refuses a 4:3 template and an absurd size', async () => {
        const four = await scanTemplate(await buildTemplate({ size: [10, 7.5] }), { parseXml });
        expect(four).toEqual({ ok: false, error: 'slide-template-not-widescreen' });
        const huge = await scanTemplate(await buildTemplate({ size: [80, 45] }), { parseXml });
        expect(huge.ok).toBe(false);
    });

    it('refuses macros, embedded objects and non-hyperlink outside links (D12)', async () => {
        const macro = await scanTemplate(await buildTemplate({ tamper: async (zip) => {
            const ct = (await zip.file('[Content_Types].xml')?.async('string')) ?? '';
            zip.file('[Content_Types].xml', ct.replace('presentationml.presentation.main+xml', 'presentationml.slideshow.macroEnabled.main+xml'));
        } }), { parseXml });
        expect(macro).toEqual({ ok: false, error: 'slide-template-macro' });
        const vba = await scanTemplate(await buildTemplate({ tamper: (zip) => { zip.file('ppt/vbaProject.bin', 'x'); } }), { parseXml });
        expect(vba).toEqual({ ok: false, error: 'slide-template-active-content' });
        for (const [type, target, mode] of [['oleObject', '../embeddings/x.bin', ''], ['image', 'https://tracker.example/x.png', ' TargetMode="External"'], ['package', '../embeddings/w.xlsx', '']]) {
            const r = await scanTemplate(await buildTemplate({ tamper: async (zip) => {
                const p = 'ppt/slideLayouts/_rels/slideLayout2.xml.rels';
                const xml = (await zip.file(p)?.async('string')) ?? '';
                zip.file(p, xml.replace('</Relationships>', `<Relationship Id="rIdX" Type="${REL}/${type}" Target="${target}"${mode}/></Relationships>`));
                zip.file('ppt/embeddings/x.bin', 'x');
                zip.file('ppt/embeddings/w.xlsx', 'x');
            } }), { parseXml });
            expect(r, type).toEqual({ ok: false, error: 'slide-template-active-content' });
        }
    });

    it('ignores what the template slides reference: only the template graph is checked', async () => {
        const r = await scanTemplate(await buildTemplate({ tamper: async (zip) => {
            const p = 'ppt/slides/_rels/slide1.xml.rels';
            const xml = (await zip.file(p)?.async('string')) ?? '';
            zip.file(p, xml.replace('</Relationships>', `<Relationship Id="rIdX" Type="${REL}/hyperlink" Target="https://example.com" TargetMode="External"/></Relationships>`));
        } }), { parseXml });
        expect(r.ok).toBe(true);
    });

    it('refuses something that is not a presentation, with template codes', async () => {
        expect(await scanTemplate(new Uint8Array([1, 2, 3]), { parseXml })).toEqual({ ok: false, error: 'slide-template-unreadable' });
        expect(await scanTemplate(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0]), { parseXml })).toEqual({ ok: false, error: 'slide-template-protected' });
        expect(templateZipCode('meeting-docs-too-large')).toBe('slide-template-too-large');
        expect(templateZipCode('meeting-docs-cancelled')).toBe('slide-template-cancelled');
        expect(templateZipCode('meeting-docs-unreadable')).toBe('slide-template-unreadable');
    });

    it('refuses a template with no layouts', async () => {
        const r = await scanTemplate(await buildTemplate({ layouts: [] }), { parseXml });
        expect(r).toEqual({ ok: false, error: 'slide-template-no-layouts' });
    });
});

describe('grouped shapes', () => {
    it('leaves out a placeholder inside a group, whose coordinates are not slide coordinates', async () => {
        const t = await scan({ tamper: async (zip) => {
            const p = layoutPath(2);
            const xml = (await zip.file(p)?.async('string')) ?? '';
            const sp = /<p:sp><p:nvSpPr><p:cNvPr id="\d+" name="Content"\/>[\s\S]*?<\/p:sp>/.exec(xml)![0];
            const grp = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="90" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="914400" cy="914400"/><a:chOff x="0" y="0"/><a:chExt cx="914400" cy="914400"/></a:xfrm></p:grpSpPr>${sp}</p:grpSp>`;
            zip.file(p, xml.replace(sp, grp));
        } });
        expect(t.layouts[1].placeholders.map((p) => p.key)).not.toContain('obj:10');
    });
});

describe('partial transforms', () => {
    it('keeps a layout offset and takes only the missing size from the master', async () => {
        const t = await scan({ tamper: async (zip) => {
            const p = layoutPath(7);
            const xml = (await zip.file(p)?.async('string')) ?? '';
            // The inherited body gets its own offset but no size.
            zip.file(p, xml.replace(/(name="Body"\/>[\s\S]*?<p:spPr>)(<\/p:spPr>)/, '$1<a:xfrm><a:off x="457200" y="1828800"/></a:xfrm>$2'));
        } });
        const body = t.layouts[6].placeholders.find((p) => p.key === 'body:1');
        expect(body?.rect).toEqual({ x: 457_200, y: 1_828_800, cx: emu(12.1), cy: emu(5.2) });
    });
});
