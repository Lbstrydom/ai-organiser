/**
 * The few things PowerPoint and Word XML share. Pure over an XML parser that is handed in (the app's DOMParser in the plugin).
 * Every walk is iterative, so a deeply nested hostile file cannot overflow the stack.
 */
import { err, ok, type Result } from '../../../core/result';

export type XmlParse = (xml: string) => Document;

export function parseXml(parse: XmlParse, xml: string): Result<Element> {
    try {
        const doc = parse(xml);
        const root = doc.documentElement;
        if (!root || doc.getElementsByTagName('parsererror').length > 0) return err('meeting-docs-unreadable');
        return ok(root);
    } catch {
        return err('meeting-docs-unreadable');
    }
}

const ML = 'http://schemas.openxmlformats.org';
const STRICT = 'http://purl.oclc.org/ooxml';
const MS = 'http://schemas.microsoft.com/office';
const PREFIX = new Map<string, string>([
    ...([['presentationml', 'p'], ['wordprocessingml', 'w']] as const).flatMap(([n, p]): Array<[string, string]> => [[`${ML}/${n}/2006/main`, p], [`${STRICT}/${n}/main`, p]]),
    ...([['main', 'a'], ['chart', 'c'], ['diagram', 'dgm'], ['wordprocessingDrawing', 'wp']] as const).flatMap(([n, p]): Array<[string, string]> => [[`${ML}/drawingml/2006/${n}`, p], [`${STRICT}/drawingml/${n}`, p]]),
    [`${ML}/markup-compatibility/2006`, 'mc'],
    [`${MS}/drawing/2014/chartex`, 'cx'],
    [`${ML}/package/2006/relationships`, ''],
]);
const RELATION_NAMESPACES = [`${ML}/officeDocument/2006/relationships`, `${STRICT}/officeDocument/relationships`];

/** The element's name with the usual prefix of its namespace: a file may call a namespace anything it likes. */
export function nameOf(el: Element): string {
    const prefix = PREFIX.get(el.namespaceURI ?? '');
    if (prefix === undefined) return el.nodeName;
    const local = el.localName ?? el.nodeName;
    return prefix === '' ? local : `${prefix}:${local}`;
}

/** A relationship attribute (`r:id`, `r:embed`, `r:dm`), whatever the file calls that namespace. */
export function relAttr(el: Element, name: string): string {
    for (const ns of RELATION_NAMESPACES) {
        const value = el.getAttributeNS(ns, name);
        if (value) return value;
    }
    return el.getAttribute(`r:${name}`) ?? '';
}

export function children(node: Node): Element[] {
    const out: Element[] = [];
    for (let c = node.firstChild; c; c = c.nextSibling) if (c.nodeType === 1) out.push(c as Element);
    return out;
}

export const child = (node: Node, name: string): Element | undefined => children(node).find((c) => nameOf(c) === name);

/**
 * Descendants with one of `names`, in document order. A match is not searched further. The second copy Office keeps for old
 * versions (`mc:Fallback`) and anything in `skip` is left out.
 */
export function find(node: Node, names: string | readonly string[], skip: readonly string[] = []): Element[] {
    const wanted = typeof names === 'string' ? [names] : names;
    const out: Element[] = [];
    const stack: Element[] = children(node).reverse();
    while (stack.length > 0) {
        const el = stack.pop() as Element;
        const name = nameOf(el);
        if (name === 'mc:Fallback' || skip.includes(name)) continue;
        if (wanted.includes(name)) { out.push(el); continue; }
        const kids = children(el);
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
    return out;
}

export const findOne = (node: Node, name: string): Element | undefined => find(node, name)[0];

/** Fields whose text is not content: the slide number and the date. */
const SKIP_FIELD = /^(slidenum|datetime)/;

/** One string per paragraph that has any text; a line break inside a paragraph stays a line break. */
export function paragraphs(node: Node, p: 'a:p' | 'w:p'): string[] {
    const word = p === 'w:p';
    const names = word ? ['w:t', 'w:tab', 'w:br', 'w:cr'] : ['a:t', 'a:br', 'a:fld'];
    const skip = word ? ['w:del', 'w:moveFrom'] : [];
    const out: string[] = [];
    for (const para of find(node, p, skip)) {
        let line = '';
        for (const el of find(para, names, skip)) {
            const name = nameOf(el);
            if (name === 'a:t' || name === 'w:t') line += el.textContent ?? '';
            else if (name === 'w:tab') line += ' ';
            else if (name === 'a:fld') { if (!SKIP_FIELD.test(el.getAttribute('type') ?? '')) line += find(el, 'a:t').map((t) => t.textContent ?? '').join(''); }
            else line += '\n';
        }
        const clean = cleanText(line);
        if (clean !== '') out.push(clean);
    }
    return out;
}

/** Unicode NFC, hard spaces to spaces, control and zero-width characters out, repeated spaces to one. Nothing else is repaired. */
export function cleanText(s: string): string {
    return s.normalize('NFC')
        .replace(/[\u00a0\u2007\u202f]/g, ' ')
        // eslint-disable-next-line no-control-regex -- removing control characters is the point
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, '')
        .split(/\r\n|[\r\n\u2028\u2029\u0085]/)
        .map((l) => l.replace(/[ \t]+/g, ' ').trim())
        .filter((l) => l !== '')
        .join('\n');
}

export interface Relation { type: string; target: string; external: boolean }

export function relations(root: Element | null): Map<string, Relation> {
    const out = new Map<string, Relation>();
    for (const r of root ? find(root, 'Relationship') : []) {
        out.set(r.getAttribute('Id') ?? '', {
            type: (r.getAttribute('Type') ?? '').split('/').pop() ?? '',
            target: r.getAttribute('Target') ?? '',
            external: r.getAttribute('TargetMode') === 'External',
        });
    }
    return out;
}

/** The entry a relationship of `part` points at; null for an outside target or one that climbs out of the archive. */
export function targetPath(part: string, rel: Relation | undefined): string | null {
    if (!rel || rel.external || rel.target === '') return null;
    const out: string[] = rel.target.startsWith('/') ? [] : part.split('/').slice(0, -1);
    for (const seg of rel.target.split('/')) {
        if (seg === '' || seg === '.') continue;
        if (seg === '..') { if (out.length === 0) return null; out.pop(); } else out.push(seg);
    }
    return out.join('/');
}

export const relsPathOf = (part: string): string => part.replace(/([^/]*)$/, '_rels/$1.rels');
