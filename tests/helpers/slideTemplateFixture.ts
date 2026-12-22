/**
 * A synthetic, generic PowerPoint template for the slide-template tests: built from a pptxgenjs package whose master,
 * layouts and theme are rewritten to look like a typical corporate template (untyped content placeholders, a one-line
 * strip under titles, a picture-only end slide, black/white dk/lt with the colours in the accents, custom XML, a
 * thumbnail and a sensitivity label property). No real company's template or name is used.
 */
import JSZip from 'jszip';
import { XMLSerializer } from '@xmldom/xmldom';
import { deck, parseXml, PNG_1PX } from './meetingDocFixtures';

export { parseXml };
export const serializeXml = (node: Node): string => new XMLSerializer().serializeToString(node as never);
export const xmlPorts = { parseXml, serializeXml };

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.';
const GRP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

/** Inches → EMU. */
export const emu = (inches: number): number => Math.round(inches * 914_400);

export interface Ph { type?: string; idx?: number; name: string; at?: [number, number, number, number]; text?: string; sz?: number }

let shapeId = 2;
export function phShape(ph: Ph): string {
    const attrs = [ph.type ? `type="${ph.type}"` : '', ph.idx !== undefined ? `idx="${ph.idx}"` : ''].filter(Boolean).join(' ');
    const xfrm = ph.at ? `<a:xfrm><a:off x="${emu(ph.at[0])}" y="${emu(ph.at[1])}"/><a:ext cx="${emu(ph.at[2])}" cy="${emu(ph.at[3])}"/></a:xfrm>` : '';
    const lst = ph.sz ? `<a:lstStyle><a:lvl1pPr><a:defRPr sz="${ph.sz * 100}"/></a:lvl1pPr></a:lstStyle>` : '<a:lstStyle/>';
    const body = ph.text ? `<a:p><a:r><a:rPr lang="en-US"/><a:t>${ph.text}</a:t></a:r></a:p>` : '<a:p><a:endParaRPr lang="en-US"/></a:p>';
    return `<p:sp><p:nvSpPr><p:cNvPr id="${shapeId++}" name="${ph.name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${attrs}/></p:nvPr></p:nvSpPr><p:spPr>${xfrm}</p:spPr><p:txBody><a:bodyPr/>${lst}${body}</p:txBody></p:sp>`;
}

const picShape = (rid: string, at: [number, number, number, number]): string =>
    `<p:pic><p:nvPicPr><p:cNvPr id="${shapeId++}" name="Picture"/><p:cNvPicPr/><p:nvPr userDrawn="1"/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${emu(at[0])}" y="${emu(at[1])}"/><a:ext cx="${emu(at[2])}" cy="${emu(at[3])}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;

export interface LayoutSpec { name: string; placeholders: Ph[]; pictures?: number; clrMapOvr?: string; master?: 1 | 2 }

const chrome = (): Ph[] => [{ type: 'sldNum', idx: 12, name: 'Slide number' }];

export const STANDARD_LAYOUTS: LayoutSpec[] = [
    { name: 'Cover', placeholders: [
        { type: 'ctrTitle', name: 'Title', at: [0.8, 2.2, 11.7, 1.6], sz: 40 },
        { type: 'subTitle', idx: 1, name: 'Subtitle', at: [0.8, 3.9, 11.7, 0.9] },
        { type: 'body', idx: 13, name: 'Strip', at: [0.8, 5.0, 11.7, 0.4] },
        ...chrome(),
    ] },
    { name: 'Content', placeholders: [
        { type: 'title', name: 'Title' },
        { idx: 10, name: 'Content', at: [0.6, 1.5, 12.1, 5.2], sz: 18 },
        { type: 'ftr', idx: 11, name: 'Footer', text: 'Generic footer' },
        ...chrome(),
    ] },
    { name: 'Content with subtitle', placeholders: [
        { type: 'title', name: 'Title' },
        { type: 'body', idx: 14, name: 'Kicker', at: [0.6, 1.25, 12.1, 0.4] },
        { idx: 15, name: 'Content', at: [0.6, 1.8, 12.1, 4.9] },
        ...chrome(),
    ] },
    { name: 'Two columns', placeholders: [
        { type: 'title', name: 'Title' },
        { idx: 1, name: 'Left', at: [0.6, 1.5, 5.9, 5.2] },
        { idx: 2, name: 'Right', at: [6.8, 1.5, 5.9, 5.2] },
        ...chrome(),
    ] },
    { name: 'Section divider', placeholders: [
        { type: 'title', name: 'Title', at: [0.8, 2.8, 11.7, 1.4] },
        { type: 'body', idx: 13, name: 'Strip', at: [0.8, 4.3, 11.7, 0.4] },
        ...chrome(),
    ] },
    { name: 'End', placeholders: [], pictures: 1 },
    { name: 'Inherited body', placeholders: [{ type: 'title', name: 'Title' }, { type: 'body', idx: 1, name: 'Body' }] },
];

export interface FixtureOptions {
    layouts?: LayoutSpec[];
    /** Adds a second master with its own theme and one layout under it. */
    secondMaster?: boolean;
    /** Main part content type of a .potx. */
    potx?: boolean;
    /** Slide size in inches. */
    size?: [number, number];
    /** Extra changes to the package (negative cases). */
    tamper?: (zip: JSZip) => Promise<void> | void;
}

function themeXml(base: string, name: string, accents: string[], major: string, minor: string): string {
    const slot = (n: string, v: string): string => `<a:${n}><a:srgbClr val="${v}"/></a:${n}>`;
    const scheme = `<a:clrScheme name="${name}">${slot('dk1', '000000')}${slot('lt1', 'FFFFFF')}${slot('dk2', '000000')}${slot('lt2', 'FFFFFF')}${accents.map((v, i) => slot(`accent${i + 1}`, v)).join('')}${slot('hlink', '1F5FA8')}${slot('folHlink', '6A3D9A')}</a:clrScheme>`;
    return base
        .replace(/<a:clrScheme[\s\S]*?<\/a:clrScheme>/, scheme)
        .replace(/(<a:majorFont><a:latin typeface=")[^"]*/, `$1${major}`)
        .replace(/(<a:minorFont><a:latin typeface=")[^"]*/, `$1${minor}`)
        .replace(/name="Office Theme"/, `name="${name}"`);
}

function masterXml(base: string, layoutCount: number, firstLayoutId: number, logoRid: string | null): string {
    const shapes = [
        phShape({ type: 'title', name: 'Title', at: [0.6, 0.4, 12.1, 0.9], sz: 28 }),
        phShape({ type: 'body', idx: 1, name: 'Body', at: [0.6, 1.5, 12.1, 5.2], sz: 20 }),
        phShape({ type: 'dt', idx: 10, name: 'Date', at: [0.6, 6.95, 2.5, 0.35] }),
        phShape({ type: 'ftr', idx: 11, name: 'Footer', at: [4.2, 6.95, 5.0, 0.35] }),
        phShape({ type: 'sldNum', idx: 12, name: 'Slide number', at: [11.4, 6.95, 1.3, 0.35] }),
        ...(logoRid ? [picShape(logoRid, [11.6, 0.3, 1.2, 0.5])] : []),
    ].join('');
    const ids = Array.from({ length: layoutCount }, (_, i) => `<p:sldLayoutId id="${firstLayoutId + i}" r:id="rId${i + 1}"/>`).join('');
    return base
        .replace(/<p:spTree>[\s\S]*?<\/p:spTree>/, `<p:spTree>${GRP}${shapes}</p:spTree>`)
        .replace(/<p:sldLayoutIdLst>[\s\S]*?<\/p:sldLayoutIdLst>/, `<p:sldLayoutIdLst>${ids}</p:sldLayoutIdLst>`)
        .replace(/<p:hf [^>]*\/>/, '<p:hf hdr="0" dt="0"/>');
}

function layoutXml(spec: LayoutSpec): string {
    const pics = Array.from({ length: spec.pictures ?? 0 }, () => picShape('rId2', [4.5, 2.5, 4.3, 2.5])).join('');
    const map = spec.clrMapOvr ?? '<a:masterClrMapping/>';
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout ${NS} preserve="1"><p:cSld name="${spec.name}"><p:spTree>${GRP}${spec.placeholders.map(phShape).join('')}${pics}</p:spTree></p:cSld><p:clrMapOvr>${map}</p:clrMapOvr></p:sldLayout>`;
}

const rels = (items: Array<[string, string, string]>): string =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${type.startsWith('http') ? type : `${REL}/${type}`}" Target="${target}"/>`).join('')}</Relationships>`;

const override = (ct: string, part: string, type: string): string => ct.replace('</Types>', `<Override PartName="/${part}" ContentType="${type}"/></Types>`);

/** Builds the synthetic template. Layout paths are `ppt/slideLayouts/slideLayout<N>.xml`, N from 1 in spec order. */
export async function buildTemplate(opts: FixtureOptions = {}): Promise<Uint8Array> {
    shapeId = 2;
    const [w, h] = opts.size ?? [13.333, 7.5];
    const base = await deck((p) => {
        p.defineLayout({ name: 'T', width: w, height: h });
        p.layout = 'T';
        p.addSlide().addText('Sample slide', { x: 1, y: 1, w: 4, h: 1 });
    });
    const zip = await JSZip.loadAsync(base);
    const read = async (n: string): Promise<string> => (await zip.file(n)?.async('string')) ?? '';
    const layouts = opts.layouts ?? STANDARD_LAYOUTS;
    const alt: LayoutSpec[] = opts.secondMaster ? [{ name: 'Alt content', placeholders: [{ type: 'title', name: 'Title' }, { idx: 10, name: 'Content', at: [0.6, 1.5, 12.1, 5.2] }], master: 2 }] : [];
    const all = [...layouts.map((l) => ({ ...l, master: l.master ?? 1 })), ...alt];
    let ct = await read('[Content_Types].xml');
    const masterBase = await read('ppt/slideMasters/slideMaster1.xml');
    const themeBase = await read('ppt/theme/theme1.xml');

    zip.remove('ppt/slideLayouts/slideLayout1.xml');
    zip.remove('ppt/slideLayouts/_rels/slideLayout1.xml.rels');
    ct = ct.replace(/<Override PartName="\/ppt\/slideLayouts\/[^"]*"[^>]*\/>/g, '');
    zip.file('ppt/media/logo.png', Buffer.from(PNG_1PX, 'base64'));
    zip.file('ppt/media/end-art.png', Buffer.from(PNG_1PX, 'base64'));

    for (const m of opts.secondMaster ? [1, 2] : [1]) {
        const mine = all.map((l, i) => ({ l, n: i + 1 })).filter((x) => x.l.master === m);
        const masterPath = `ppt/slideMasters/slideMaster${m}.xml`;
        const themeN = m;
        zip.file(masterPath, masterXml(masterBase, mine.length, 2147483649 + (m - 1) * 100, m === 1 ? `rId${mine.length + 2}` : null));
        zip.file(`ppt/slideMasters/_rels/slideMaster${m}.xml.rels`, rels([
            ...mine.map((x, i) => [`rId${i + 1}`, 'slideLayout', `../slideLayouts/slideLayout${x.n}.xml`] as [string, string, string]),
            [`rId${mine.length + 1}`, 'theme', `../theme/theme${themeN}.xml`],
            ...(m === 1 ? [[`rId${mine.length + 2}`, 'image', '../media/logo.png'] as [string, string, string]] : []),
        ]));
        zip.file(`ppt/theme/theme${themeN}.xml`, m === 1
            ? themeXml(themeBase, 'Generic', ['1F4E79', 'C55A11', '2E7D32', '7B1FA2', '00838F', 'F9A825'], 'Georgia', 'Arial')
            : themeXml(themeBase, 'Generic alt', ['8E244D', '3B5BA9', '2E7D32', '7B1FA2', '00838F', 'F9A825'], 'Verdana', 'Verdana'));
        if (m === 2) {
            ct = override(ct, masterPath, `${CT}presentationml.slideMaster+xml`);
            ct = override(ct, 'ppt/theme/theme2.xml', `${CT}theme+xml`);
        }
        for (const x of mine) {
            zip.file(`ppt/slideLayouts/slideLayout${x.n}.xml`, layoutXml(x.l));
            zip.file(`ppt/slideLayouts/_rels/slideLayout${x.n}.xml.rels`, rels([
                ['rId1', 'slideMaster', `../slideMasters/slideMaster${m}.xml`],
                ...((x.l.pictures ?? 0) > 0 ? [['rId2', 'image', '../media/end-art.png'] as [string, string, string]] : []),
            ]));
            ct = override(ct, `ppt/slideLayouts/slideLayout${x.n}.xml`, `${CT}presentationml.slideLayout+xml`);
        }
    }
    // The sample slide points at the first layout.
    zip.file('ppt/slides/_rels/slide1.xml.rels', (await read('ppt/slides/_rels/slide1.xml.rels')).replace(/slideLayout\d+\.xml/, 'slideLayout2.xml'));

    let pres = await read('ppt/presentation.xml');
    let presRels = await read('ppt/_rels/presentation.xml.rels');
    if (opts.secondMaster) {
        pres = pres.replace('</p:sldMasterIdLst>', '<p:sldMasterId id="2147483900" r:id="rIdM2"/></p:sldMasterIdLst>');
        presRels = presRels.replace('</Relationships>', `<Relationship Id="rIdM2" Type="${REL}/slideMaster" Target="slideMasters/slideMaster2.xml"/></Relationships>`);
    }
    // Custom XML with an inline reference from the presentation part (final gate C2).
    zip.file('customXml/item1.xml', '<?xml version="1.0" encoding="UTF-8"?><root><tracking>generic</tracking></root>');
    zip.file('customXml/_rels/item1.xml.rels', rels([['rId1', 'customXmlProps', 'itemProps1.xml']]));
    zip.file('customXml/itemProps1.xml', '<?xml version="1.0" encoding="UTF-8" standalone="no"?><ds:datastoreItem ds:itemID="{00000000-0000-0000-0000-000000000001}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"/>');
    ct = override(ct, 'customXml/itemProps1.xml', `${CT}customXmlProperties+xml`);
    presRels = presRels.replace('</Relationships>', `<Relationship Id="rIdCx" Type="${REL}/customXml" Target="../customXml/item1.xml"/></Relationships>`);
    pres = pres.replace('<p:defaultTextStyle>', '<p:custDataLst><p:custData r:id="rIdCx"/></p:custDataLst><p:defaultTextStyle>');
    zip.file('ppt/presentation.xml', pres);
    zip.file('ppt/_rels/presentation.xml.rels', presRels);

    // Thumbnail, label property and a private property, template author.
    zip.file('docProps/thumbnail.jpeg', Buffer.from(PNG_1PX, 'base64'));
    zip.file('docProps/custom.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="MSIP_Label_0000_Enabled"><vt:lpwstr>true</vt:lpwstr></property><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="3" name="InternalProjectCode"><vt:lpwstr>private-value</vt:lpwstr></property></Properties>');
    ct = override(ct, 'docProps/custom.xml', `${CT}custom-properties+xml`);
    if (!/Extension="jpeg"/.test(ct)) ct = ct.replace('<Default ', '<Default Extension="jpeg" ContentType="image/jpeg"/><Default ');
    let rootRels = await read('_rels/.rels');
    rootRels = rootRels.replace('</Relationships>', '<Relationship Id="rIdTh" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail" Target="docProps/thumbnail.jpeg"/><Relationship Id="rIdCu" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>');
    zip.file('_rels/.rels', rootRels);
    zip.file('docProps/core.xml', (await read('docProps/core.xml')).replace(/<dc:creator>[^<]*/, '<dc:creator>Template Author').replace(/<dc:title>[^<]*/, '<dc:title>Generic template'));
    if (opts.potx) ct = ct.replace(`${CT}presentationml.presentation.main+xml`, `${CT}presentationml.template.main+xml`);
    zip.file('[Content_Types].xml', ct);
    if (opts.tamper) await opts.tamper(zip);
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

/** Layout part path of the Nth spec (1-based). */
export const layoutPath = (n: number): string => `ppt/slideLayouts/slideLayout${n}.xml`;

import { scanTemplate } from '../../src/services/slideTemplate/templateScanner';
import { deriveBindings } from '../../src/services/slideTemplate/templateDeriver';
import type { TemplateInspection, TemplateProfile } from '../../src/services/slideTemplate/templateTypes';

/** Scans the synthetic template and confirms the derived bindings as a profile. */
export async function scannedProfile(opts: FixtureOptions = {}): Promise<{ bytes: Uint8Array; inspection: TemplateInspection; profile: TemplateProfile }> {
    const bytes = await buildTemplate(opts);
    const scanned = await scanTemplate(bytes, { parseXml });
    if (!scanned.ok) throw new Error(scanned.error);
    const derived = deriveBindings(scanned.value);
    if (!derived.ok) throw new Error(derived.error);
    const profile: TemplateProfile = {
        schemaVersion: 1, path: 'Brand/template.potx', sha256: 'a'.repeat(64), confirmedAt: '2026-12-22T00:00:00Z',
        slideSize: scanned.value.slideSize, bindings: derived.value.bindings,
    };
    return { bytes, inspection: scanned.value, profile };
}
