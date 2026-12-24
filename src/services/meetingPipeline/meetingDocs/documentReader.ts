/**
 * PowerPoint, Word and PDF into numbered places, keeping what the program shows: slide order and numbers, hidden slides, tables,
 * stored chart values, diagram texts, notes and the places of pictures. A file whose order cannot be read is refused: a wrong
 * slide number is worse than none. Nothing here throws past `Result`.
 */
import { err, ok, type Result } from '../../../core/result';
import type { PdfHandle } from '../../pdf/pdfPageRenderer';
import { BoundedZip, isOldOffice, ZIP_LIMITS, type ZipLimits } from './boundedZip';
import type { DocumentKind, Part, PartKind, PictureData, Place, ReadCounts, ReadDocument, ReadOptions } from './documentTypes';
import { child, children, cleanText, find, findOne, nameOf, paragraphs, parseXml, relAttr, relations, relsPathOf, targetPath, type Relation, type XmlParse } from './ooxml';
import { chartText } from './ooxmlCharts';
import { MAX_PICTURE_PIXELS, pictureSize } from './documentPictures';
import { PICTURE_EXTENSIONS } from './documentSources';
import { planPieces } from './picturePieces';
import { readWorkbook } from './sheetReader';
import { readText, TEXT_EXTENSIONS, type TextSection } from './textReader';
import { choosePictures, MAX_PICTURES_PER_RUN, MIN_DOC_HEIGHT_PX, MIN_DOC_WIDTH_PX, type PictureCandidate } from './pictureChoice';

export const MAX_PLACES = 500;
export const MAX_PLACE_CHARS = 4_000;
export const MAX_PART_CHARS = 600;
const SECTION_CHARS = 3_000;
const MAX_STYLE_CHAIN = 10;
/** A picture placed by its layout has no size of its own; such a picture is usually large. */
const INHERITED_SHARE = 0.25;
const EMU_PER_PX = 9525;

export const PDF_LIMITS = { maxChars: 2_000_000, pageMs: 20_000, fileMs: 120_000, scanTextChars: 40 };

export interface ReaderPorts {
    parseXml: XmlParse;
    /** Opens a PDF from bytes; the reader disposes the handle. */
    openPdf(bytes: Uint8Array): Promise<Result<PdfHandle>>;
    zipLimits?: ZipLimits;
    pdfLimits?: typeof PDF_LIMITS;
}

export function documentKindOf(name: string): DocumentKind | null {
    const ext = name.split('.').pop()?.toLowerCase();
    if (ext !== undefined && PICTURE_EXTENSIONS.includes(ext)) return 'image';
    if (ext !== undefined && TEXT_EXTENSIONS.includes(ext)) return 'text';
    return ext === 'pptx' || ext === 'docx' || ext === 'pdf' || ext === 'xlsx' ? ext : null;
}

/** The format the bytes are in, whatever the file is called. */
function pictureFormat(bytes: Uint8Array): 'png' | 'jpg' | 'webp' | null {
    const at = (from: number, s: string): boolean => [...s].every((c, i) => bytes[from + i] === c.charCodeAt(0));
    if (bytes[0] === 0x89 && at(1, 'PNG')) return 'png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpg';
    return at(0, 'RIFF') && at(8, 'WEBP') ? 'webp' : null;
}

/** A picture is one place with one picture part. */
function readPicture(bytes: Uint8Array): Result<ReadDocument> {
    const ext = pictureFormat(bytes);
    const size = ext === null ? null : pictureSize(bytes);
    if (ext === null || !size || size.width < 1 || size.height < 1) return err('meeting-docs-picture-unreadable');
    if (size.width * size.height > MAX_PICTURE_PIXELS || planPieces(size.width, size.height) === null) return err('meeting-docs-picture-too-large');
    return ok({
        kind: 'image',
        places: [{ n: 1, title: '', parts: [{ kind: 'picture', text: '', picture: 'P1' }] }],
        pictures: [{ id: 'P1', place: 1, ext, bytes, screenshot: true }],
        counts: { ...emptyCounts(), total: 1 },
        hasNotes: false,
    });
}

export async function readDocument(name: string, bytes: Uint8Array, options: ReadOptions, ports: ReaderPorts): Promise<Result<ReadDocument>> {
    const ext = name.split('.').pop()?.toLowerCase();
    if (ext === 'ppt' || ext === 'doc' || ext === 'xls' || isOldOffice(bytes)) return err('meeting-docs-protected-file');
    const kind = documentKindOf(name);
    if (!kind) return err('meeting-docs-unreadable');
    if (bytes.length > (ports.zipLimits ?? ZIP_LIMITS).maxFileBytes) return err('meeting-docs-too-large');
    if (kind === 'image') return readPicture(bytes);
    if (kind === 'text') return readText(name, bytes, textDocument);
    if (kind === 'xlsx') return readWorkbook(bytes, options.signal, ports.zipLimits ?? ZIP_LIMITS);
    try {
        const read = kind === 'pdf' ? await readPdf(bytes, options, ports) : await readOffice(kind, bytes, options, ports);
        if (!read.ok) return read;
        if (options.signal?.aborted) return err('meeting-docs-cancelled');
        const d = read.value;
        const readable = d.places.some((p) => p.parts.length > 0);
        return readable ? read : err('meeting-docs-no-text');
    } catch {
        return err('meeting-docs-unreadable');
    }
}

// ---- shared -----------------------------------------------------------------------------------------------------------------

interface Draft {
    places: Place[];
    candidates: Array<PictureCandidate & { part: Part; order: number }>;
    counts: ReadCounts;
}

const emptyCounts = (): ReadCounts => ({ total: 0, empty: 0, hidden: 0, shortened: 0, charts: 0, diagrams: 0, unread: 0 });

/** A long text as several parts, cut at sentence ends (else at a space). */
export function splitLong(text: string, max = MAX_PART_CHARS): string[] {
    const out: string[] = [];
    let rest = text;
    while (rest.length > max) {
        const head = rest.slice(0, max + 1);
        const sentence = /^[\s\S]*[.!?。！？](?=\s)/.exec(head)?.[0] ?? '';
        const space = Math.max(head.lastIndexOf(' '), head.lastIndexOf('\n'));
        const at = sentence.length > max / 3 ? sentence.length : space > max / 3 ? space : max;
        out.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
    }
    if (rest !== '') out.push(rest);
    return out;
}

/** Splits long parts and keeps at most {@link MAX_PLACE_CHARS} of text in a place. */
function capPlace(place: Place, counts: ReadCounts): void {
    const out: Part[] = [];
    let used = 0;
    let cut = false;
    for (const part of place.parts) {
        if (part.picture !== undefined) { out.push(part); continue; }
        for (const text of splitLong(part.text)) {
            if (used + text.length > MAX_PLACE_CHARS) { cut = true; break; }
            used += text.length;
            out.push({ ...part, text });
        }
    }
    place.parts = out;
    if (cut) counts.shortened++;
}

/** A text file's parts, capped as every other document's; what did not fit is counted. */
function textDocument(sections: readonly TextSection[]): ReadDocument {
    const counts: ReadCounts = { ...emptyCounts(), total: sections.length, unread: Math.max(0, sections.length - MAX_PLACES) };
    const places = sections.slice(0, MAX_PLACES).map((s, i): Place => ({ n: i + 1, title: s.title.slice(0, MAX_PART_CHARS), parts: s.text === '' ? [] : [{ kind: 'text', text: s.text }] }));
    for (const p of places) capPlace(p, counts);
    return { kind: 'text', places, pictures: [], counts, hasNotes: false };
}

/** Chooses the pictures, loads their bytes and removes the parts of the others. */
async function takePictures(draft: Draft, load: (c: PictureCandidate) => Promise<Uint8Array | null>, signal?: AbortSignal): Promise<PictureData[]> {
    for (const c of draft.candidates) c.textChars = draft.places[c.order].parts.reduce((n, p) => n + p.text.length, 0);
    const choice = choosePictures(draft.candidates, MAX_PICTURES_PER_RUN);
    draft.counts.unread += choice.unread;
    const chosen = new Set(choice.chosen as Draft['candidates']);
    const out: PictureData[] = [];
    const kept = new Set<Part>();
    for (const c of draft.candidates) {
        if (!chosen.has(c) || signal?.aborted) continue;
        const bytes = await load(c);
        if (!bytes || bytes.length === 0) { draft.counts.unread++; continue; }
        const id = `P${out.length + 1}`;
        c.part.picture = id;
        kept.add(c.part);
        out.push({ id, place: c.place, ext: c.ext, bytes });
    }
    for (const c of draft.candidates) {
        if (!kept.has(c.part)) draft.places[c.order].parts = draft.places[c.order].parts.filter((p) => p !== c.part);
    }
    return out;
}

function finish(kind: DocumentKind, draft: Draft, pictures: PictureData[], hasNotes: boolean): ReadDocument {
    for (const p of draft.places) capPlace(p, draft.counts);
    draft.counts.empty = draft.places.filter((p) => p.parts.length === 0).length;
    return { kind, places: draft.places, pictures, counts: draft.counts, hasNotes };
}

function addPicture(draft: Draft, place: Place, source: string, share: number): void {
    const part: Part = { kind: 'picture', text: '' };
    place.parts.push(part);
    draft.candidates.push({ source, place: place.n, ext: source.split('.').pop()?.toLowerCase() ?? '', share, textChars: 0, part, order: draft.places.length - 1 });
}

const add = (place: Place, kind: PartKind, text: string): void => { if (text !== '') place.parts.push({ kind, text }); };

// ---- PowerPoint and Word ----------------------------------------------------------------------------------------------------

interface Package {
    zip: BoundedZip;
    parse: XmlParse;
}

/** A part of the archive as XML; null when it is not there. */
async function part(pkg: Package, path: string): Promise<Result<Element | null>> {
    const text = await pkg.zip.xml(path);
    if (!text.ok) return err(text.error);
    if (text.value === null) return ok(null);
    const root = parseXml(pkg.parse, text.value);
    return root.ok ? ok(root.value) : err(root.error);
}

async function relsOf(pkg: Package, path: string): Promise<Result<Map<string, Relation>>> {
    const root = await part(pkg, relsPathOf(path));
    return root.ok ? ok(relations(root.value)) : err(root.error);
}

/** The text of one stored chart, or a count of what could not be read. */
async function readChart(pkg: Package, path: string | null, place: Place, draft: Draft): Promise<Result<void>> {
    if (path === null) { draft.counts.unread++; return ok(undefined); }
    const root = await part(pkg, path);
    if (!root.ok) return err(root.error);
    const text = root.value ? chartText(root.value) : null;
    if (text === null) draft.counts.unread++;
    else { draft.counts.charts++; add(place, 'chart', text); }
    return ok(undefined);
}

async function readDiagram(pkg: Package, path: string | null, place: Place, draft: Draft): Promise<Result<void>> {
    const root = path === null ? ok<Element | null>(null) : await part(pkg, path);
    if (!root.ok) return err(root.error);
    const texts = root.value ? find(root.value, 'dgm:pt').map((pt) => paragraphs(pt, 'a:p').join('\n')).filter((t) => t !== '') : [];
    if (texts.length === 0) { draft.counts.unread++; return ok(undefined); }
    draft.counts.diagrams++;
    for (const t of texts) add(place, 'diagram', t);
    return ok(undefined);
}

async function readOffice(kind: 'pptx' | 'docx', bytes: Uint8Array, options: ReadOptions, ports: ReaderPorts): Promise<Result<ReadDocument>> {
    const zip = await BoundedZip.open(bytes, ports.zipLimits ?? ZIP_LIMITS, options.signal);
    if (!zip.ok) return err(zip.error);
    const pkg: Package = { zip: zip.value, parse: ports.parseXml };
    return kind === 'pptx' ? readSlides(pkg, options) : readWord(pkg, options);
}

// ---- PowerPoint -------------------------------------------------------------------------------------------------------------

const PRESENTATION = 'ppt/presentation.xml';
const SKIP_PLACEHOLDERS = new Set(['sldNum', 'dt', 'ftr', 'hdr']);

async function readSlides(pkg: Package, options: ReadOptions): Promise<Result<ReadDocument>> {
    if (!pkg.zip.has(PRESENTATION)) return err('meeting-docs-protected-file');
    const pres = await part(pkg, PRESENTATION);
    if (!pres.ok) return err(pres.error);
    const rels = await relsOf(pkg, PRESENTATION);
    if (!rels.ok) return err(rels.error);
    const ids = pres.value ? find(pres.value, 'p:sldId') : [];
    if (ids.length === 0) return err('meeting-docs-unreadable');
    if (ids.length > MAX_PLACES) return err('meeting-docs-too-large');
    const size = pres.value ? findOne(pres.value, 'p:sldSz') : undefined;
    const slideArea = Number(size?.getAttribute('cx')) * Number(size?.getAttribute('cy'));

    const draft: Draft = { places: [], candidates: [], counts: emptyCounts() };
    draft.counts.total = ids.length;
    let hasNotes = false;
    for (const [i, id] of ids.entries()) {
        if (options.signal?.aborted) return err('meeting-docs-cancelled');
        const path = targetPath(PRESENTATION, rels.value.get(relAttr(id, 'id')));
        const slide = path === null ? ok<Element | null>(null) : await part(pkg, path);
        if (!slide.ok) return err(slide.error);
        if (path === null || slide.value === null) return err('meeting-docs-unreadable');
        const own = await relsOf(pkg, path);
        if (!own.ok) return err(own.error);
        const notes = [...own.value.values()].find((r) => r.type === 'notesSlide');
        const hidden = slide.value.getAttribute('show') === '0' || slide.value.getAttribute('show') === 'false';
        if (hidden) draft.counts.hidden++;
        if (notes) hasNotes = true;
        if (hidden && !options.hidden) continue;
        const place: Place = { n: i + 1, title: '', parts: [], ...(hidden ? { hidden: true as const } : {}) };
        draft.places.push(place);
        const tree = findOne(slide.value, 'p:spTree');
        const walked = tree ? await readShapes(pkg, path, own.value, tree, place, draft, slideArea) : ok(undefined);
        if (!walked.ok) return err(walked.error);
        if (notes && options.notes) {
            const root = targetPath(path, notes);
            const xml = root === null ? ok<Element | null>(null) : await part(pkg, root);
            if (!xml.ok) return err(xml.error);
            // Only the notes themselves: the notes page also holds the slide picture and its number.
            const body = xml.value ? find(xml.value, 'p:sp').filter((sp) => findOne(sp, 'p:ph')?.getAttribute('type') === 'body') : [];
            add(place, 'notes', body.flatMap((sp) => paragraphs(sp, 'a:p')).join('\n'));
        }
    }
    const pictures = await takePictures(draft, async (c) => {
        const got = await pkg.zip.picture(c.source);
        return got.ok ? got.value : null;
    }, options.signal);
    return ok(finish('pptx', draft, pictures, hasNotes));
}

/** The shapes of a slide in the order of the shape tree; groups are walked, without recursion. */
async function readShapes(pkg: Package, path: string, rels: Map<string, Relation>, tree: Element, place: Place, draft: Draft, slideArea: number): Promise<Result<void>> {
    const queue: Element[] = children(tree);
    while (queue.length > 0) {
        const el = queue.shift() as Element;
        const name = nameOf(el);
        if (name === 'p:grpSp') queue.unshift(...children(el));
        else if (name === 'mc:AlternateContent') { const c = child(el, 'mc:Choice'); if (c) queue.unshift(...children(c)); }
        else if (name === 'p:sp') {
            const type = findOne(el, 'p:ph')?.getAttribute('type') ?? '';
            const body = child(el, 'p:txBody');
            if (!body || SKIP_PLACEHOLDERS.has(type)) continue;
            const text = paragraphs(body, 'a:p').join('\n');
            if (text === '') continue;
            const isTitle = (type === 'title' || type === 'ctrTitle') && place.title === '';
            if (isTitle) place.title = text.replace(/\n/g, ' ');
            place.parts.push({ kind: 'text', text, ...(isTitle ? { isTitle: true as const } : {}) });
        } else if (name === 'p:graphicFrame') {
            for (const table of find(el, 'a:tbl')) {
                for (const row of find(table, 'a:tr')) {
                    const cells = find(row, 'a:tc').map((c) => paragraphs(c, 'a:p').join(' '));
                    if (cells.some((c) => c !== '')) add(place, 'table', cells.join(' | '));
                }
            }
            for (const c of find(el, 'c:chart')) {
                const r = await readChart(pkg, targetPath(path, rels.get(relAttr(c, 'id'))), place, draft);
                if (!r.ok) return r;
            }
            // Charts of the newer kinds are stored in another way and are not read.
            draft.counts.unread += find(el, 'cx:chart').length;
            for (const d of find(el, 'dgm:relIds')) {
                const r = await readDiagram(pkg, targetPath(path, rels.get(relAttr(d, 'dm'))), place, draft);
                if (!r.ok) return r;
            }
        } else if (name === 'p:pic') {
            // A video or sound has a poster picture; it is not content.
            if (find(el, ['a:videoFile', 'a:audioFile']).length > 0) continue;
            const blip = findOne(el, 'a:blip');
            const source = targetPath(path, rels.get(blip ? relAttr(blip, 'embed') : ''));
            if (source === null || !pkg.zip.has(source)) continue;
            const xfrm = findOne(el, 'a:xfrm');
            const ext = xfrm ? child(xfrm, 'a:ext') : undefined;
            const area = Number(ext?.getAttribute('cx')) * Number(ext?.getAttribute('cy'));
            addPicture(draft, place, source, ext && slideArea > 0 ? area / slideArea : INHERITED_SHARE);
        }
    }
    return ok(undefined);
}

// ---- Word -------------------------------------------------------------------------------------------------------------------

const DOCUMENT = 'word/document.xml';
/** Tracked deletions and the old place of moved text. */
const REMOVED = ['w:del', 'w:moveFrom'];

/** Whether a paragraph style is a heading: it, or a style it is based on, has an outline level or a heading's name. */
export function headingStyles(styles: Element | null): (id: string) => boolean {
    const byId = new Map<string, { basedOn: string; heading: boolean }>();
    for (const s of styles ? find(styles, 'w:style') : []) {
        const id = s.getAttribute('w:styleId') ?? '';
        const name = child(s, 'w:name')?.getAttribute('w:val') ?? '';
        const level = findOne(s, 'w:outlineLvl')?.getAttribute('w:val');
        byId.set(id, {
            basedOn: child(s, 'w:basedOn')?.getAttribute('w:val') ?? '',
            heading: (level !== undefined && level !== null && Number(level) < 9) || /^heading ?[1-9]$/i.test(name),
        });
    }
    return (start: string): boolean => {
        const visited = new Set<string>();
        for (let id = start; id !== '' && !visited.has(id) && visited.size < MAX_STYLE_CHAIN; id = byId.get(id)?.basedOn ?? '') {
            visited.add(id);
            const style = byId.get(id);
            if (style?.heading || (!style && /^heading ?[1-9]$/i.test(id))) return true;
        }
        return false;
    };
}

interface WordBlock {
    el: Element;
    heading: string | null;
}

async function readWord(pkg: Package, options: ReadOptions): Promise<Result<ReadDocument>> {
    if (!pkg.zip.has(DOCUMENT)) return err('meeting-docs-protected-file');
    const doc = await part(pkg, DOCUMENT);
    if (!doc.ok) return err(doc.error);
    const rels = await relsOf(pkg, DOCUMENT);
    if (!rels.ok) return err(rels.error);
    const styles = await part(pkg, 'word/styles.xml');
    if (!styles.ok) return err(styles.error);
    const body = doc.value ? findOne(doc.value, 'w:body') : undefined;
    if (!body) return err('meeting-docs-unreadable');
    const isHeading = headingStyles(styles.value);

    // Content controls and tracked insertions wrap ordinary blocks.
    const blocks: WordBlock[] = find(body, ['w:p', 'w:tbl'], REMOVED).map((el) => {
        if (nameOf(el) !== 'w:p') return { el, heading: null };
        const props = child(el, 'w:pPr');
        const own = props ? child(props, 'w:outlineLvl') : undefined;
        const style = (props ? child(props, 'w:pStyle')?.getAttribute('w:val') : null) ?? '';
        const isHead = (own !== undefined && Number(own.getAttribute('w:val')) < 9) || isHeading(style);
        const text = isHead ? wordText(el).replace(/\n/g, ' ') : '';
        return { el, heading: isHead && text !== '' ? text : null };
    });
    const headed = blocks.some((b) => b.heading !== null);

    const draft: Draft = { places: [], candidates: [], counts: emptyCounts() };
    let place: Place | null = null;
    let chars = 0;
    const open = (title: string): Place => {
        const next: Place = { n: draft.places.length + 1, title, parts: [] };
        draft.places.push(next);
        chars = 0;
        return next;
    };
    for (const block of blocks) {
        if (options.signal?.aborted) return err('meeting-docs-cancelled');
        if (block.heading !== null) place = open(block.heading);
        else if (!place || (!headed && chars >= SECTION_CHARS)) place = open('');
        const before = place.parts.length;
        if (block.heading !== null) {
            place.parts.push({ kind: 'text', text: block.heading, isTitle: true });
        } else if (nameOf(block.el) === 'w:tbl') {
            for (const row of find(block.el, 'w:tr', REMOVED)) {
                const cells = find(row, 'w:tc', REMOVED).map((c) => paragraphs(c, 'w:p').join(' '));
                if (cells.some((c) => c !== '')) add(place, 'table', cells.join(' | '));
            }
        } else {
            add(place, 'text', wordText(block.el));
        }
        const extra = await readDrawings(pkg, rels.value, block.el, place, draft);
        if (!extra.ok) return err(extra.error);
        chars += place.parts.slice(before).reduce((n, p) => n + p.text.length, 0);
        if (draft.places.length > MAX_PLACES) return err('meeting-docs-too-large');
    }
    draft.counts.total = draft.places.length;
    const pictures = await takePictures(draft, async (c) => {
        const got = await pkg.zip.picture(c.source);
        return got.ok ? got.value : null;
    }, options.signal);
    const read = finish('docx', draft, pictures, false);
    return ok(headed ? read : { ...read, unnamedSections: true });
}

/** The text of one paragraph, including text boxes in it. */
function wordText(p: Element): string {
    let line = '';
    for (const el of find(p, ['w:t', 'w:tab', 'w:br', 'w:cr', 'w:p'], ['w:del', 'w:moveFrom'])) {
        const name = nameOf(el);
        if (name === 'w:t') line += el.textContent ?? '';
        else if (name === 'w:tab') line += ' ';
        else if (name === 'w:p') line += `\n${wordText(el)}\n`;
        else line += '\n';
    }
    return cleanText(line);
}

async function readDrawings(pkg: Package, rels: Map<string, Relation>, block: Element, place: Place, draft: Draft): Promise<Result<void>> {
    for (const d of find(block, 'w:drawing', ['w:del', 'w:moveFrom'])) {
        for (const c of find(d, 'c:chart')) {
            const r = await readChart(pkg, targetPath(DOCUMENT, rels.get(relAttr(c, 'id'))), place, draft);
            if (!r.ok) return r;
        }
        draft.counts.unread += find(d, 'cx:chart').length;
        for (const dgm of find(d, 'dgm:relIds')) {
            const r = await readDiagram(pkg, targetPath(DOCUMENT, rels.get(relAttr(dgm, 'dm'))), place, draft);
            if (!r.ok) return r;
        }
        const extent = findOne(d, 'wp:extent');
        const large = Number(extent?.getAttribute('cx')) / EMU_PER_PX >= MIN_DOC_WIDTH_PX && Number(extent?.getAttribute('cy')) / EMU_PER_PX >= MIN_DOC_HEIGHT_PX;
        for (const blip of find(d, 'a:blip')) {
            const source = targetPath(DOCUMENT, rels.get(relAttr(blip, 'embed')));
            if (source !== null && pkg.zip.has(source)) addPicture(draft, place, source, large ? 1 : 0);
        }
    }
    return ok(undefined);
}

// ---- PDF --------------------------------------------------------------------------------------------------------------------

/** The value, or null when it takes longer than `ms` or fails. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
    let timer: number | undefined;
    const late = new Promise<null>((resolve) => { timer = window.setTimeout(() => resolve(null), ms); });
    try { return await Promise.race([work, late]); } catch { return null; } finally { window.clearTimeout(timer); }
}

const PAGE_PREFIX = 'data:image/jpeg;base64,';

function fromDataUrl(url: string): Uint8Array | null {
    if (!url.startsWith(PAGE_PREFIX)) return null;
    const raw = atob(url.slice(PAGE_PREFIX.length));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function readPdf(bytes: Uint8Array, options: ReadOptions, ports: ReaderPorts): Promise<Result<ReadDocument>> {
    const limits = ports.pdfLimits ?? PDF_LIMITS;
    const started = Date.now();
    const left = (): number => limits.fileMs - (Date.now() - started);
    // pdf.js takes the buffer over, so it gets its own copy.
    const opening = ports.openPdf(bytes.slice());
    const opened = await within(opening, limits.fileMs);
    if (opened === null) {
        // A document that opens after all is closed at once.
        void opening.then((late) => { if (late.ok) late.value.dispose(); }, () => {});
        return err('meeting-docs-unreadable');
    }
    if (!opened.ok) return err(opened.error === 'encrypted' ? 'meeting-docs-protected-file' : 'meeting-docs-unreadable');
    const pdf = opened.value;
    try {
        if (pdf.numPages > MAX_PLACES) return err('meeting-docs-too-large');
        const draft: Draft = { places: [], candidates: [], counts: emptyCounts() };
        draft.counts.total = pdf.numPages;
        let chars = 0;
        const texts: number[] = [];
        for (let n = 1; n <= pdf.numPages; n++) {
            if (options.signal?.aborted) return err('meeting-docs-cancelled');
            const lines = left() > 0 && chars < limits.maxChars ? await within(pdf.getPageLines(n), Math.min(limits.pageMs, left())) : null;
            const place: Place = { n, title: '', parts: [] };
            draft.places.push(place);
            if (lines === null) { draft.counts.unread++; continue; }
            const text = cleanText(lines).slice(0, limits.maxChars - chars);
            chars += text.length;
            texts[n] = text.length;
            add(place, 'text', text);
        }
        const figures = left() > 0 ? await within(pdf.detectFigurePages(MAX_PICTURES_PER_RUN * 2), left()) : null;
        const wanted = new Set((figures?.pages ?? []).map((p) => p.page));
        for (const [i, place] of draft.places.entries()) {
            const scan = texts[place.n] !== undefined && texts[place.n] < limits.scanTextChars;
            if (!scan && !wanted.has(place.n)) continue;
            const part: Part = { kind: 'picture', text: '' };
            place.parts.push(part);
            draft.candidates.push({ source: `page-${place.n}`, place: place.n, ext: 'jpg', share: 1, textChars: 0, part, order: i });
        }
        const pictures = await takePictures(draft, async (c) => {
            const drawn = left() > 0 ? await within(pdf.renderPageImage(c.place), Math.min(limits.pageMs, left())) : null;
            return drawn?.ok ? fromDataUrl(drawn.value) : null;
        }, options.signal);
        return ok(finish('pdf', draft, pictures, false));
    } finally {
        pdf.dispose();
    }
}
