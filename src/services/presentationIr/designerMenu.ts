/**
 * The designer's per-slide menu, built by code (slide-designer-framework plan §2.3 "The
 * menu"): the registry entries eligible under the policy whose capacity holds the slide's
 * items, each with its use-when text and limits. The outline's own visual is not on the
 * menu: "keep" is always allowed. Also the code that turns an accepted entry into its IR
 * block, from the slide's items only (the designer writes no content).
 *
 * Pure module.
 */
import type { StoryboardSlide, VisualData } from './consultantStoryboard';
import type { Block } from './slideIr';
import type { PresentationFeaturePolicy } from './featurePolicy';
import type { ItemKind, SlideItem } from './designerItems';
import { VISUAL_CAPABILITIES, capabilityEligible, capabilityForPhase1 } from './visualCapabilities';
import type { VisualCapability } from './visualCapabilities';
import { isTyped } from './designerItems';
import { processTitleMax } from './slotBudgets';
import { buildTypedVisual, typedVisualEntry, visualRows } from './designerTyped';

export interface MenuSlot {
    readonly name: string;
    readonly min: number;
    readonly max: number;
    readonly maxChars: number;
    /** Which items the slot takes ('sentence' or 'row'); absent = either. */
    readonly from?: ItemKind;
}

export interface MenuEntry {
    /** The registry id (also the id the designer answers with). */
    readonly id: string;
    readonly kind: 'visual' | 'pattern';
    readonly irKind: string;
    readonly patternId?: string;
    /** Which of the slide's items the entry is built from. */
    readonly itemKind: ItemKind;
    readonly minItems: number;
    readonly maxItems: number;
    readonly maxLabelChars: number;
    readonly use: string;
    readonly never?: string;
    readonly slots?: readonly MenuSlot[];
    /**
     * The items the entry is built from, on a slide written under the content contract: the
     * slide is recomposed from what is left. Absent on an untyped slide (the old whole-slide rules).
     */
    readonly itemIds?: readonly string[];
}

/** IR kinds code can build from a slide's SENTENCES (the core message). */
const SENTENCE_KINDS: ReadonlySet<string> = new Set(['bullets', 'process-flow']);
/** IR kinds code can build from a slide's visual ROWS. */
const ROW_KINDS: ReadonlySet<string> = new Set(['table', 'stat-grid']);
/** A process built from sentences shows each sentence as its step's title (never a generic "Step n"),
 *  so every sentence must fit the step title box; a longer one keeps the slide out of a process. */

/** The IR table's column limit. */
const TABLE_MAX_COLUMNS = 8;
/** Outline visuals whose rows carry a value (a stat card needs one). */
const VALUED: ReadonlySet<VisualData['type']> = new Set(['bar', 'waterfall']);

/** The IR kind the outline's own visual becomes (so the menu never offers it again). */
function ownIrKind(v: VisualData['type']): string | undefined {
    // Prose visuals carry no payload: the translator shows them as the supporting paragraph.
    if (v === 'bullets' || v === 'stat-grid' || v === 'process-flow' || v === 'none') return 'paragraph';
    return capabilityForPhase1(v)?.irKind;
}

/** Pattern entries join the menu through `patternMenuEntry` once patterns ship (PR 3). */
export type PatternEntryBuilder = (cap: VisualCapability, slide: StoryboardSlide, items: readonly SlideItem[]) => MenuEntry | null;
let patternEntryBuilder: PatternEntryBuilder | null = null;
/** Register how pattern capabilities become menu entries (called by the pattern module). */
export function registerPatternEntryBuilder(b: PatternEntryBuilder): void { patternEntryBuilder = b; }

function relationshipOverlap(a: VisualCapability, own: VisualCapability | undefined): number {
    if (!own) return 0;
    return a.relationships.filter((r) => own.relationships.includes(r)).length;
}

function visualEntry(cap: VisualCapability, slide: StoryboardSlide, items: readonly SlideItem[]): MenuEntry | null {
    // A styled table (2x2, Harvey balls) needs placements or ratings no item states: code would only draw a plain table.
    if (cap.irStyle) return null;
    if (isTyped(items)) {
        // Content contract: steps and figures are offered by their kind; a table only from the outline's own rows.
        if (cap.irKind === 'process-flow' || cap.irKind === 'stat-grid') return typedVisualEntry(cap, items);
        if (cap.irKind !== 'table') return null;
        const rows = visualRows(items);
        const entry = untypedVisualEntry(cap, slide, rows);
        return entry ? { ...entry, itemIds: rows.map((r) => r.itemId) } : null;
    }
    return untypedVisualEntry(cap, slide, items);
}

function untypedVisualEntry(cap: VisualCapability, slide: StoryboardSlide, items: readonly SlideItem[]): MenuEntry | null {
    const itemKind: ItemKind | null = SENTENCE_KINDS.has(cap.irKind) ? 'sentence' : ROW_KINDS.has(cap.irKind) ? 'row' : null;
    if (!itemKind) return null;
    if (cap.irKind === ownIrKind(slide.visual_data.type)) return null;
    if (cap.irKind === 'stat-grid' && !VALUED.has(slide.visual_data.type)) return null;
    // A table is offered only when it holds every source value: no column is ever dropped.
    if (cap.irKind === 'table') {
        const t = rowCells(slide.visual_data);
        if (!t || t.headers.length > TABLE_MAX_COLUMNS) return null;
    }
    const pool = items.filter((i) => i.kind === itemKind);
    if (pool.length < cap.capacity.minItems || pool.length > cap.capacity.maxItems) return null;
    // Labels are the items' own text, so every item must fit the entry's label budget.
    const maxChars = cap.irKind === 'process-flow' ? processTitleMax(pool.length) : cap.capacity.maxLabelChars;
    if (pool.some((i) => (i.label ?? i.text).length > maxChars)) return null;
    return {
        id: cap.id,
        kind: 'visual',
        irKind: cap.irKind,
        itemKind,
        minItems: cap.capacity.minItems,
        maxItems: cap.capacity.maxItems,
        maxLabelChars: maxChars,
        use: cap.pickWhen ?? cap.intendedUse,
        ...(cap.neverReadAs ? { never: cap.neverReadAs } : {}),
    };
}

/**
 * The entry an answer names: by id, else by the block or pattern name when exactly one entry on
 * this slide's menu is that ("timeline" for the roadmap). Never an entry that is not on the menu.
 */
export function entryNamed(menu: readonly MenuEntry[], name: string): MenuEntry | undefined {
    const byId = menu.find((m) => m.id === name);
    if (byId || name === 'pattern') return byId;
    const same = menu.filter((m) => m.irKind === name || m.patternId === name);
    return same.length === 1 ? same[0] : undefined;
}

/** The menu of one slide, ranked: entries sharing the outline visual's relationships first. Deterministic. */
/**
 * IR kinds irToPptx draws as native shapes, text, tables or charts. An allowlist, so a new kind is
 * never offered until its native painter exists (a test pins this list against the PPTX renderer).
 */
export const PPTX_NATIVE_KINDS: ReadonlySet<string> = new Set([
    'heading', 'paragraph', 'subhead', 'caption', 'bullets', 'callout', 'stat-grid', 'bar-chart', 'process-flow',
    'table', 'waterfall', 'line-chart', 'pyramid', 'pattern', 'timeline', 'tree', 'two-column',
]);

/**
 * Export capability is part of selection: the designer is offered only what PowerPoint draws
 * natively (editable shapes, text, tables, charts), so no designed exhibit becomes a picture.
 */
export function drawnNativelyInPptx(cap: VisualCapability): boolean {
    return PPTX_NATIVE_KINDS.has(cap.irKind);
}

export function buildSlideMenu(slide: StoryboardSlide, items: readonly SlideItem[], policy: PresentationFeaturePolicy): MenuEntry[] {
    if (!policy.designerPass) return [];
    const own = capabilityForPhase1(slide.visual_data.type);
    const ranked: { entry: MenuEntry; score: number; order: number }[] = [];
    VISUAL_CAPABILITIES.forEach((cap, order) => {
        if (!capabilityEligible(cap, policy) || !drawnNativelyInPptx(cap)) return;
        const entry = cap.patternId ? (patternEntryBuilder ? patternEntryBuilder(cap, slide, items) : null) : visualEntry(cap, slide, items);
        if (entry) ranked.push({ entry, score: relationshipOverlap(cap, own), order });
    });
    ranked.sort((a, b) => b.score - a.score || a.order - b.order);
    return ranked.map((r) => r.entry);
}

function rowCells(v: VisualData): { headers: string[]; rows: string[][] } | null {
    const unit = (u?: string) => (u === '%' ? '%' : u ? ` ${u}` : '');
    switch (v.type) {
        case 'bar': return { headers: ['Item', v.unit ? `Value (${v.unit})` : 'Value'], rows: v.items.map((i) => [i.label, `${i.value}${unit(v.unit)}`]) };
        case 'waterfall': return {
            headers: ['Step', v.unit ? `Value (${v.unit})` : 'Value'],
            rows: [[v.base.label, `${v.base.value}${unit(v.unit)}`], ...v.deltas.map((d) => [d.label, `${d.value > 0 ? '+' : ''}${d.value}${unit(v.unit)}`])],
        };
        case 'line': {
            const xs = v.series[0]?.points.map((p) => p.x) ?? [];
            if (v.series.some((s) => s.points.length !== xs.length || s.points.some((p, i) => p.x !== xs[i]))) {
                return { headers: ['Series', 'Points'], rows: v.series.map((s) => [s.label, s.points.map((p) => `${p.x}: ${p.y}${unit(s.unit)}`).join(', ')]) };
            }
            return { headers: ['Series', ...xs], rows: v.series.map((s) => [s.label, ...s.points.map((p) => `${p.y}${unit(s.unit)}`)]) };
        }
        case 'pyramid': return { headers: ['Level', 'Detail'], rows: v.levels.map((l) => [l.label, l.detail ?? '—']) };
        default: return null;
    }
}

export interface EntryText {
    readonly exhibitHeader?: string;
    readonly unitPeriod?: string;
}

/** The IR block of an accepted visual entry, built only from the slide's own items. Null = not buildable (keep). */
export function buildEntryBlock(entry: MenuEntry, slide: StoryboardSlide, items: readonly SlideItem[], text: EntryText = {}): Block | null {
    if (entry.itemIds && entry.irKind !== 'table') return buildTypedVisual(entry, items);
    const sentences = items.filter((i) => i.kind === 'sentence').map((i) => i.text);
    const rows = items.filter((i) => i.kind === 'row');
    switch (entry.irKind) {
        case 'bullets':
            return sentences.length ? { kind: 'bullets', items: sentences.slice(0, 12) } : null;
        case 'process-flow':
            return sentences.length >= 2 ? { kind: 'process-flow', steps: sentences.slice(0, 8).map((s) => ({ title: s })) } : null;
        case 'stat-grid': {
            const cards = rows.filter((r) => r.value && r.label).slice(0, 6).map((r) => ({ value: r.value!, label: r.label! }));
            return cards.length ? { kind: 'stat-grid', cards } : null;
        }
        case 'table': {
            const t = rowCells(slide.visual_data);
            if (!t) return null;
            const headers = text.unitPeriod && t.headers.length === 2 ? [t.headers[0], text.unitPeriod] : t.headers;
            // Never drop a column: a table that cannot hold every value is not built (audit A-r1 H4).
            if (headers.length > TABLE_MAX_COLUMNS) return null;
            return { kind: 'table', headers, rows: t.rows, ...(text.exhibitHeader ? { caption: text.exhibitHeader } : {}) };
        }
        default:
            return null;
    }
}
