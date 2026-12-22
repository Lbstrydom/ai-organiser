/**
 * Slide IR — the typed, Zod-validated intermediate representation that is the
 * SINGLE SOURCE OF TRUTH for a presentation deck.
 *
 * Two deterministic renderers consume it: `irToHtml` (preview) and `irToPptx`
 * (export). Nothing parses HTML. Adding a new block kind = one schema variant
 * here + one render case in each renderer (#7 strategy-over-switch).
 *
 * Pure module — no Obsidian dependencies. Validated with `validateDeckIr`,
 * which returns `Result<T>` rather than throwing so callers at the LLM I/O
 * boundary can fall back cleanly (#11, #12).
 *
 * Cross-field invariants that can't live inside a discriminated-union member
 * (table row width, custom html/image presence, unique slide ids) are enforced
 * in the deck-level `superRefine` — keeping every union member a plain
 * `ZodObject` so `z.discriminatedUnion` accepts them.
 *
 * Plan: docs/plans/presentation-structured-ir.md
 */

import { z } from 'zod';
import type { Result } from '../../core/result';
import { ok, err } from '../../core/result';
import type { BindingOp, BindingState, NumericBinding } from './evidenceGrounding';
import { LoosePatternBlockSchema, normalisePatternBlock } from './patternBlocks';
import { normaliseBarChart } from './barFigures';
import { LooseTimelineBlockSchema, normaliseTimelineBlock, timelineTableBlocks, coerceTemporalRefs, coerceTextRefs, resolveDeckRefs } from './timelineBlocks';
import type { EvidenceSpan } from './consultantStoryboard';
import { LooseTreeBlockSchema, normaliseTreeBlock, treeListBlocks } from './treeBlocks';
import type { TemporalRef, TextRef } from './evidenceGrounding';
import type { PresentationFeaturePolicy } from './featurePolicy';

/** Bumped only on a breaking schema change. */
export const IR_SCHEMA_VERSION = 1;
/** A deck holding pattern blocks (plan §6) is written as v2; v1 decks load unchanged. */
export const IR_SCHEMA_VERSION_PATTERNS = 2;

// ── Size caps (memory / mobile safety — plan M3) ─────────────────────────────
const MAX_TEXT = 2_048;            // heading / paragraph / label / cell text
const MAX_SVG = 64 * 1_024;        // raw <svg> markup
const MAX_CUSTOM_HTML = 32 * 1_024;
const MAX_DATA_URI = 2_700_000;    // ≈ 2 MB binary, base64-encoded
const MAX_SLIDES = 60;
const MAX_BLOCKS_PER_SLIDE = 12;
const MAX_TABLE_ROWS = 200;
const MAX_DECK_BYTES = 12 * 1_024 * 1_024;

/** Raster image data-URIs only. `image/svg+xml` is intentionally excluded —
 *  it can carry scripts (plan H1). Vector SVG goes through the `svg` block.
 *  Anchored end + strict base64 charset (Gemini G1) so trailing junk (e.g. an
 *  injected `<svg onload=…>` after the comma) can't pass the prefix check. */
const RASTER_DATA_URI = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i;
/** 6-digit hex, optional leading `#`. Constrains IR colour fields so invalid
 *  values can't reach inline CSS / pptxgenjs (audit H3/M13). */
const HEX_COLOR = /^#?[0-9a-fA-F]{6}$/;

const text = z.string().min(1).max(MAX_TEXT);

// ── Numeric binding annotations (plan §4.1) ──────────────────────────────────
// All OPTIONAL and DEGRADING: an absent field leaves a deck byte-identical; a malformed one
// is dropped rather than rejecting the deck. An id with no matching binding is kept as is.
const MAX_BINDING_ID = 64;
const MAX_BINDING_IDS = 24;
const bindingIdField = z.unknown().transform((v): string | undefined =>
    typeof v === 'string' && v.length > 0 && v.length <= MAX_BINDING_ID ? v : undefined).optional();
const bindingIdsField = z.unknown().transform((v): string[] | undefined => {
    if (!Array.isArray(v)) return undefined;
    const ids = v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= MAX_BINDING_ID).slice(0, MAX_BINDING_IDS);
    return ids.length > 0 ? ids : undefined;
}).optional();
/** Table cell bindings, keyed "row,col" (0-based, body rows). */
const cellBindingsField = z.unknown().transform((v): Record<string, string> | undefined => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
    const out: Record<string, string> = {};
    for (const [k, id] of Object.entries(v as Record<string, unknown>)) {
        if (/^\d{1,3},\d{1,2}$/.test(k) && typeof id === 'string' && id.length > 0 && id.length <= MAX_BINDING_ID) out[k] = id;
    }
    return Object.keys(out).length > 0 ? out : undefined;
}).optional();

const BINDING_OPS: readonly BindingOp[] = ['identity', 'sum', 'difference', 'ratio', 'percent-change', 'share'];
const BINDING_STATES: readonly BindingState[] = ['verified', 'inferential', 'invalid', 'legacy'];
export type DeckBinding = NumericBinding & { state: BindingState };
const MAX_DECK_BINDINGS = 400;
/** Keep only well-formed binding records; anything else is dropped, never a rejection. */
const bindingsField = z.unknown().transform((v): Record<string, DeckBinding> | undefined => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
    const out: Record<string, DeckBinding> = {};
    for (const [id, raw] of Object.entries(v as Record<string, unknown>).slice(0, MAX_DECK_BINDINGS)) {
        const b = raw as Partial<DeckBinding> | null;
        if (!b || typeof b !== 'object' || !id || id.length > MAX_BINDING_ID) continue;
        if (typeof b.value !== 'number' || !Number.isFinite(b.value)) continue;
        if (typeof b.metric !== 'string' || typeof b.unit !== 'string') continue;
        if (!BINDING_OPS.includes(b.op as BindingOp) || !Array.isArray(b.operands)) continue;
        const state = BINDING_STATES.includes(b.state as BindingState) ? (b.state as BindingState) : 'legacy';
        out[id] = {
            id, value: b.value, unit: b.unit, metric: b.metric, op: b.op as BindingOp,
            operands: b.operands.filter((o): o is string => typeof o === 'string'), state,
            ...(typeof b.population === 'string' ? { population: b.population } : {}),
            ...(typeof b.period === 'string' ? { period: b.period } : {}),
            ...(b.rounding && typeof b.rounding.decimals === 'number' && Number.isFinite(b.rounding.decimals)
                ? { rounding: { decimals: b.rounding.decimals, mode: 'half-up' as const } } : {}),
        };
    }
    return Object.keys(out).length > 0 ? out : undefined;
}).optional();

/** UTF-8 byte length — string `.length` undercounts multi-byte content (M3). */
function utf8Bytes(value: unknown): number {
    const s = typeof value === 'string' ? value : JSON.stringify(value);
    return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s).length : s.length;
}

// ── Leaf blocks (everything except two-column) — all plain ZodObject ─────────

// `.strict()` rejects unknown keys so a renamed/hallucinated LLM field
// surfaces as a validation error (→ repair/fallback) instead of being
// silently stripped (audit M7).
const headingBlock = z.object({
    kind: z.literal('heading'),
    text,
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
}).strict();

const paragraphBlock = z.object({
    kind: z.literal('paragraph'),
    text,
    emphasis: z.boolean().optional(),
    bindingIds: bindingIdsField,
}).strict();

/** A real sub-headline / kicker: the short lead-in line under a title or above a
 *  group of content. Replaces "a bold paragraph" as the way to say "this is a
 *  sub-heading" — a paragraph's `emphasis` stays for old decks but is not how a
 *  subhead is authored any more. */
// Unlike the other blocks, a subhead STRIPS unknown keys instead of rejecting them: a model
// that carries over `emphasis` from the old paragraph habit must not fail the whole deck.
const subheadBlock = z.object({
    kind: z.literal('subhead'),
    text,
}).strip();

const bulletsBlock = z.object({
    kind: z.literal('bullets'),
    items: z.array(text).min(1).max(MAX_BLOCKS_PER_SLIDE),
    ordered: z.boolean().optional(),
    bindingIds: bindingIdsField,
}).strict();

const statGridBlock = z.object({
    kind: z.literal('stat-grid'),
    cards: z.array(z.object({
        value: text,
        label: text,
        icon: z.string().max(64).optional(),
        bindingId: bindingIdField,
    }).strict()).min(1).max(6),
}).strict();

const barChartBlock = z.object({
    kind: z.literal('bar-chart'),
    bars: z.array(z.object({
        label: text,
        /** The real figure, in the chart's `unit`. Absent only on a deck saved before it existed. */
        value: z.number().optional(),
        /** Length relative to the largest bar; computed from the values when they are there (`normaliseBarChart`). */
        pct: z.number().min(0).max(100),
        color: z.string().regex(HEX_COLOR, 'color must be a 6-digit hex').optional(),
        bindingId: bindingIdField,
    }).strict()).min(1).max(12),
    /** The unit of every bar's `value`, e.g. "%", "€m", "thousand". */
    unit: text.optional(),
    /** What the bar values represent + their unit, e.g. "Relative CO₂ per kWh (diesel = 100)".
     *  Without it an index chart is uninterpretable — strongly encouraged for credibility. */
    axisLabel: text.optional(),
    /** Provenance footnote, e.g. "Source: IEA, 2024". */
    source: text.optional(),
    caption: text.optional(),
}).strict();

const processFlowBlock = z.object({
    kind: z.literal('process-flow'),
    steps: z.array(z.object({
        title: text,
        sub: text.optional(),
        icon: z.string().max(64).optional(),   // an icon name (old decks: one emoji)
    }).strict()).min(2).max(8),
}).strict();

const tableBlock = z.object({
    kind: z.literal('table'),
    headers: z.array(text).min(1).max(8),
    rows: z.array(z.array(text)).min(1).max(MAX_TABLE_ROWS),
    caption: text.optional(),
    /** Render style (Cluster C). 'matrix-2x2' lays the table out as a 2×2 quadrant
     *  grid; 'rating' renders harvey-ball cells with a visually-hidden text
     *  alternative. Optional + additive — renderers without the enhancement render a
     *  plain table (legacy decks never emit it, so SlideIrSchema strict-parse is unaffected). */
    style: z.union([z.literal('matrix-2x2'), z.literal('rating')]).optional(),
    cellBindings: cellBindingsField,
}).strict();

const imageBlock = z.object({
    kind: z.literal('image'),
    dataUri: z.string().max(MAX_DATA_URI).regex(RASTER_DATA_URI, 'image must be a raster data:image/* URI'),
    alt: z.string().max(MAX_TEXT).optional(),
}).strict();

const svgBlock = z.object({
    kind: z.literal('svg'),
    svg: z.string().min(1).max(MAX_SVG),
    alt: z.string().max(MAX_TEXT).optional(),
}).strict();

const calloutBlock = z.object({
    kind: z.literal('callout'),
    text,
    cite: text.optional(),
    variant: z.union([z.literal('info'), z.literal('warn')]).optional(),
    bindingIds: bindingIdsField,
}).strict();

const captionBlock = z.object({
    kind: z.literal('caption'),
    text,
}).strict();

const customBlock = z.object({
    kind: z.literal('custom'),
    html: z.string().max(MAX_CUSTOM_HTML).optional(),
    image: z.string().max(MAX_DATA_URI).regex(RASTER_DATA_URI, 'custom.image must be a raster data:image/* URI').optional(),
    fallbackText: text.optional(),
}).strict();

// ── Cluster C native consultant blocks (waterfall / line / pyramid) ──────────
// zod v4's `z.number()` already REJECTS Infinity / NaN by default (audit H3 — the
// concern that `JSON.parse('1e309')` → Infinity would break renderer math is a
// non-issue: such a value fails schema validation before any render).
const chartNum = z.number();
const waterfallBlock = z.object({
    kind: z.literal('waterfall'),
    base: z.object({ label: text, value: chartNum, bindingId: bindingIdField }).strict(),
    deltas: z.array(z.object({ label: text, value: chartNum, bindingId: bindingIdField }).strict()).min(1).max(10),
    total: z.object({ label: text }).strict().optional(),
    unit: text.optional(),
    caption: text.optional(),
}).strict();

const lineChartBlock = z.object({
    kind: z.literal('line-chart'),
    series: z.array(z.object({
        label: text,
        points: z.array(z.object({ x: text, y: chartNum, bindingId: bindingIdField }).strict()).min(2).max(20),
    }).strict()).min(1).max(4),
    unit: text.optional(),
    caption: text.optional(),
}).strict();

const pyramidBlock = z.object({
    kind: z.literal('pyramid'),
    levels: z.array(z.object({ label: text, detail: text.optional() }).strict()).min(2).max(6),
    caption: text.optional(),
}).strict();

/** Leaf variants — usable inside a two-column block (no nested columns). */
const LEAF_MEMBERS = [
    headingBlock, paragraphBlock, bulletsBlock, statGridBlock, barChartBlock,
    processFlowBlock, tableBlock, imageBlock, svgBlock, calloutBlock,
    captionBlock, customBlock, waterfallBlock, lineChartBlock, pyramidBlock,
    subheadBlock, LoosePatternBlockSchema, LooseTimelineBlockSchema, LooseTreeBlockSchema,
] as const;

export const LeafBlockSchema = z.discriminatedUnion('kind', LEAF_MEMBERS);

const twoColumnBlock = z.object({
    kind: z.literal('two-column'),
    left: z.array(LeafBlockSchema).max(MAX_BLOCKS_PER_SLIDE),
    right: z.array(LeafBlockSchema).max(MAX_BLOCKS_PER_SLIDE),
}).strict();

export const BlockSchema = z.discriminatedUnion('kind', [...LEAF_MEMBERS, twoColumnBlock]);

export const SlideTypeSchema = z.union([
    z.literal('title'), z.literal('section'), z.literal('content'), z.literal('closing'),
]);

/** Slide-level provenance / qualifier lines (`sources`, `footnotes`). They DEGRADE
 *  instead of rejecting: a non-array or empty value becomes absent, non-string and
 *  blank entries are dropped, over-long lines are truncated and the list is capped,
 *  so one bad field never fails the whole deck (the repair retry would reproduce it). */
export const MAX_SLIDE_SOURCES = 6;
export const MAX_SLIDE_FOOTNOTES = 4;
const MAX_FOOTER_LINE = 200;
function footerLines(max: number) {
    return z.unknown().transform((value): string[] | undefined => {
        if (!Array.isArray(value)) return undefined;
        const lines = value
            .filter((v): v is string => typeof v === 'string')
            .map((v) => v.replace(/\s+/g, ' ').trim())
            .filter((v) => v.length > 0)
            .map((v) => (v.length > MAX_FOOTER_LINE ? `${v.slice(0, MAX_FOOTER_LINE - 1).trimEnd()}…` : v))
            .slice(0, max);
        return lines.length > 0 ? lines : undefined;
    }).optional();
}

export const SlideIrSchema = z.object({
    id: z.string().min(1).max(64),
    type: SlideTypeSchema,
    title: text.optional(),
    subtitle: text.optional(),
    /** Optional per-slide background colour (6-digit hex). Overrides the theme
     *  background for this slide; renderers auto-pick a readable text colour. */
    background: z.string().regex(HEX_COLOR, 'background must be a 6-digit hex').optional(),
    blocks: z.array(BlockSchema).max(MAX_BLOCKS_PER_SLIDE),
    notes: z.string().max(8_192).optional(),
    /** Where this slide's figures come from — bare origins ("IEA, 2024"), rendered by
     *  both renderers as one "Source: …" footer line. Filled by the storyboard
     *  translator for slides that show numbers with cited evidence; `deckSourceGaps` (slideFooter.ts)
     *  reports chart/stat slides that still have none. Never invented. */
    sources: footerLines(MAX_SLIDE_SOURCES),
    /** Qualifying notes ("Excludes one-off items"), rendered as footer lines above
     *  the source line. Authors write the marker themselves if they use one. */
    footnotes: footerLines(MAX_SLIDE_FOOTNOTES),
    /** Provenance (Cluster C, Gemini-G3) — OPTIONAL so the legacy generation path
     *  (which never emits them) still strict-parses. The consultant translator sets
     *  them so renderers can surface the action title and audits/repair can trace a
     *  rendered slide back to its storyboard slide. */
    action_title: text.optional(),
    storyboard_slide_id: z.string().min(1).max(64).optional(),
}).strict().superRefine((slide, ctx) => {
    // A matrix-2x2 table MUST be a 3×3 grid (audit H4 — the renderer reads headers
    // [corner,xLow,xHigh] + rows [[yHigh,tl,tr],[yLow,bl,br]]); enforce the shape so
    // a malformed one fails validation instead of rendering empty quadrant cells.
    slide.blocks.forEach((b, bi) => {
        if (b.kind === 'table' && b.style === 'matrix-2x2' && (b.headers.length !== 3 || b.rows.length !== 2 || b.rows.some((r) => r.length !== 3))) {
            ctx.addIssue({ code: 'custom', message: 'a matrix-2x2 table must be a 3×3 grid (3 headers, 2 rows of 3 cells)', path: ['blocks', bi] });
        }
    });
});

export const SlideDeckIrSchema = z.object({
    schemaVersion: z.union([z.literal(IR_SCHEMA_VERSION), z.literal(IR_SCHEMA_VERSION_PATTERNS)]),
    title: text.optional(),
    slides: z.array(SlideIrSchema).min(1).max(MAX_SLIDES),
    /** Numeric binding table (plan §4.1): id -> binding + state. Optional; absent = legacy numbers. */
    bindings: bindingsField,
    /** Temporal and text evidence references (plan §7.3), cited by timeline milestones. Optional; malformed entries are dropped. */
    temporalRefs: z.unknown().transform((v): Record<string, TemporalRef> | undefined => coerceTemporalRefs(v)).optional(),
    textRefs: z.unknown().transform((v): Record<string, TextRef> | undefined => coerceTextRefs(v)).optional(),
}).strict().superRefine((deck, ctx) => {
    // Deck-size cap enforced at the schema level too (G4) so callers using the
    // schema directly (not just validateDeckIr) get the bound.
    if (utf8Bytes(deck) > MAX_DECK_BYTES) {
        ctx.addIssue({ code: 'custom', message: `deck exceeds ${MAX_DECK_BYTES} byte cap`, path: [] });
    }
    const seen = new Set<string>();
    deck.slides.forEach((s, si) => {
        // Unique slide ids (plan M6).
        if (seen.has(s.id)) {
            ctx.addIssue({ code: 'custom', message: `duplicate slide id "${s.id}"`, path: ['slides', si, 'id'] });
        }
        seen.add(s.id);
        // Non-content slide types (title/section/closing) use title+subtitle
        // only; blocks on them would be silently dropped by the renderers, so
        // reject them at validation instead (audit H6).
        if (s.type !== 'content' && s.blocks.length > 0) {
            ctx.addIssue({ code: 'custom', message: `${s.type} slide must have no blocks (use a content slide)`, path: ['slides', si, 'blocks'] });
        }
        s.blocks.forEach((b, bi) => checkBlock(b, ctx, ['slides', si, 'blocks', bi]));
    });
});

/** Cross-field block checks that can't live inside a union member (M6). */
function checkBlock(block: unknown, ctx: z.RefinementCtx, path: (string | number)[]): void {
    if (!block || typeof block !== 'object') return;
    const b = block as { kind?: string; headers?: unknown[]; rows?: unknown[][]; html?: unknown; image?: unknown; left?: unknown[]; right?: unknown[] };
    if (b.kind === 'table' && Array.isArray(b.headers) && Array.isArray(b.rows)) {
        b.rows.forEach((row, i) => {
            if (Array.isArray(row) && row.length !== b.headers!.length) {
                ctx.addIssue({
                    code: 'custom',
                    message: `table row ${i} has ${row.length} cells but ${b.headers!.length} headers`,
                    path: [...path, 'rows', i],
                });
            }
        });
    }
    if (b.kind === 'custom' && !b.html && !b.image) {
        ctx.addIssue({ code: 'custom', message: 'custom block requires at least one of `html` or `image`', path });
    }
    if (b.kind === 'two-column') {
        (b.left ?? []).forEach((c, i) => checkBlock(c, ctx, [...path, 'left', i]));
        (b.right ?? []).forEach((c, i) => checkBlock(c, ctx, [...path, 'right', i]));
    }
}

/**
 * Pattern blocks degrade, never reject (plan §6): a pattern block whose shape does not fit
 * its pattern (over or under range, unknown pattern, stray key) is replaced by its lossless
 * fallback before strict validation. Bar charts are read here too (`normaliseBarChart`): lengths
 * are computed from the real figures, and figures that cannot share a scale become a table. A
 * deck without either is returned as is.
 */
function normaliseBlocks(value: unknown): unknown {
    if (!value || typeof value !== 'object' || !Array.isArray((value as { slides?: unknown }).slides)) return value;
    const isPattern = (b: unknown): boolean => !!b && typeof b === 'object' && (b as { kind?: unknown }).kind === 'pattern';
    const fixList = (blocks: unknown): unknown => {
        if (!Array.isArray(blocks)) return blocks;
        if (!blocks.some((b) => isPattern(b) || (b && typeof b === 'object' && ['two-column', 'bar-chart'].includes((b as { kind?: unknown }).kind as string)))) return blocks;
        let changed = false;
        let room = MAX_BLOCKS_PER_SLIDE - blocks.length;
        const out: unknown[] = [];
        for (const b of blocks) {
            if (isPattern(b)) {
                const n = normalisePatternBlock(b);
                if (n.pattern) out.push(n.pattern);
                else { out.push(...n.fallback); changed = true; }
                if (n.pattern && n.pattern !== b) changed = true;
                continue;
            }
            if (b && typeof b === 'object' && (b as { kind?: unknown }).kind === 'bar-chart') {
                const charts = normaliseBarChart(b as Record<string, unknown>, room > 0);
                room -= charts.length - 1;
                out.push(...charts);
                if (charts.length !== 1 || charts[0] !== b) changed = true;
                continue;
            }
            if (b && typeof b === 'object' && (b as { kind?: unknown }).kind === 'two-column') {
                const c = b as { left?: unknown; right?: unknown };
                const left = fixList(c.left);
                const right = fixList(c.right);
                if (left !== c.left || right !== c.right) { out.push({ ...c, left, right }); changed = true; continue; }
            }
            out.push(b);
        }
        return changed ? out : blocks;
    };
    const deck = value as { slides: unknown[] };
    let changed = false;
    const slides = deck.slides.map((s) => {
        if (!s || typeof s !== 'object') return s;
        const blocks = (s as { blocks?: unknown }).blocks;
        const fixed = fixList(blocks);
        if (fixed === blocks) return s;
        changed = true;
        return { ...(s), blocks: fixed };
    });
    return changed ? { ...deck, slides } : value;
}

/** Which exhibit blocks the policy lets through (plan §7): both default off. */
export interface ExhibitGate { timeline: boolean; tree: boolean }

/**
 * Timeline and tree blocks degrade, never reject (plan §7.3): a block that does not fit its shape
 * is replaced by its lossless fallback before strict validation, and while the policy member is off
 * the block is shown as plain blocks (a table of every milestone, an indented list of every node).
 * A deck without timeline or tree blocks is returned as is, so the off path is byte-identical.
 * Also returns warnings (a reorder, a degrade) for the caller to log.
 */
export function normaliseExhibits(value: unknown, gate: ExhibitGate, evidence?: readonly EvidenceSpan[]): { value: unknown; warnings: string[] } {
    const warnings: string[] = [];
    if (!value || typeof value !== 'object' || !Array.isArray((value as { slides?: unknown }).slides)) return { value, warnings };
    const kindOf = (b: unknown): unknown => (b && typeof b === 'object' ? (b as { kind?: unknown }).kind : undefined);
    const isExhibit = (b: unknown): boolean => kindOf(b) === 'timeline' || kindOf(b) === 'tree';
    const deckRaw = value as { slides: unknown[]; temporalRefs?: unknown; textRefs?: unknown };
    // A stored `verified` state is a claim: the references are re-verified against the evidence, or counted unverified without it.
    const refs = resolveDeckRefs(deckRaw, evidence);
    const fixList = (blocks: unknown): unknown => {
        if (!Array.isArray(blocks)) return blocks;
        if (!blocks.some((b) => isExhibit(b) || kindOf(b) === 'two-column')) return blocks;
        let changed = false;
        const out: unknown[] = [];
        for (const b of blocks) {
            if (kindOf(b) === 'timeline') {
                const n = normaliseTimelineBlock(b, refs);
                warnings.push(...n.warnings);
                if (n.block && gate.timeline) { out.push(n.block); if (n.block !== b) changed = true; }
                else {
                    out.push(...(n.block ? timelineTableBlocks(n.block) : n.fallback));
                    changed = true;
                }
                continue;
            }
            if (kindOf(b) === 'tree') {
                const n = normaliseTreeBlock(b);
                warnings.push(...n.warnings);
                if (n.tree && gate.tree) { out.push(n.tree); if (n.tree !== b) changed = true; }
                else { out.push(...(n.tree ? treeListBlocks(n.tree.nodes, n.tree.edges) : n.fallback)); changed = true; }
                continue;
            }
            if (kindOf(b) === 'two-column') {
                const c = b as { left?: unknown; right?: unknown };
                const left = fixList(c.left);
                const right = fixList(c.right);
                if (left !== c.left || right !== c.right) { out.push({ ...c, left, right }); changed = true; continue; }
            }
            out.push(b);
        }
        return changed ? out : blocks;
    };
    let changed = false;
    const slides = deckRaw.slides.map((s) => {
        if (!s || typeof s !== 'object') return s;
        const blocks = (s as { blocks?: unknown }).blocks;
        const fixed = fixList(blocks);
        if (fixed === blocks) return s;
        changed = true;
        return { ...(s), blocks: fixed };
    });
    return { value: changed ? { ...deckRaw, slides } : value, warnings };
}

// ── Inferred types ───────────────────────────────────────────────────────────

export type LeafBlock = z.infer<typeof LeafBlockSchema>;
export type Block = z.infer<typeof BlockSchema>;
export type SlideType = z.infer<typeof SlideTypeSchema>;
export type SlideIr = z.infer<typeof SlideIrSchema>;
export type SlideDeckIr = z.infer<typeof SlideDeckIrSchema>;

/** Pick a readable text colour (6-hex, no `#`) for a given background hex by
 *  perceptual luminance — used by both renderers when a slide carries a custom
 *  `background`, so "white background" never leaves white text invisible. */
export function contrastTextColor(hex: string): string {
    const h = hex.replace('#', '');
    const r = parseInt(h.slice(0, 2), 16) || 0;
    const g = parseInt(h.slice(2, 4), 16) || 0;
    const b = parseInt(h.slice(4, 6), 16) || 0;
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.6 ? '1a1a2e' : 'ffffff';
}

/** Brand icons are drawn light on a dark slide: a dark background override, else the brand-dark title/section/closing. */
export function isDarkSlide(slide: { type: string; background?: string }): boolean {
    return slide.background ? contrastTextColor(slide.background) === 'ffffff' : slide.type !== 'content';
}

/**
 * Strip a leading list-marker glyph the LLM sometimes prepends to a bullet
 * item (e.g. a polish pass adding decorative "◆ "). The renderers already draw
 * their own marker (CSS `<li>` / native PPTX bullet), so a literal prefix
 * produces a double bullet ("• ◆ text"). Removes one leading marker glyph +
 * its trailing whitespace; leaves the text otherwise untouched.
 */
export function stripBulletPrefix(text: string): string {
    return text.replace(/^\s*[•◆▪‣·●○■□–—*-]+\s+/u, '');
}

/** A per-block downgrade surfaced by either renderer (plan H3/M2). */
export interface FidelityNotice {
    slideIndex: number;
    blockKind: Block['kind'];
    severity: 'info' | 'substantive';
    description: string;
}

/**
 * Validate an untrusted value as a `SlideDeckIr`. Returns `Result` (never
 * throws) so the LLM-boundary caller can fall back to the legacy HTML path.
 * Enforces the deck-byte cap before schema work to bound memory (plan M3).
 *
 * SECURITY CONTRACT (audit H3): this is **structural** validation only — it
 * checks shape, caps, and field formats, and intentionally permits raw `svg`
 * markup / `custom.html` (their presence is structurally valid). **Content
 * sanitization is owned by the renderers**, which is where the trust boundary
 * sits: `irToHtml` runs `sanitizeSvgMarkup` on every `svg` block + strips
 * dangerous markup from `custom.html`, and its output additionally re-enters
 * the central `sanitizePresentation` allowlist at the service before reaching
 * the preview; `irToPptx` embeds only sanitized SVG and never executes
 * `custom.html` (it rasterizes/placeholders). A validated deck is therefore
 * NOT "safe to inject" on its own — render it through the IR renderers.
 */
/**
 * What a deck is validated against. `policy` is REQUIRED (null = every exhibit off): a caller that
 * forgot it silently degraded every timeline and tree to its fallback (consolidated review, designer pass).
 */
export interface DeckValidation {
    readonly policy: Pick<PresentationFeaturePolicy, 'timeline' | 'tree'> | null;
    readonly evidence?: readonly EvidenceSpan[];
}

export function validateDeckIr(value: unknown, options: DeckValidation): Result<SlideDeckIr> {
    let bytes: number;
    try {
        bytes = utf8Bytes(value);
    } catch {
        return err('deck is not serializable');
    }
    if (bytes > MAX_DECK_BYTES) {
        return err(`deck exceeds ${MAX_DECK_BYTES} byte cap (${bytes})`);
    }
    const exhibits = normaliseExhibits(normaliseBlocks(value), { timeline: options.policy?.timeline === true, tree: options.policy?.tree === true }, options.evidence);
    const parsed = SlideDeckIrSchema.safeParse(exhibits.value);
    if (!parsed.success) {
        const first = parsed.error.issues[0];
        const path = first?.path?.join('.') ?? '';
        return err(`invalid deck IR${path ? ` at ${path}` : ''}: ${first?.message ?? 'unknown'}`);
    }
    return ok(parsed.data);
}
