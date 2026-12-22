/**
 * Evidence catalogue: the deck's resolved sources (notes, web results, the open note) as a flat list of
 * `EvidenceSpan`s the storyboard generator cites and the grounding check verifies against.
 *
 * The whole source, in its own order: a heading stands with the text under it, a block longer than one
 * span is split at a line, sentence or word end and never cut, and only the character budget limits. What
 * does not fit is returned, so the person can be told. Pure; a span's `text` is always the source's own text.
 */
import type { EvidenceSpan } from './consultantStoryboard';
import { fencedLines } from '../meetingPipeline/meetingNoteFormat';
import { NO_SECTION } from './outlineSourceText';

export interface CatalogOptions {
    /** Total character budget for the catalogue (default 40 000). */
    maxTotalChars?: number;
    /** Max characters per span; a longer block becomes several spans (default 600). */
    maxSpanChars?: number;
    /** The number of the first id (default 1): spans added to a catalogue never reuse an id. */
    firstId?: number;
}

const DEFAULTS = { maxTotalChars: 40_000, maxSpanChars: 600 };

export interface CatalogSourceInput {
    ref: string;
    content: string;
}

export interface SourceCatalog {
    readonly spans: EvidenceSpan[];
    /** The sections that did not fit the budget, in order; `section` is '' for text without a heading. */
    readonly leftOut: ReadonlyArray<{ ref: string; section: string }>;
}

interface Block { section: string; text: string; }

/** Pack pieces into chunks of at most `max`; a piece longer than that is split by the next, finer rule. */
function pack(text: string, max: number, rules: readonly RegExp[]): string[] {
    if (text.length <= max) return [text];
    const [rule, ...finer] = rules;
    if (!rule) return Array.from({ length: Math.ceil(text.length / max) }, (_, i) => text.slice(i * max, (i + 1) * max));
    const out: string[] = [];
    let chunk = '';
    for (const piece of text.match(rule) ?? [text]) {
        if (chunk && chunk.length + piece.length > max) { out.push(chunk); chunk = ''; }
        if (piece.length > max) {
            const parts = pack(piece, max, finer);
            chunk = parts.pop() ?? '';
            out.push(...parts);
        } else chunk += piece;
    }
    if (chunk) out.push(chunk);
    return out;
}
/** Up to a line end, a sentence end, a word end; each piece keeps the break behind it. */
const BREAKS = [/[^\n]*\n|[^\n]+$/g, /[^]*?[.!?;]\s|[^]+$/g, /\S*\s|\S+$/g];

/** The blocks of a source (split at blank lines), each under the headings it stands under; headings open the next block. */
function blocksOf(content: string): Block[] {
    const lines = content.split(/\r?\n/);
    const fenced = fencedLines(lines);
    const headingOf = (i: number): RegExpExecArray | null => (fenced[i] ? null : /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(lines[i]));
    // One level-1 heading is the title of the source, not a section of it.
    const oneTitle = lines.filter((_, i) => headingOf(i)?.[1].length === 1).length === 1 && lines.some((_, i) => (headingOf(i)?.[1].length ?? 1) > 1);
    const blocks: Block[] = [];
    let path: Array<{ level: number; name: string }> = [];
    let heads: string[] = [];
    let body: string[] = [];
    const section = (): string => path.filter((p) => !(oneTitle && p.level === 1)).map((p) => p.name).join(' / ').slice(0, 300);
    const flush = (): void => {
        if (body.length > 0) { blocks.push({ section: section(), text: [...heads, ...body].join('\n') }); heads = []; body = []; }
    };
    lines.forEach((line, i) => {
        const h = headingOf(i);
        if (line === NO_SECTION) {
            flush();
            if (heads.length > 0) blocks.push({ section: section(), text: heads.join('\n') });
            heads = [];
            path = [];
            return;
        }
        if (h && h[2]) {
            flush();
            // A heading with nothing under it, followed by one that is not below it, is still said
            if (heads.length > 0 && path.length > 0 && path[path.length - 1].level >= h[1].length) { blocks.push({ section: section(), text: heads.join('\n') }); heads = []; }
            path = [...path.filter((p) => p.level < h[1].length), { level: h[1].length, name: h[2] }];
            // The title of the source is said once, on its own, under no section
            if (oneTitle && h[1].length === 1) blocks.push({ section: '', text: h[2] });
            else heads.push(h[2]);
        } else if (line.trim() === '' && !fenced[i]) flush();
        else body.push(line.trimEnd());
    });
    flush();
    if (heads.length > 0) blocks.push({ section: section(), text: heads.join('\n') });
    return blocks;
}

/** Build the catalogue. Ids are short and stable (`e1`, `e2`, …). */
export function buildSourceCatalog(sources: readonly CatalogSourceInput[], options: CatalogOptions = {}): SourceCatalog {
    const maxTotalChars = options.maxTotalChars ?? DEFAULTS.maxTotalChars;
    const maxSpanChars = options.maxSpanChars ?? DEFAULTS.maxSpanChars;
    const firstId = options.firstId ?? 1;
    const spans: EvidenceSpan[] = [];
    const leftOut: Array<{ ref: string; section: string }> = [];
    const out = new Set<string>();
    let used = 0;
    let full = false;
    for (const src of sources) {
        if (!src || typeof src.content !== 'string') continue;
        const ref = src.ref || 'source';
        for (const block of blocksOf(src.content)) {
            let midLine = false;
            for (const chunk of pack(block.text, maxSpanChars, BREAKS)) {
                const text = chunk.trim();
                const continues = midLine;
                midLine = !chunk.endsWith('\n');
                if (!text) continue;
                full ||= used + text.length > maxTotalChars;
                if (full) {
                    const key = `${ref}\u0000${block.section}`;
                    if (!out.has(key)) { out.add(key); leftOut.push({ ref, section: block.section }); }
                    continue;
                }
                spans.push({ id: `e${firstId + spans.length}`, source_ref: ref, text, ...(block.section ? { section: block.section } : {}), ...(continues ? { continues } : {}) });
                used += text.length;
            }
        }
    }
    return { spans, leftOut };
}

/** {@link buildSourceCatalog} without the list of what did not fit. */
export function buildEvidenceCatalog(sources: readonly CatalogSourceInput[], options: CatalogOptions = {}): EvidenceSpan[] {
    return buildSourceCatalog(sources, options).spans;
}

/** The first id that no span of the catalogue has, as a number for `firstId`. */
export function nextSpanId(catalog: readonly EvidenceSpan[]): number {
    return catalog.reduce((n, s) => Math.max(n, Number(/^e(\d+)$/.exec(s.id)?.[1] ?? 0)), 0) + 1;
}
