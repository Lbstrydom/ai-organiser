/**
 * Stable item ids for a storyboard slide (slide-designer-framework plan §2.3, §4.0).
 * Code gives every supporting sentence and every visual-data row an `itemId` before the
 * designer is called; the designer then fills slots BY REFERENCE, never with prose.
 *
 * Ids are positional and deterministic (`<slideId>.s<n>` for sentences of the core
 * message, `<slideId>.r<n>` for visual rows), so the same storyboard always yields the
 * same ids and nothing needs persisting: the designer runs on the approved outline
 * right after it is read (plan debt C1 resolved by derivation instead of an anchor field).
 *
 * Pure module.
 */
import type { StoryboardSlide, VisualData } from './consultantStoryboard';
import { itemDisplayText, outlineItems } from './outlineItems';
import type { OutlineItemKind, OutlineStatus } from './outlineItems';

export type ItemKind = 'sentence' | 'row';

export interface SlideItem {
    readonly itemId: string;
    readonly kind: ItemKind;
    /** The item's own display text, as the outline states it. */
    readonly text: string;
    /** For a row: its label alone (bar label, table first cell, level label). */
    readonly label?: string;
    /** For a row: its value text with unit, when it has one. */
    readonly value?: string;
    /** Evidence ids the item cites (rows carry their own; sentences inherit the slide's). */
    readonly evidenceIds: readonly string[];
    /**
     * Set only for an item read from an outline line (the content contract): what the line is.
     * Absent, the item is a sentence of the message or a row of the visual, as before.
     */
    readonly role?: OutlineItemKind;
    readonly depth?: number;
    readonly parentId?: string;
    readonly owner?: string;
    readonly when?: string;
    readonly detail?: string;
    readonly status?: OutlineStatus;
}

/** True when the slide's items were read from outline lines (the content contract). */
export function isTyped(items: readonly SlideItem[]): boolean {
    return items.some((i) => i.role !== undefined);
}

/** The items of one kind of line. */
export function linesOf(items: readonly SlideItem[], role: OutlineItemKind): SlideItem[] {
    return items.filter((i) => i.role === role);
}

/** Split a core message into sentences, keeping abbreviations and decimals intact. */
export function splitSentences(text: string): string[] {
    // A line break always ends a sentence (bullets, list lines).
    return text.split(/\n+/).flatMap(splitLine);
}

function splitLine(text: string): string[] {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    // A sentence ends at . ! or ? followed by whitespace and a capital, a digit or an opening
    // quote/bracket, so "1.2bn" and "e.g. this" never split.
    const pieces = clean.replace(/([.!?])\s+(?=[\p{Lu}\d"'“([])/gu, '$1\u0000').split('\u0000');
    const out: string[] = [];
    for (const raw of pieces) {
        const piece = raw.trim();
        if (!piece) continue;
        const prev = out[out.length - 1];
        // Keep "e.g." / "i.e." / "vs." / a single initial attached to the text that follows.
        if (prev !== undefined && /(?:\b(?:e\.g|i\.e|vs|etc)|(?:^|\s)[A-Z])\.$/.test(prev)) out[out.length - 1] = `${prev} ${piece}`;
        else out.push(piece);
    }
    return out.map((s) => s.trim()).filter((s) => s.length > 0);
}

function fmt(value: number, unit?: string): string {
    const u = unit === '%' ? '%' : unit ? ` ${unit}` : '';
    return `${value}${u}`;
}

function rowItems(slideId: string, v: VisualData): SlideItem[] {
    const id = (n: number) => `${slideId}.r${n + 1}`;
    switch (v.type) {
        case 'bar':
            return v.items.map((it, n) => ({ itemId: id(n), kind: 'row', text: `${it.label}: ${fmt(it.value, v.unit)}`, label: it.label, value: fmt(it.value, v.unit), evidenceIds: [it.evidence_span_id] }));
        case 'waterfall': {
            const rows = [{ label: v.base.label, value: v.base.value, ev: v.base.evidence_span_id }, ...v.deltas.map((d) => ({ label: d.label, value: d.value, ev: d.evidence_span_id }))];
            return rows.map((r, n) => ({ itemId: id(n), kind: 'row', text: `${r.label}: ${fmt(r.value, v.unit)}`, label: r.label, value: fmt(r.value, v.unit), evidenceIds: [r.ev] }));
        }
        case 'line':
            return v.series.map((sr, n) => ({
                itemId: id(n), kind: 'row',
                text: `${sr.label}: ${sr.points.map((p) => `${p.x} ${fmt(p.y, sr.unit)}`).join(', ')}`,
                label: sr.label,
                evidenceIds: [...new Set(sr.points.map((p) => p.evidence_span_id))],
            }));
        case 'table':
            return v.rows.map((r, n) => {
                const cells = r.cells.map((c) => c.value ?? c.text);
                return { itemId: id(n), kind: 'row', text: cells.join(' | '), label: cells[0], evidenceIds: r.cells.flatMap((c) => (c.evidence_span_id ? [c.evidence_span_id] : [])) };
            });
        case '2x2':
            return v.items.map((it, n) => ({ itemId: id(n), kind: 'row', text: it.label, label: it.label, evidenceIds: it.evidence_span_id ? [it.evidence_span_id] : [] }));
        case 'harvey':
            return v.rows.map((r, n) => ({ itemId: id(n), kind: 'row', text: r.label, label: r.label, evidenceIds: r.evidence_span_id ? [r.evidence_span_id] : [] }));
        case 'pyramid':
            return v.levels.map((l, n) => ({ itemId: id(n), kind: 'row', text: l.detail ? `${l.label}: ${l.detail}` : l.label, label: l.label, evidenceIds: [] }));
        default:
            return [];
    }
}

/**
 * Every item of a slide: its outline lines (under the content contract) or the sentences of its
 * message, then its visual rows. A figure line is a row (a label and a value), every other line a
 * sentence whose text is the line's own words, with its kind and fields alongside.
 */
export function slideItems(slide: StoryboardSlide): SlideItem[] {
    if (slide.points?.length) {
        const lines: SlideItem[] = outlineItems(slide.id, slide.points).map((it) => ({
            itemId: it.id,
            kind: it.kind === 'figure' ? 'row' : 'sentence',
            text: it.kind === 'figure' ? itemDisplayText(it) : it.text,
            ...(it.kind === 'figure' ? { label: it.text, value: it.value } : {}),
            evidenceIds: slide.evidence_span_ids,
            role: it.kind,
            depth: it.depth,
            ...(it.parentId ? { parentId: it.parentId } : {}),
            ...(it.owner ? { owner: it.owner } : {}),
            ...(it.when ? { when: it.when } : {}),
            ...(it.detail ? { detail: it.detail } : {}),
            ...(it.status ? { status: it.status } : {}),
        }));
        return [...lines, ...rowItems(slide.id, slide.visual_data)];
    }
    const sentences: SlideItem[] = splitSentences(slide.core_message).map((text, n) => ({
        itemId: `${slide.id}.s${n + 1}`, kind: 'sentence', text, evidenceIds: slide.evidence_span_ids,
    }));
    return [...sentences, ...rowItems(slide.id, slide.visual_data)];
}

/** Number tokens in a text (digits with separators/decimals), normalised for comparison. */
export function numberTokens(text: string): string[] {
    const out: string[] = [];
    for (const m of text.matchAll(/-?\d[\d,]*(?:\.\d+)?/g)) {
        const n = Number(m[0].replace(/,/g, ''));
        if (Number.isFinite(n)) out.push(String(n));
    }
    return out;
}

/** The outline's table as header and cell texts (a cell's `value` when it has one), or null for any other visual. */
export function tableOf(slide: StoryboardSlide): { columns: string[]; rows: string[][] } | null {
    const v = slide.visual_data;
    if (v.type !== 'table') return null;
    return { columns: v.columns, rows: v.rows.map((r) => r.cells.map((c) => c.value ?? c.text)) };
}
