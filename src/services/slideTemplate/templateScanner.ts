/**
 * Reads a PowerPoint template (.potx or .pptx) into a `TemplateInspection`: slide size, masters, layouts with the
 * effective geometry of each placeholder, the theme, header/footer switches and a logo candidate. It observes and
 * never guesses which placeholder is which: the deriver does that.
 *
 * Reads only the presentation part, masters, layouts, themes and one logo picture, through `BoundedZip` (size, entry
 * and DOCTYPE guards). Refuses a template carrying active or linked content (D12). Never throws past `Result`.
 *
 * Pure over an injected XML parser.
 */
import { err, ok, type Result } from '../../core/result';
import { BoundedZip, ZIP_LIMITS, type ZipLimits } from '../meetingPipeline/meetingDocs/boundedZip';
import { child, children, find, findOne, parseXml, relAttr, relations, relsPathOf, targetPath, paragraphs, type Relation, type XmlParse } from '../meetingPipeline/meetingDocs/ooxml';
import {
    MAX_SLIDE_EMU, MIN_SLIDE_EMU, THEME_COLOR_SLOTS, WIDESCREEN, WIDESCREEN_TOLERANCE,
    type HeaderFooter, type InspectedLayout, type InspectedMaster, type InspectedPlaceholder, type InspectedTheme,
    type Insets, type Rect, type TemplateInspection, type TemplateLogo,
} from './templateTypes';

export interface ScanPorts { parseXml: XmlParse; zipLimits?: ZipLimits; signal?: AbortSignal }

const MAIN_TYPES = ['application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml', 'application/vnd.openxmlformats-officedocument.presentationml.template.main+xml'];
const DEFAULT_INSETS: Insets = { l: 91_440, t: 45_720, r: 91_440, b: 45_720 };
/** Relationship types that carry active or embedded content (D12). */
const ACTIVE_TYPES = new Set(['oleObject', 'control', 'activeXControlBinary', 'vbaProject', 'package', 'attachedTemplate']);
/** Shapes inside a group have the group's own coordinates, not the slide's: they are left out as unresolvable. */
const GROUPS = ['p:grpSp'] as const;
/** A logo is a small picture: under this share of the slide. */
const LOGO_MAX_SHARE = 0.25;

/** BoundedZip speaks the meeting domain's codes; the user must see template guidance (final gate C3). */
export function templateZipCode(code: string): string {
    switch (code) {
        case 'meeting-docs-too-large': return 'slide-template-too-large';
        case 'meeting-docs-protected-file': return 'slide-template-protected';
        case 'meeting-docs-cancelled': return 'slide-template-cancelled';
        default: return code.startsWith('slide-template-') ? code : 'slide-template-unreadable';
    }
}

export const isMacroType = (contentType: string): boolean => /macroEnabled|vbaProject/i.test(contentType);

interface Ctx { zip: BoundedZip; parse: XmlParse }

async function readXml(ctx: Ctx, path: string): Promise<Result<Element | null>> {
    const text = await ctx.zip.xml(path);
    if (!text.ok) return err(templateZipCode(text.error));
    if (text.value === null) return ok(null);
    const root = parseXml(ctx.parse, text.value);
    return root.ok ? ok(root.value) : err('slide-template-unreadable');
}

async function readRels(ctx: Ctx, part: string): Promise<Result<Map<string, Relation>>> {
    const root = await readXml(ctx, relsPathOf(part));
    return root.ok ? ok(relations(root.value)) : err(root.error);
}

const num = (s: string | null | undefined): number | null => {
    if (s === null || s === undefined || s.trim() === '') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
};

/** `type` of a `p:ph`; null when absent (an untyped content placeholder). */
const phType = (ph: Element): string | null => ph.getAttribute('type') || null;
const phIdx = (ph: Element): number | null => { const n = num(ph.getAttribute('idx')); return n === null ? null : Math.trunc(n); };
const phOf = (sp: Element): Element | undefined => findOne(child(sp, 'p:nvSpPr') ?? sp, 'p:ph');

/** The geometry a shape gives itself: rect, or 'rotated' when it is turned or flipped (not supported), or null. */
interface OwnXfrm { off: { x: number; y: number } | null; ext: { cx: number; cy: number } | null }

/** A shape's own transform; its offset and size are resolved separately, as OOXML inherits each on its own. */
function ownXfrm(sp: Element): OwnXfrm | 'rotated' | null {
    const xfrm = child(child(sp, 'p:spPr') ?? sp, 'a:xfrm');
    if (!xfrm) return null;
    const rot = num(xfrm.getAttribute('rot')) ?? 0;
    if (rot !== 0 || xfrm.getAttribute('flipH') === '1' || xfrm.getAttribute('flipV') === '1') return 'rotated';
    const off = child(xfrm, 'a:off');
    const ext = child(xfrm, 'a:ext');
    const x = num(off?.getAttribute('x')); const y = num(off?.getAttribute('y'));
    const cx = num(ext?.getAttribute('cx')); const cy = num(ext?.getAttribute('cy'));
    return {
        off: x !== null && y !== null ? { x, y } : null,
        ext: cx !== null && cy !== null && cx > 0 && cy > 0 ? { cx, cy } : null,
    };
}

/** The effective rectangle: each part from the shape, else from the shape it inherits from. */
function ownRect(sp: Element, parent?: Element): Rect | 'rotated' | null {
    const own = ownXfrm(sp);
    if (own === 'rotated') return 'rotated';
    const inherited = parent ? ownXfrm(parent) : null;
    if (inherited === 'rotated' && (!own?.off || !own.ext)) return 'rotated';
    const from = inherited === 'rotated' ? null : inherited;
    const off = own?.off ?? from?.off;
    const ext = own?.ext ?? from?.ext;
    return off && ext ? { ...off, ...ext } : null;
}

function ownInsets(sp: Element): Partial<Insets> {
    const bodyPr = findOne(child(sp, 'p:txBody') ?? sp, 'a:bodyPr');
    if (!bodyPr) return {};
    const out: Partial<Insets> = {};
    const l = num(bodyPr.getAttribute('lIns')); if (l !== null) out.l = l;
    const t = num(bodyPr.getAttribute('tIns')); if (t !== null) out.t = t;
    const r = num(bodyPr.getAttribute('rIns')); if (r !== null) out.r = r;
    const b = num(bodyPr.getAttribute('bIns')); if (b !== null) out.b = b;
    return out;
}

/** Level-1 size (points) a shape's own list style gives. */
function ownSizePt(sp: Element): number | null {
    const lvl1 = findOne(child(sp, 'p:txBody') ?? sp, 'a:lvl1pPr');
    const sz = num(lvl1 ? findOne(lvl1, 'a:defRPr')?.getAttribute('sz') : null);
    return sz === null ? null : sz / 100;
}

/** Which master placeholder a layout placeholder of `type` inherits from (OOXML inheritance by kind). */
function masterKind(type: string | null): string {
    if (type === 'title' || type === 'ctrTitle') return 'title';
    if (type === 'dt' || type === 'ftr' || type === 'sldNum' || type === 'hdr') return type;
    return 'body';
}

interface MasterInfo {
    path: string;
    themePath: string | null;
    shapes: Map<string, Element>;
    titleSizePt: number | null;
    bodySizePt: number | null;
    clrMap: string;
    hf: HeaderFooter | null;
    layoutPaths: string[];
    logo: { target: string; area: number } | null;
}

function headerFooter(root: Element): HeaderFooter | null {
    const hf = child(root, 'p:hf');
    if (!hf) return null;
    const on = (a: string): boolean => hf.getAttribute(a) !== '0' && hf.getAttribute(a) !== 'false';
    return { sldNum: on('sldNum'), ftr: on('ftr'), dt: on('dt') };
}

const clrMapKey = (el: Element | undefined): string => {
    if (!el) return '';
    const attrs: string[] = [];
    for (const name of ['bg1', 'tx1', 'bg2', 'tx2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']) attrs.push(`${name}=${el.getAttribute(name) ?? ''}`);
    return attrs.join(';');
};

function styleSize(master: Element, style: 'p:titleStyle' | 'p:bodyStyle'): number | null {
    const txStyles = child(master, 'p:txStyles');
    const st = txStyles ? child(txStyles, style) : undefined;
    const lvl1 = st ? child(st, 'a:lvl1pPr') : undefined;
    const sz = num(lvl1 ? child(lvl1, 'a:defRPr')?.getAttribute('sz') : null);
    return sz === null ? null : sz / 100;
}

async function readMaster(ctx: Ctx, path: string, slideArea: number): Promise<Result<MasterInfo>> {
    const root = await readXml(ctx, path);
    if (!root.ok) return err(root.error);
    if (!root.value) return err('slide-template-unreadable');
    const rels = await readRels(ctx, path);
    if (!rels.ok) return err(rels.error);
    let themePath: string | null = null;
    for (const r of rels.value.values()) if (r.type === 'theme') themePath = targetPath(path, r);
    const shapes = new Map<string, Element>();
    const tree = findOne(root.value, 'p:spTree');
    for (const sp of tree ? find(tree, 'p:sp', GROUPS) : []) {
        const ph = phOf(sp);
        if (!ph) continue;
        const kind = masterKind(phType(ph));
        if (!shapes.has(kind)) shapes.set(kind, sp);
    }
    let logo: MasterInfo['logo'] = null;
    for (const pic of tree ? find(tree, 'p:pic', GROUPS) : []) {
        const rect = ownRect(pic);
        const blip = findOne(pic, 'a:blip');
        const target = blip ? targetPath(path, rels.value.get(relAttr(blip, 'embed'))) : null;
        if (!target || rect === null || rect === 'rotated') continue;
        const area = rect.cx * rect.cy;
        if (area < slideArea * LOGO_MAX_SHARE && (!logo || area > logo.area)) logo = { target, area };
    }
    const layoutPaths: string[] = [];
    const idLst = child(root.value, 'p:sldLayoutIdLst');
    for (const id of idLst ? children(idLst) : []) {
        const p = targetPath(path, rels.value.get(relAttr(id, 'id')));
        if (p) layoutPaths.push(p);
    }
    return ok({
        path, themePath, shapes,
        titleSizePt: styleSize(root.value, 'p:titleStyle'),
        bodySizePt: styleSize(root.value, 'p:bodyStyle'),
        clrMap: clrMapKey(child(root.value, 'p:clrMap')),
        hf: headerFooter(root.value),
        layoutPaths,
        logo,
    });
}

function inspectPlaceholder(sp: Element, ph: Element, master: MasterInfo): InspectedPlaceholder | null {
    const type = phType(ph);
    const idx = phIdx(ph);
    const kind = masterKind(type);
    const masterShape = master.shapes.get(kind);
    const rect = ownRect(sp, masterShape);
    if (rect === null || rect === 'rotated') return null;
    const insets = { ...DEFAULT_INSETS, ...(masterShape ? ownInsets(masterShape) : {}), ...ownInsets(sp) };
    const sizePt = ownSizePt(sp) ?? (masterShape ? ownSizePt(masterShape) : null) ?? (kind === 'title' ? master.titleSizePt : master.bodySizePt);
    const out: InspectedPlaceholder = { key: `${type ?? 'obj'}:${idx ?? '-'}`, type, idx, rect, insets, sizePt };
    if (type === 'ftr' || type === 'dt') {
        const text = paragraphs(sp, 'a:p').join('\n');
        if (text) out.text = text;
    }
    return out;
}

async function readLayout(ctx: Ctx, path: string, master: MasterInfo, ordinal: number, slide: { cx: number; cy: number }): Promise<Result<InspectedLayout | null>> {
    const root = await readXml(ctx, path);
    if (!root.ok) return err(root.error);
    if (!root.value) return ok(null);
    const cSld = child(root.value, 'p:cSld');
    const name = cSld?.getAttribute('name') ?? '';
    const tree = cSld ? findOne(cSld, 'p:spTree') : undefined;
    const placeholders: InspectedPlaceholder[] = [];
    const keys = new Set<string>();
    for (const sp of tree ? find(tree, 'p:sp', GROUPS) : []) {
        const ph = phOf(sp);
        if (!ph) continue;
        const p = inspectPlaceholder(sp, ph, master);
        // A placeholder outside the slide (±1%) or turned is not usable; a repeated identity cannot be targeted.
        if (!p || keys.has(p.key) || !inside(p.rect, slide)) continue;
        keys.add(p.key);
        placeholders.push(p);
    }
    const ovr = child(root.value, 'p:clrMapOvr');
    const override = ovr ? child(ovr, 'a:overrideClrMapping') : undefined;
    const colorMap = override && clrMapKey(override) !== master.clrMap ? 'differs' : 'master';
    const hf = headerFooter(root.value) ?? master.hf ?? { sldNum: true, ftr: true, dt: true };
    return ok({ path, name, masterPath: master.path, masterOrdinal: ordinal, placeholders, colorMap, hf, pictureCount: tree ? find(tree, 'p:pic').length : 0 });
}

function inside(r: Rect, slide: { cx: number; cy: number }): boolean {
    const sx = slide.cx * 0.01; const sy = slide.cy * 0.01;
    return r.x >= -sx && r.y >= -sy && r.x + r.cx <= slide.cx + sx && r.y + r.cy <= slide.cy + sy;
}

async function readTheme(ctx: Ctx, path: string): Promise<Result<InspectedTheme>> {
    const root = await readXml(ctx, path);
    if (!root.ok) return err(root.error);
    const colors: InspectedTheme['colors'] = {};
    const scheme = root.value ? findOne(root.value, 'a:clrScheme') : undefined;
    for (const slot of THEME_COLOR_SLOTS) {
        const el = scheme ? child(scheme, `a:${slot}`) : undefined;
        const c = el ? children(el)[0] : undefined;
        const hex = c ? (c.getAttribute('val') && /srgbClr$/.test(c.nodeName) ? c.getAttribute('val') : c.getAttribute('lastClr')) : null;
        if (hex && /^[0-9a-fA-F]{6}$/.test(hex)) colors[slot] = hex.toUpperCase();
    }
    const font = (which: 'a:majorFont' | 'a:minorFont'): string | null => {
        const f = root.value ? findOne(root.value, which) : undefined;
        const latin = f ? child(f, 'a:latin')?.getAttribute('typeface') : null;
        return latin && latin.trim() && !latin.startsWith('+') ? latin.trim() : null;
    };
    return ok({ colors, majorFont: font('a:majorFont'), minorFont: font('a:minorFont') });
}

/**
 * D12: refuse active or linked content anywhere the output keeps (the presentation part, masters, layouts, themes,
 * notes and handout masters, and what they point at). The template's own slides are dropped, so they are not walked.
 */
async function checkActiveContent(ctx: Ctx, mainPath: string, contentTypes: Element): Promise<Result<void>> {
    for (const el of find(contentTypes, ['Default', 'Override'])) {
        if (isMacroType(el.getAttribute('ContentType') ?? '')) return err('slide-template-macro');
    }
    if (ctx.zip.names().some((n) => /vbaProject/i.test(n))) return err('slide-template-active-content');
    const seen = new Set<string>();
    const queue = [mainPath];
    while (queue.length > 0) {
        const part = queue.shift() as string;
        if (seen.has(part)) continue;
        seen.add(part);
        if (!/\.xml$/i.test(part)) continue;
        const rels = await readRels(ctx, part);
        if (!rels.ok) return err(rels.error);
        for (const r of rels.value.values()) {
            if (ACTIVE_TYPES.has(r.type)) return err('slide-template-active-content');
            if (r.external) { if (r.type !== 'hyperlink') return err('slide-template-active-content'); continue; }
            if (part === mainPath && r.type === 'slide') continue;
            const target = targetPath(part, r);
            if (target) queue.push(target);
        }
    }
    return ok(undefined);
}

function pictureExt(path: string): TemplateLogo['ext'] | null {
    const ext = path.split('.').pop()?.toLowerCase();
    if (ext === 'png' || ext === 'gif' || ext === 'svg') return ext;
    return ext === 'jpg' || ext === 'jpeg' ? 'jpg' : null;
}

export async function scanTemplate(bytes: Uint8Array, ports: ScanPorts): Promise<Result<TemplateInspection>> {
    try {
        const opened = await BoundedZip.open(bytes, ports.zipLimits ?? ZIP_LIMITS, ports.signal);
        if (!opened.ok) return err(templateZipCode(opened.error));
        const ctx: Ctx = { zip: opened.value, parse: ports.parseXml };

        const rootRels = await readRels(ctx, '');
        if (!rootRels.ok) return err(rootRels.error);
        let mainPath: string | null = null;
        for (const r of rootRels.value.values()) if (r.type === 'officeDocument') mainPath = targetPath('', r);
        if (!mainPath) return err('slide-template-unreadable');

        const types = await readXml(ctx, '[Content_Types].xml');
        if (!types.ok) return err(types.error);
        if (!types.value) return err('slide-template-unreadable');
        const mainType = find(types.value, 'Override').find((o) => (o.getAttribute('PartName') ?? '').replace(/^\//, '') === mainPath)?.getAttribute('ContentType') ?? '';
        if (isMacroType(mainType)) return err('slide-template-macro');
        if (!MAIN_TYPES.includes(mainType)) return err('slide-template-unreadable');
        const active = await checkActiveContent(ctx, mainPath, types.value);
        if (!active.ok) return err(active.error);

        const pres = await readXml(ctx, mainPath);
        if (!pres.ok) return err(pres.error);
        if (!pres.value) return err('slide-template-unreadable');
        const sz = child(pres.value, 'p:sldSz');
        const cx = num(sz?.getAttribute('cx')); const cy = num(sz?.getAttribute('cy'));
        if (cx === null || cy === null || cx <= 0 || cy <= 0) return err('slide-template-geometry');
        if (cx < MIN_SLIDE_EMU || cy < MIN_SLIDE_EMU || cx > MAX_SLIDE_EMU || cy > MAX_SLIDE_EMU) return err('slide-template-geometry');
        if (Math.abs(cx / cy - WIDESCREEN) / WIDESCREEN > WIDESCREEN_TOLERANCE) return err('slide-template-not-widescreen');
        const slide = { cx, cy };

        const presRels = await readRels(ctx, mainPath);
        if (!presRels.ok) return err(presRels.error);
        const masters: InspectedMaster[] = [];
        const layouts: InspectedLayout[] = [];
        const themes: Record<string, InspectedTheme> = {};
        let logo: { target: string; area: number } | null = null;
        const masterList = child(pres.value, 'p:sldMasterIdLst');
        let ordinal = 0;
        for (const id of masterList ? children(masterList) : []) {
            const mPath = targetPath(mainPath, presRels.value.get(relAttr(id, 'id')));
            if (!mPath) continue;
            const m = await readMaster(ctx, mPath, cx * cy);
            if (!m.ok) return err(m.error);
            ordinal++;
            masters.push({ path: mPath, themePath: m.value.themePath });
            if (m.value.themePath && !themes[m.value.themePath]) {
                const th = await readTheme(ctx, m.value.themePath);
                if (!th.ok) return err(th.error);
                themes[m.value.themePath] = th.value;
            }
            if (!logo && m.value.logo) logo = m.value.logo;
            for (const lPath of m.value.layoutPaths) {
                if (ports.signal?.aborted) return err('slide-template-cancelled');
                const l = await readLayout(ctx, lPath, m.value, ordinal, slide);
                if (!l.ok) return err(l.error);
                if (l.value) layouts.push(l.value);
            }
        }
        if (layouts.length === 0) return err('slide-template-no-layouts');

        let logoOut: TemplateLogo | null = null;
        const logoExt = logo ? pictureExt(logo.target) : null;
        if (logo && logoExt) {
            const pic = await ctx.zip.picture(logo.target);
            if (pic.ok && pic.value) logoOut = { ext: logoExt, bytes: pic.value };
        }
        const hasNotesMaster = [...presRels.value.values()].some((r) => r.type === 'notesMaster');
        return ok({ slideSize: slide, masters, layouts, themes, hasNotesMaster, logo: logoOut });
    } catch {
        return err('slide-template-unreadable');
    }
}
