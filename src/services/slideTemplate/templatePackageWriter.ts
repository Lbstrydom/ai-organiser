/**
 * Writes the deck into the user's template (plan §2, D1): the template package keeps its masters, layouts, theme and
 * media; its own slides are dropped; the slides pptxgenjs drew are grafted in, each re-parented to the template layout
 * the output-slide plan chose, with the title, subtitle and fitting text put into real placeholder shapes that inherit
 * the layout's geometry and styles. Charts, pictures and notes come along through a relationship-typed graph importer.
 *
 * Then: unreachable parts are removed, template metadata is cleaned, the content policy (D12) is checked on the final
 * graph, and the written bytes are self-checked. Any failure is a stable `slide-template-*` code; nothing throws.
 *
 * Pure over injected XML ports.
 */
import JSZip from 'jszip';
import { err, ok, type Result } from '../../core/result';
import { BoundedZip, ZIP_LIMITS, type ZipLimits } from '../meetingPipeline/meetingDocs/boundedZip';
import { find, nameOf, parseXml, relsPathOf, targetPath, type XmlParse } from '../meetingPipeline/meetingDocs/ooxml';
import { isMacroType, templateZipCode } from './templateScanner';
import { findLayout, type InspectedLayout, type InspectedPlaceholder, type Rect, type SlotRole, type TemplateInspection } from './templateTypes';
import type { OutputSlots, TextPara } from './templateLayoutResolver';

export interface WriterPorts { parseXml: XmlParse; serializeXml: (node: Node) => string; zipLimits?: ZipLimits; signal?: AbortSignal }

/** One output slide, in the order pptxgenjs drew them: its layout, the role → placeholder key binding, the text. */
export interface WriterSlide { layoutPath: string; binding: Partial<Record<SlotRole, string>>; slots: OutputSlots }

export interface WriteInput {
    template: Uint8Array;
    generated: Uint8Array;
    slides: readonly WriterSlide[];
    inspection: TemplateInspection;
    title: string;
}

export const MAX_IMPORTED_PARTS = 2_000;
export const MAX_OUTPUT_BYTES = 150 * 1024 * 1024;

const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const REL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const P_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.';
const CT_PRESENTATION = `${CT}presentationml.presentation.main+xml`;
const CT_WORKBOOK = `${CT}spreadsheetml.sheet`;
const CT_WORKBOOK_MAIN = `${CT}spreadsheetml.sheet.main+xml`;
/** What a relationship's target must be, checked on the written package. */
const REQUIRED_TYPE: Readonly<Record<string, RegExp>> = {
    slideLayout: /presentationml\.slideLayout\+xml$/,
    slideMaster: /presentationml\.slideMaster\+xml$/,
    slide: /presentationml\.slide\+xml$/,
    notesSlide: /presentationml\.notesSlide\+xml$/,
    notesMaster: /presentationml\.notesMaster\+xml$/,
    chart: /drawingml\.chart\+xml$/,
    image: /^image\//,
    theme: /\.theme\+xml$/,
};
/** Relationship types a generated part may bring along (anything else is refused). */
const IMPORTABLE = new Set(['image', 'chart', 'package', 'chartStyle', 'chartColorStyle', 'notesSlide', 'theme']);
const ACTIVE = new Set(['oleObject', 'control', 'activeXControlBinary', 'vbaProject', 'package', 'attachedTemplate']);
const SECTION_LIST_URI = '{521415D9-36F7-43E2-AB2F-B90AF26B5E84}';
const SLIDE_NUMBER_FIELD = '{5C2C8E4B-1C83-4D6F-9C1E-7A3C2B1D0E9F}';

/** A relationship; `type` is the URI's last segment for dispatch, `uri` the full type written back unchanged. */
interface Rel { id: string; type: string; uri: string; target: string; external: boolean }

const newRel = (id: string, type: string, target: string): Rel => ({ id, type, uri: `${REL_BASE}${type}`, target, external: false });

const shortType = (uri: string): string => uri.split('/').pop() ?? '';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function escapeXml(s: string): string {
    // eslint-disable-next-line no-control-regex -- strips the control characters XML 1.0 forbids
    return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The target of `to` written relative to the part `from`. */
export function relativeTarget(from: string, to: string): string {
    const a = from.split('/').slice(0, -1);
    const b = to.split('/');
    let i = 0;
    while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
    return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

function relsXml(rels: readonly Rel[]): string {
    const items = rels.map((r) => `<Relationship Id="${escapeXml(r.id)}" Type="${escapeXml(r.uri)}" Target="${escapeXml(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`);
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}">${items.join('')}</Relationships>`;
}

/** The output package while it is being built. */
class Pkg {
    readonly files = new Map<string, Uint8Array>();
    readonly overrides = new Map<string, string>();
    readonly defaults = new Map<string, string>();

    constructor(private readonly ports: WriterPorts) {}

    text(path: string): string | null { const b = this.files.get(path); return b ? decoder.decode(b) : null; }
    setText(path: string, xml: string): void { this.files.set(path, encoder.encode(xml)); }
    xml(path: string): Result<Element | null> {
        const t = this.text(path);
        if (t === null) return ok(null);
        const r = parseXml(this.ports.parseXml, t);
        return r.ok ? r : err('slide-template-unreadable');
    }
    setXml(path: string, root: Element): void { this.setText(path, this.ports.serializeXml(root.ownerDocument ?? root)); }

    rels(part: string): Result<Rel[]> {
        const root = this.xml(relsPathOf(part));
        if (!root.ok) return root;
        if (!root.value) return ok([]);
        return ok(find(root.value, 'Relationship').map((r) => ({
            id: r.getAttribute('Id') ?? '',
            type: shortType(r.getAttribute('Type') ?? ''),
            uri: r.getAttribute('Type') ?? '',
            target: r.getAttribute('Target') ?? '',
            external: r.getAttribute('TargetMode') === 'External',
        })));
    }
    setRels(part: string, rels: readonly Rel[]): void {
        if (rels.length === 0) this.files.delete(relsPathOf(part));
        else this.setText(relsPathOf(part), relsXml(rels));
    }
    target(part: string, r: Pick<Rel, 'type' | 'target' | 'external'>): string | null { return targetPath(part, { type: r.type, target: r.target, external: r.external }); }
    contentType(path: string): string | undefined {
        return this.overrides.get(path) ?? this.defaults.get((path.split('.').pop() ?? '').toLowerCase());
    }
    remove(path: string): void { this.files.delete(path); this.files.delete(relsPathOf(path)); this.overrides.delete(path); }
}

function readContentTypes(root: Element, into: { overrides: Map<string, string>; defaults: Map<string, string> }): void {
    for (const el of find(root, 'Default')) into.defaults.set((el.getAttribute('Extension') ?? '').toLowerCase(), el.getAttribute('ContentType') ?? '');
    for (const el of find(root, 'Override')) into.overrides.set((el.getAttribute('PartName') ?? '').replace(/^\//, ''), el.getAttribute('ContentType') ?? '');
}

function contentTypesXml(pkg: Pkg): string {
    const defaults = [...pkg.defaults].map(([e, t]) => `<Default Extension="${escapeXml(e)}" ContentType="${escapeXml(t)}"/>`);
    const overrides = [...pkg.overrides].filter(([p]) => pkg.files.has(p)).map(([p, t]) => `<Override PartName="/${escapeXml(p)}" ContentType="${escapeXml(t)}"/>`);
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${defaults.join('')}${overrides.join('')}</Types>`;
}

async function copyAll(zip: BoundedZip, into: Map<string, Uint8Array>, limits: ZipLimits): Promise<Result<void>> {
    for (const name of zip.names()) {
        if (name.endsWith('/')) continue;
        const b = await zip.bytes(name, limits.maxPictureBytes);
        if (!b.ok) return err(templateZipCode(b.error));
        if (b.value) into.set(name, b.value);
    }
    return ok(undefined);
}

function mainPart(pkg: Pkg): Result<string> {
    const rels = pkg.rels('');
    if (!rels.ok) return rels;
    const main = rels.value.find((r) => r.type === 'officeDocument');
    const path = main ? pkg.target('', main) : null;
    return path && pkg.files.has(path) ? ok(path) : err('slide-template-unreadable');
}

// ── Placeholder shapes ──────────────────────────────────────────────────────────────────────────────────────────

function paraXml(p: TextPara): string {
    const pPr = p.bullet
        ? (p.ordered ? '<a:pPr lvl="0"><a:buAutoNum type="arabicPeriod"/></a:pPr>' : '<a:pPr lvl="0"/>')
        : '<a:pPr marL="0" lvl="0" indent="0"><a:buNone/></a:pPr>';
    const rPr = `<a:rPr lang="en-US" dirty="0"${p.bold ? ' b="1"' : ''}/>`;
    return `<a:p>${pPr}<a:r>${rPr}<a:t>${escapeXml(p.text)}</a:t></a:r></a:p>`;
}

/** One paragraph per line; `plain` turns off any bullet the layout or master would give it (subtitles, strips). */
const linesXml = (text: string, plain = false): string => text.split('\n')
    .map((l) => `<a:p>${plain ? '<a:pPr marL="0" indent="0"><a:buNone/></a:pPr>' : ''}<a:r><a:rPr lang="en-US" dirty="0"/><a:t>${escapeXml(l)}</a:t></a:r></a:p>`).join('');

/** The layout's own `<p:ph>` for a placeholder key, as attribute text (hasCustomPrompt dropped). */
function phAttrs(layoutRoot: Element, key: string): string | null {
    for (const ph of find(layoutRoot, 'p:ph')) {
        const type = ph.getAttribute('type');
        const idx = ph.getAttribute('idx');
        if (`${type ?? 'obj'}:${idx ?? '-'}` !== key) continue;
        const attrs: string[] = [];
        for (const a of ['type', 'orient', 'sz', 'idx']) {
            const v = ph.getAttribute(a);
            if (v !== null) attrs.push(`${a}="${escapeXml(v)}"`);
        }
        return attrs.join(' ');
    }
    return null;
}

interface ShapeSpec { key: string; role: string; body: string; frame?: Rect }

function shapeXml(spec: ShapeSpec, id: number, attrs: string): string {
    const spPr = spec.frame
        ? `<p:spPr><a:xfrm><a:off x="${spec.frame.x}" y="${spec.frame.y}"/><a:ext cx="${spec.frame.cx}" cy="${spec.frame.cy}"/></a:xfrm></p:spPr>`
        : '<p:spPr/>';
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${escapeXml(spec.role)} ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${attrs}/></p:nvPr></p:nvSpPr>${spPr}<p:txBody><a:bodyPr/><a:lstStyle/>${spec.body}</p:txBody></p:sp>`;
}

const roleKey = (layout: InspectedLayout, binding: WriterSlide['binding'], role: SlotRole): string | undefined => {
    const key = binding[role];
    return key && layout.placeholders.some((p) => p.key === key) ? key : undefined;
};

/** The placeholder shapes one output slide gets: its bound text slots, then the layout's slide number and footer. */
export function placeholderSpecs(layout: InspectedLayout, slots: OutputSlots, binding: WriterSlide['binding']): ShapeSpec[] {
    const specs: ShapeSpec[] = [];
    const add = (role: SlotRole, body: string | null, frame?: Rect): void => {
        const key = roleKey(layout, binding, role);
        if (key && body) specs.push({ key, role, body, ...(frame ? { frame } : {}) });
    };
    add('title', slots.title ? linesXml(slots.title) : null);
    add('subtitle', slots.subtitle ? linesXml(slots.subtitle, true) : null);
    add('body', slots.body?.length ? slots.body.map(paraXml).join('') : null, slots.bodyFrame);
    add('body-left', slots.left?.length ? slots.left.map(paraXml).join('') : null);
    add('body-right', slots.right?.length ? slots.right.map(paraXml).join('') : null);
    const chrome = (type: 'sldNum' | 'ftr', on: boolean, body: (p: InspectedPlaceholder) => string | null): void => {
        const p = layout.placeholders.find((x) => x.type === type);
        const b = p && on ? body(p) : null;
        if (p && b) specs.push({ key: p.key, role: type === 'sldNum' ? 'Slide number' : 'Footer', body: b });
    };
    chrome('sldNum', layout.hf.sldNum, () => `<a:p><a:fld id="${SLIDE_NUMBER_FIELD}" type="slidenum"><a:rPr lang="en-US"/><a:t>‹#›</a:t></a:fld></a:p>`);
    chrome('ftr', layout.hf.ftr, (p) => (p.text ? linesXml(p.text) : null));
    return specs;
}

/** pptxgenjs numbers a table apart from the other shapes, so a slide with text and a table has one id twice. Later ones get a new id. */
function uniqueShapeIds(xml: string): string {
    const id = /(<p:cNvPr\b[^>]*\bid=")(\d+)(")/g;
    let next = Math.max(1, ...[...xml.matchAll(id)].map((m) => Number(m[2]))) + 1;
    const seen = new Set<string>();
    return xml.replace(id, (all, a: string, n: string, z: string) => {
        if (!seen.has(n)) { seen.add(n); return all; }
        return a + String(next++) + z;
    });
}

/** Inserts placeholder shapes first in the slide's shape tree, with ids above every id the slide already uses. */
export function insertPlaceholders(sourceXml: string, shapes: Array<{ spec: ShapeSpec; attrs: string }>): Result<string> {
    const slideXml = uniqueShapeIds(sourceXml);
    if (shapes.length === 0) return ok(slideXml);
    const at = slideXml.indexOf('</p:grpSpPr>');
    if (at < 0) return err('slide-template-write-failed');
    let next = Math.max(1, ...[...slideXml.matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g)].map((m) => Number(m[1]))) + 1;
    const xml = shapes.map(({ spec, attrs }) => shapeXml(spec, next++, attrs)).join('');
    const end = at + '</p:grpSpPr>'.length;
    return ok(slideXml.slice(0, end) + xml + slideXml.slice(end));
}

// ── The writer ──────────────────────────────────────────────────────────────────────────────────────────────────

class Writer {
    private readonly out: Pkg;
    private readonly src: Pkg;
    /** Generated source path → output path. */
    private readonly partMap = new Map<string, string>();
    private readonly workbooks = new Set<string>();
    private imported = 0;
    private notesMaster: string | null = null;
    private newNotesMaster = false;

    constructor(private readonly input: WriteInput, private readonly ports: WriterPorts) {
        this.out = new Pkg(ports);
        this.src = new Pkg(ports);
    }

    async run(): Promise<Result<Uint8Array>> {
        const limits = this.ports.zipLimits ?? ZIP_LIMITS;
        for (const [bytes, pkg] of [[this.input.template, this.out], [this.input.generated, this.src]] as const) {
            const zip = await BoundedZip.open(bytes, limits, this.ports.signal);
            if (!zip.ok) return err(templateZipCode(zip.error));
            const copied = await copyAll(zip.value, pkg.files, limits);
            if (!copied.ok) return copied;
            const ct = pkg.xml('[Content_Types].xml');
            if (!ct.ok || !ct.value) return err('slide-template-unreadable');
            readContentTypes(ct.value, pkg);
            if ([...pkg.overrides.values(), ...pkg.defaults.values()].some(isMacroType)) return err('slide-template-macro');
        }
        const main = mainPart(this.out);
        const srcMain = mainPart(this.src);
        if (!main.ok || !srcMain.ok) return err('slide-template-unreadable');
        const steps: Array<() => Promise<Result<void>> | Result<void>> = [
            () => this.dropTemplateSlides(main.value),
            () => this.findNotesMaster(main.value),
            () => this.importSlides(main.value, srcMain.value),
            () => this.cleanMetadata(main.value),
            () => this.collectGarbage(),
            () => this.checkPolicy(),
        ];
        for (const step of steps) {
            if (this.ports.signal?.aborted) return err('slide-template-cancelled');
            const r = await step();
            if (!r.ok) return r;
        }
        this.out.overrides.set(main.value, CT_PRESENTATION);
        const zip = new JSZip();
        zip.file('[Content_Types].xml', contentTypesXml(this.out));
        for (const [name, bytes] of this.out.files) if (name !== '[Content_Types].xml') zip.file(name, bytes);
        let bytes: Uint8Array;
        try { bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }); } catch { return err('slide-template-write-failed'); }
        if (bytes.length > MAX_OUTPUT_BYTES) return err('slide-template-too-large');
        const checked = await selfCheck(bytes, this.input, this.ports);
        return checked.ok ? ok(bytes) : checked;
    }

    /** The template's own slides, custom shows and sections go; masters, layouts and the rest stay. */
    private dropTemplateSlides(main: string): Result<void> {
        const rels = this.out.rels(main);
        if (!rels.ok) return rels;
        for (const r of rels.value.filter((x) => x.type === 'slide')) {
            const t = this.out.target(main, r);
            if (t) this.out.remove(t);
        }
        this.out.setRels(main, rels.value.filter((x) => x.type !== 'slide'));
        const root = this.out.xml(main);
        if (!root.ok || !root.value) return err('slide-template-unreadable');
        const pres = root.value;
        for (const el of [...find(pres, 'p:sldIdLst'), ...find(pres, 'p:custShowLst')]) {
            if (nameOf(el) === 'p:sldIdLst') while (el.firstChild) el.removeChild(el.firstChild);
            else el.parentNode?.removeChild(el);
        }
        for (const ext of find(pres, 'p:ext')) {
            if (ext.getAttribute('uri') === SECTION_LIST_URI || find(ext, 'p14:sectionLst').length > 0) ext.parentNode?.removeChild(ext);
        }
        this.out.setXml(main, pres);
        return ok(undefined);
    }

    private findNotesMaster(main: string): Result<void> {
        const rels = this.out.rels(main);
        if (!rels.ok) return rels;
        const r = rels.value.find((x) => x.type === 'notesMaster');
        this.notesMaster = r ? this.out.target(main, r) : null;
        return ok(undefined);
    }

    private freshPath(dir: string, base: string, ext: string): string {
        for (let n = 1; ; n++) {
            const p = `${dir}/${base}${n}.${ext}`;
            if (!this.out.files.has(p) && ![...this.partMap.values()].includes(p)) return p;
        }
    }

    private async importSlides(main: string, srcMain: string): Promise<Result<void>> {
        const srcRels = this.src.rels(srcMain);
        const srcRoot = this.src.xml(srcMain);
        if (!srcRels.ok || !srcRoot.ok || !srcRoot.value) return err('slide-template-write-failed');
        const byId = new Map(srcRels.value.map((r) => [r.id, r] as const));
        const order = find(srcRoot.value, 'p:sldId').map((el) => byId.get(el.getAttributeNS(R_NS, 'id') ?? el.getAttribute('r:id') ?? ''));
        const slidePaths = order.map((r) => (r ? this.src.target(srcMain, r) : null));
        if (slidePaths.length !== this.input.slides.length || slidePaths.some((p) => !p)) return err('slide-template-write-failed');
        const added: Rel[] = [];
        for (let i = 0; i < slidePaths.length; i++) {
            const dest = this.freshPath('ppt/slides', 'slide', 'xml');
            const r = await this.importSlide(slidePaths[i] as string, dest, this.input.slides[i]);
            if (!r.ok) return r;
            added.push(newRel(`rIdAio${i + 1}`, 'slide', relativeTarget(main, dest)));
        }
        const rels = this.out.rels(main);
        if (!rels.ok) return rels;
        let notesRel: Rel | null = null;
        if (this.newNotesMaster && this.notesMaster) {
            notesRel = newRel('rIdAioNotes', 'notesMaster', relativeTarget(main, this.notesMaster));
        }
        this.out.setRels(main, [...rels.value, ...added, ...(notesRel ? [notesRel] : [])]);
        const root = this.out.xml(main);
        if (!root.ok || !root.value) return err('slide-template-unreadable');
        const pres = root.value;
        const doc = pres.ownerDocument;
        const make = (name: string): Element => doc.createElementNS(P_NS, name);
        const firstOf = (names: string[]): Element | null => {
            for (const c of Array.from(pres.childNodes)) if (c.nodeType === 1 && names.includes(nameOf(c as Element))) return c as Element;
            return null;
        };
        let list = find(pres, 'p:sldIdLst')[0];
        if (!list) {
            list = make('p:sldIdLst');
            pres.insertBefore(list, firstOf(['p:sldSz', 'p:notesSz', 'p:smartTags', 'p:embeddedFontLst', 'p:custShowLst', 'p:photoAlbum', 'p:custDataLst', 'p:kinsoku', 'p:defaultTextStyle', 'p:modifyVerifier', 'p:extLst']));
        }
        added.forEach((r, i) => {
            const el = make('p:sldId');
            el.setAttribute('id', String(256 + i));
            el.setAttributeNS(R_NS, 'r:id', r.id);
            list.appendChild(el);
        });
        if (notesRel && find(pres, 'p:notesMasterIdLst').length === 0) {
            const lst = make('p:notesMasterIdLst');
            const id = make('p:notesMasterId');
            id.setAttributeNS(R_NS, 'r:id', notesRel.id);
            lst.appendChild(id);
            pres.insertBefore(lst, firstOf(['p:handoutMasterIdLst', 'p:sldIdLst']));
        }
        this.out.setXml(main, pres);
        return ok(undefined);
    }

    private async importSlide(srcPath: string, dest: string, slide: WriterSlide): Promise<Result<void>> {
        const layout = findLayout(this.input.inspection, slide.layoutPath);
        const layoutRoot = this.out.xml(slide.layoutPath);
        if (!layout || !layoutRoot.ok || !layoutRoot.value) return err('slide-template-write-failed');
        this.partMap.set(srcPath, dest);
        const xml = this.src.text(srcPath);
        if (xml === null) return err('slide-template-write-failed');
        const shapes: Array<{ spec: ShapeSpec; attrs: string }> = [];
        for (const spec of placeholderSpecs(layout, slide.slots, slide.binding)) {
            const attrs = phAttrs(layoutRoot.value, spec.key);
            if (attrs === null) return err('slide-template-write-failed');
            shapes.push({ spec, attrs });
        }
        const withShapes = insertPlaceholders(xml, shapes);
        if (!withShapes.ok) return withShapes;
        this.out.setText(dest, withShapes.value);
        this.out.overrides.set(dest, `${CT}presentationml.slide+xml`);
        return this.importRels(srcPath, dest, slide.layoutPath);
    }

    /** Re-targets every relationship of an imported part at its output part, importing what it needs. */
    private async importRels(srcPath: string, dest: string, layoutPath: string | null): Promise<Result<void>> {
        const rels = this.src.rels(srcPath);
        if (!rels.ok) return err('slide-template-write-failed');
        const outRels: Rel[] = [];
        for (const r of rels.value) {
            if (r.external) {
                if (r.type !== 'hyperlink') return err('slide-template-active-content');
                outRels.push(r);
                continue;
            }
            const srcTarget = this.src.target(srcPath, r);
            if (!srcTarget) return err('slide-template-write-failed');
            let target: string | null;
            if (r.type === 'slideLayout') target = layoutPath;
            else if (r.type === 'notesMaster') {
                const nm = await this.notesMasterFor(srcTarget);
                if (!nm.ok) return nm;
                target = nm.value;
            } else if (r.type === 'slide') target = this.partMap.get(srcTarget) ?? null;
            else if (r.type === 'hyperlink' || r.type === 'slideJump') target = this.partMap.get(srcTarget) ?? null;
            else if (IMPORTABLE.has(r.type)) {
                const p = await this.importPart(srcTarget, r.type);
                if (!p.ok) return p;
                target = p.value;
            } else return err('slide-template-write-failed');
            if (!target) return err('slide-template-write-failed');
            outRels.push({ ...r, target: relativeTarget(dest, target) });
        }
        this.out.setRels(dest, outRels);
        return ok(undefined);
    }

    private async notesMasterFor(srcTarget: string): Promise<Result<string>> {
        if (this.notesMaster) return ok(this.notesMaster);
        const p = await this.importPart(srcTarget, 'notesMaster');
        if (!p.ok) return p;
        this.notesMaster = p.value;
        this.newNotesMaster = true;
        return ok(p.value);
    }

    private async importPart(srcPath: string, relType: string): Promise<Result<string>> {
        const known = this.partMap.get(srcPath);
        if (known) return ok(known);
        if (++this.imported > MAX_IMPORTED_PARTS) return err('slide-template-too-large');
        const bytes = this.src.files.get(srcPath);
        if (!bytes) return err('slide-template-write-failed');
        const file = srcPath.split('/').pop() ?? 'part';
        const dot = file.lastIndexOf('.');
        const ext = dot > 0 ? file.slice(dot + 1) : 'bin';
        const dir = srcPath.split('/').slice(0, -1).join('/') || 'ppt';
        const base = `aio-${(dot > 0 ? file.slice(0, dot) : file).replace(/[^A-Za-z0-9_-]/g, '').replace(/\d+$/, '')}`;
        const dest = this.freshPath(dir, base, ext);
        this.partMap.set(srcPath, dest);
        const type = this.src.contentType(srcPath);
        if (!type || isMacroType(type)) return err('slide-template-active-content');
        if (relType === 'package') {
            const wb = await checkWorkbook(bytes, type, this.ports);
            if (!wb.ok) return wb;
            this.workbooks.add(dest);
        }
        this.out.files.set(dest, bytes);
        this.out.overrides.set(dest, type);
        const r = await this.importRels(srcPath, dest, null);
        return r.ok ? ok(dest) : r;
    }

    /** Template thumbnail and custom XML go, only sensitivity-label properties stay, counts and title are set. */
    private cleanMetadata(main: string): Result<void> {
        const root = this.out.rels('');
        if (!root.ok) return root;
        const drop = new Set<string>();
        for (const r of root.value) {
            const t = this.out.target('', r);
            if (t && (r.type === 'thumbnail' || /\/thumbnail$/.test(r.type))) drop.add(t);
        }
        for (const name of this.out.files.keys()) if (/^customXml\//.test(name)) drop.add(name);
        const custom = root.value.find((r) => r.type === 'custom-properties');
        const customPath = custom ? this.out.target('', custom) : null;
        if (customPath) {
            const kept = this.keepLabelProperties(customPath);
            if (!kept.ok) return kept;
            if (!kept.value) drop.add(customPath);
        }
        for (const p of drop) this.out.remove(p);
        const removed = this.dropRelsTo(drop);
        if (!removed.ok) return removed;
        const core = root.value.find((r) => r.type === 'core-properties');
        const corePath = core ? this.out.target('', core) : null;
        if (corePath) {
            const t = this.out.text(corePath);
            if (t !== null) this.out.setText(corePath, coreXml(t, this.input.title));
        }
        const app = root.value.find((r) => r.type === 'extended-properties');
        const appPath = app ? this.out.target('', app) : null;
        if (appPath) {
            const t = this.out.text(appPath);
            if (t !== null) this.out.setText(appPath, appXml(t, this.input.slides.length));
        }
        void main;
        return ok(undefined);
    }

    /** True when label properties remain; false when the part should go. */
    private keepLabelProperties(path: string): Result<boolean> {
        const root = this.out.xml(path);
        if (!root.ok) return root;
        if (!root.value) return ok(false);
        let kept = 0;
        for (const prop of find(root.value, 'property')) {
            if (/^MSIP_Label_/.test(prop.getAttribute('name') ?? '')) kept++;
            else prop.parentNode?.removeChild(prop);
        }
        if (kept > 0) this.out.setXml(path, root.value);
        return ok(kept > 0);
    }

    /** Every relationship targeting a removed part goes, with inline custom-data references to it (final gate C2). */
    private dropRelsTo(removed: ReadonlySet<string>): Result<void> {
        if (removed.size === 0) return ok(undefined);
        const owners = ['', ...[...this.out.files.keys()].filter((n) => !/\.rels$/.test(n))];
        for (const owner of owners) {
            if (!this.out.files.has(relsPathOf(owner))) continue;
            const rels = this.out.rels(owner);
            if (!rels.ok) return rels;
            const gone = rels.value.filter((r) => !r.external && removed.has(this.out.target(owner, r) ?? ''));
            if (gone.length === 0) continue;
            this.out.setRels(owner, rels.value.filter((r) => !gone.includes(r)));
            if (owner === '' || !/\.xml$/i.test(owner)) continue;
            const ids = new Set(gone.map((r) => r.id));
            const root = this.out.xml(owner);
            if (!root.ok || !root.value) continue;
            let changed = false;
            for (const el of find(root.value, ['p:custData', 'p:tags'])) {
                if (ids.has(el.getAttributeNS(R_NS, 'id') ?? el.getAttribute('r:id') ?? '')) { el.parentNode?.removeChild(el); changed = true; }
            }
            for (const lst of find(root.value, 'p:custDataLst')) if (lst.childNodes.length === 0 || !Array.from(lst.childNodes).some((c) => c.nodeType === 1)) { lst.parentNode?.removeChild(lst); changed = true; }
            if (changed) this.out.setXml(owner, root.value);
        }
        return ok(undefined);
    }

    /** Removes every part not reachable from the package root. */
    private collectGarbage(): Result<void> {
        const reach = reachable(this.out);
        if (!reach.ok) return reach;
        for (const name of [...this.out.files.keys()]) {
            if (name === '[Content_Types].xml' || name.endsWith('.rels')) continue;
            if (!reach.value.has(name)) this.out.remove(name);
        }
        for (const name of [...this.out.files.keys()]) {
            if (!name.endsWith('.rels') || name === '_rels/.rels') continue;
            const owner = name.replace(/_rels\/([^/]*)\.rels$/, '$1');
            if (!this.out.files.has(owner)) this.out.files.delete(name);
        }
        return ok(undefined);
    }

    /** D12 on the final graph: no active content, no outside link but hyperlinks, only checked chart workbooks. */
    private checkPolicy(): Result<void> {
        for (const t of [...this.out.overrides.values(), ...this.out.defaults.values()]) if (isMacroType(t)) return err('slide-template-macro');
        for (const name of this.out.files.keys()) if (/vbaProject/i.test(name)) return err('slide-template-active-content');
        const owners = ['', ...[...this.out.files.keys()].filter((n) => !n.endsWith('.rels'))];
        for (const owner of owners) {
            const rels = this.out.rels(owner);
            if (!rels.ok) return rels;
            for (const r of rels.value) {
                if (r.external) { if (r.type !== 'hyperlink') return err('slide-template-active-content'); continue; }
                if (ACTIVE.has(r.type) && !(r.type === 'package' && this.workbooks.has(this.out.target(owner, r) ?? ''))) return err('slide-template-active-content');
            }
        }
        return ok(undefined);
    }
}

function reachable(pkg: Pkg): Result<Set<string>> {
    const seen = new Set<string>();
    const queue = [''];
    while (queue.length > 0) {
        const part = queue.shift() as string;
        const rels = pkg.rels(part);
        if (!rels.ok) return rels;
        for (const r of rels.value) {
            if (r.external) continue;
            const t = pkg.target(part, r);
            if (t && !seen.has(t) && pkg.files.has(t)) { seen.add(t); queue.push(t); }
        }
    }
    return ok(seen);
}

async function checkWorkbook(bytes: Uint8Array, type: string, ports: WriterPorts): Promise<Result<void>> {
    if (type !== CT_WORKBOOK && type !== CT_WORKBOOK_MAIN) return err('slide-template-active-content');
    const zip = await BoundedZip.open(bytes, ports.zipLimits ?? ZIP_LIMITS, ports.signal);
    if (!zip.ok) return err('slide-template-active-content');
    if (zip.value.names().some((n) => /vbaProject/i.test(n))) return err('slide-template-active-content');
    const ct = await zip.value.xml('[Content_Types].xml');
    if (!ct.ok || !ct.value) return err('slide-template-active-content');
    const root = parseXml(ports.parseXml, ct.value);
    if (!root.ok) return err('slide-template-active-content');
    const types = find(root.value, ['Default', 'Override']).map((e) => e.getAttribute('ContentType') ?? '');
    if (types.some(isMacroType) || !types.includes(CT_WORKBOOK_MAIN)) return err('slide-template-active-content');
    return ok(undefined);
}

function setTag(xml: string, tag: string, value: string): string {
    const re = new RegExp(`<${tag}(\\s[^>]*)?(/>|>[\\s\\S]*?</${tag}>)`);
    // A function replacer: a value with '$' is text, never a replacement pattern ('$2bn' must not insert a capture group).
    const element = value === '' ? `<${tag}/>` : `<${tag}>${escapeXml(value)}</${tag}>`;
    return re.test(xml) ? xml.replace(re, () => element) : xml;
}

function coreXml(xml: string, title: string): string {
    let out = setTag(xml, 'dc:title', title);
    for (const tag of ['dc:creator', 'cp:lastModifiedBy', 'dc:description', 'dc:subject', 'cp:keywords']) out = setTag(out, tag, '');
    if (!/<dc:title[\s>/]/.test(out) && title) out = out.replace(/<\/cp:coreProperties>/, () => `<dc:title>${escapeXml(title)}</dc:title></cp:coreProperties>`);
    return out;
}

function appXml(xml: string, slides: number): string {
    let out = xml.replace(/<HeadingPairs>[\s\S]*?<\/HeadingPairs>/, '').replace(/<TitlesOfParts>[\s\S]*?<\/TitlesOfParts>/, '');
    out = setTag(out, 'Slides', String(slides));
    out = setTag(out, 'Notes', String(slides));
    out = setTag(out, 'HiddenSlides', '0');
    return out;
}

/** Checks the written bytes (plan §2 self-check). */
export async function selfCheck(bytes: Uint8Array, input: WriteInput, ports: WriterPorts): Promise<Result<void>> {
    const fail = (why: string): Result<void> => { void why; return err('slide-template-write-failed'); };
    let zip: JSZip;
    try { zip = await JSZip.loadAsync(bytes); } catch { return fail('reopen'); }
    const pkg = new Pkg(ports);
    for (const name of Object.keys(zip.files)) {
        if (name.endsWith('/')) continue;
        const f = zip.file(name);
        if (f) pkg.files.set(name, await f.async('uint8array'));
    }
    const ct = pkg.xml('[Content_Types].xml');
    if (!ct.ok || !ct.value) return fail('content types');
    readContentTypes(ct.value, pkg);
    for (const name of pkg.files.keys()) if (name !== '[Content_Types].xml' && !pkg.contentType(name)) return fail(`no content type ${name}`);
    const main = mainPart(pkg);
    if (!main.ok) return fail('main');
    for (const owner of ['', ...[...pkg.files.keys()].filter((n) => !n.endsWith('.rels'))]) {
        const rels = pkg.rels(owner);
        if (!rels.ok) return fail('rels');
        for (const r of rels.value) {
            if (r.external) continue;
            const t = pkg.target(owner, r);
            if (!t || !pkg.files.has(t)) return fail(`dangling ${owner} ${r.target}`);
            const need = REQUIRED_TYPE[r.type];
            if (need && !need.test(pkg.contentType(t) ?? '')) return fail(`type ${t}`);
        }
    }
    const presRels = pkg.rels(main.value);
    const pres = pkg.xml(main.value);
    if (!presRels.ok || !pres.ok || !pres.value) return fail('presentation');
    const byId = new Map(presRels.value.map((r) => [r.id, r] as const));
    const slides = find(pres.value, 'p:sldId').map((el) => {
        const r = byId.get(el.getAttributeNS(R_NS, 'id') ?? el.getAttribute('r:id') ?? '');
        return r ? pkg.target(main.value, r) : null;
    });
    if (slides.length !== input.slides.length) return fail('count');
    for (let i = 0; i < slides.length; i++) {
        const path = slides[i];
        if (!path) return fail('slide');
        const rels = pkg.rels(path);
        if (!rels.ok) return fail('slide rels');
        const layoutRel = rels.value.filter((r) => r.type === 'slideLayout');
        if (layoutRel.length !== 1 || pkg.target(path, layoutRel[0]) !== input.slides[i].layoutPath) return fail('layout');
        for (const nr of rels.value.filter((r) => r.type === 'notesSlide')) {
            const notes = pkg.target(path, nr) as string;
            const back = pkg.rels(notes);
            if (!back.ok || back.value.filter((r) => r.type === 'slide').some((r) => pkg.target(notes, r) !== path)) return fail('notes backlink');
        }
        const xml = pkg.text(path) ?? '';
        const ids = [...xml.matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g)].map((m) => m[1]);
        if (new Set(ids).size !== ids.length) return fail('ids');
        const layout = findLayout(input.inspection, input.slides[i].layoutPath);
        const keys = new Set(layout?.placeholders.map((p) => p.key) ?? []);
        const root = pkg.xml(path);
        if (!root.ok || !root.value) return fail('slide xml');
        for (const ph of find(root.value, 'p:ph')) {
            if (!keys.has(`${ph.getAttribute('type') ?? 'obj'}:${ph.getAttribute('idx') ?? '-'}`)) return fail('ph');
        }
    }
    return ok(undefined);
}

/** Writes `generated` (pptxgenjs, one slide per `slides` entry) into `template`. Never throws. */
export async function writeTemplatePackage(input: WriteInput, ports: WriterPorts): Promise<Result<Uint8Array>> {
    try {
        return await new Writer(input, ports).run();
    } catch {
        return err('slide-template-write-failed');
    }
}
