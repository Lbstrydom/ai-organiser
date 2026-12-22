/**
 * ConsultantStoryboard — the SEMANTIC layer above the presentational `SlideDeckIr`
 * (plan: consultant-quality-slides, Cluster A). This is the "ghost deck" / dot-dash:
 * the deck thesis + per-slide so-what action titles, MECE roles, evidence bindings,
 * and a typed `visual_data` payload. It is the SINGLE source of truth for message +
 * structure; the renderer (`translateStoryboardToIr`) is a faithful translator that
 * cannot re-decide the message.
 *
 * Every quantified value carries its `evidence_span_id` (grounding validates chart
 * data, not just titles). `visual_data.type` === `suggested_visual` (a refine), so the
 * declared visual and its payload can never disagree.
 *
 * Mirrors slideIr.ts conventions: `.strict()` objects (a hallucinated field → a
 * validation error → repair/fallback, never silent strip) + `z.infer` exports +
 * a `parse…FromResponse(): Result<T>` boundary.
 */
import { z } from 'zod';
import type { Result } from '../../core/result';
import { ok, err } from '../../core/result';
import { tryExtractJson } from '../../utils/responseParser';
import { normaliseOutline, outlineMessage } from './outlineItems';
import type { OutlineLine } from './outlineItems';

export const STORYBOARD_SCHEMA_VERSION = 1;

const MAX_TEXT = 800;     // labels / titles / cells — short by nature
const MAX_PROSE = 1500;   // core_message / thesis — the supporting paragraph
export const MAX_SLIDES = 40; // SSOT for the per-deck slide ceiling (schema + service + UI cap)
const MAX_SERIES_POINTS = 30;
const MAX_CITED = 40;     // sources one slide may cite; more are left off, never a dead outline

/** A bounded string that TRUNCATES at a word boundary (with an ellipsis) instead of
 *  HARD-FAILING the whole storyboard on a length overage. Consultant `core_message`s
 *  routinely run past a tight cap, and every repair re-emitted an equally long one —
 *  a hard `.max()` killed the ENTIRE generation (live 2026-06-08, `slides.N.core_message:
 *  Too big`). Truncation degrades one field gracefully instead. */
function boundedText(max: number) {
    return z.string().min(1).transform((s) => truncateAtWord(s, max));
}

function truncateAtWord(s: string, max: number): string {
    {
        if (s.length <= max) return s;
        let cut = s.slice(0, max).replace(/\s+\S*$/, '').trimEnd();
        if (!cut) cut = s.slice(0, max).trimEnd();
        // Re-balance the two common inline markdown markers cut mid-pair, so a dangling
        // **bold or `code opener can't bleed formatting into the rest of the slide (Gemini G2).
        for (const marker of ['**', '`']) {
            if ((cut.split(marker).length - 1) % 2 === 1) cut += marker;
        }
        return cut + '…';
    }
}
const text = boundedText(MAX_TEXT);
const prose = boundedText(MAX_PROSE);
const spanId = z.string().min(1).max(120);

// ── Evidence catalog ─────────────────────────────────────────────────────────
// Spans are DERIVED from the existing resolved-source pipeline (not invented).
// `char_range` is relative to the resolved source text; `source_ref` names the
// origin (file path / url). The generator must cite real `id`s — selfCheck rejects
// any `evidence_span_id` not in the catalog (no dangling refs).
export const evidenceSpanSchema = z.object({
    id: spanId,
    source_ref: z.string().min(1).max(512),
    text: z.string().min(1).max(4000),
    char_range: z.tuple([z.number().int().min(0), z.number().int().min(0)]).optional(),
    value: z.string().max(120).optional(),
    /** The headings the text stands under in its source (absent in catalogues stored before it existed). */
    section: z.string().max(300).optional(),
    /** The span starts in the middle of a line that began in the one before it. */
    continues: z.boolean().optional(),
}).strict();
export type EvidenceSpan = z.infer<typeof evidenceSpanSchema>;

// ── Slide roles (MECE storyline arc) ─────────────────────────────────────────
export const slideRoleSchema = z.enum(['context', 'problem', 'insight', 'recommendation', 'proof']);
export type SlideRole = z.infer<typeof slideRoleSchema>;

// ── Per-type visual_data payloads (§2a — the COMPLETE contract) ──────────────
// Each numeric value carries its evidence_span_id so grounding validates the data.
const num = z.number();

const lineVisual = z.object({
    type: z.literal('line'),
    series: z.array(z.object({
        label: text,
        unit: text.optional(),
        points: z.array(z.object({ x: text, y: num, evidence_span_id: spanId }).strict()).min(2).max(MAX_SERIES_POINTS),
    }).strict()).min(1).max(6),
}).strict();

const waterfallVisual = z.object({
    type: z.literal('waterfall'),
    unit: text.optional(),
    base: z.object({ label: text, value: num, evidence_span_id: spanId }).strict(),
    deltas: z.array(z.object({ label: text, value: num, evidence_span_id: spanId }).strict()).min(1).max(12),
    total: z.object({ label: text }).strict().optional(),
}).strict();

const axisSchema = z.object({ label: text, low_label: text, high_label: text }).strict();
const twoByTwoVisual = z.object({
    type: z.literal('2x2'),
    x_axis: axisSchema,
    y_axis: axisSchema,
    items: z.array(z.object({
        label: text,
        quadrant: z.enum(['tl', 'tr', 'bl', 'br']),
        evidence_span_id: spanId.optional(),
    }).strict()).min(1).max(16),
}).strict();

const pyramidVisual = z.object({
    type: z.literal('pyramid'),
    levels: z.array(z.object({ label: text, detail: text.optional() }).strict()).min(2).max(6),
}).strict();

const harveyVisual = z.object({
    type: z.literal('harvey'),
    columns: z.array(text).min(1).max(8),
    rows: z.array(z.object({
        label: text,
        ratings: z.array(z.number().int().min(0).max(4)).min(1).max(8),
        evidence_span_id: spanId.optional(),
    }).strict()).min(1).max(12),
}).strict();

const barVisual = z.object({
    type: z.literal('bar'),
    unit: text.optional(),
    items: z.array(z.object({ label: text, value: num, evidence_span_id: spanId }).strict()).min(1).max(12),
}).strict();

const tableVisual = z.object({
    type: z.literal('table'),
    columns: z.array(text).min(1).max(8),
    rows: z.array(z.object({
        cells: z.array(z.object({ text, value: text.optional(), evidence_span_id: spanId.optional() }).strict()).min(1).max(8),
    }).strict()).min(1).max(20),
}).strict();

// Visuals with no numeric payload (the storyboard still declares them; translation
// pulls their content from the slide's core_message / bullets).
const proseVisual = z.object({
    type: z.enum(['bullets', 'stat-grid', 'process-flow', 'none']),
}).strict();

export const visualDataSchema = z.discriminatedUnion('type', [
    lineVisual, waterfallVisual, twoByTwoVisual, pyramidVisual, harveyVisual, barVisual, tableVisual, proseVisual,
]);
export type VisualData = z.infer<typeof visualDataSchema>;

export const suggestedVisualSchema = z.enum([
    'line', 'waterfall', '2x2', 'pyramid', 'harvey', 'bar', 'table', 'bullets', 'stat-grid', 'process-flow', 'none',
]);
export type SuggestedVisual = z.infer<typeof suggestedVisualSchema>;

// ── Storyboard slide + deck ──────────────────────────────────────────────────
/**
 * The slide's items, one per line (outline content contract, `outlineItems.ts`). Present only when
 * the outline was written under the contract (the designer is on); absent, the slide is exactly
 * as before. Normalised, never rejected: lines are bounded, too-deep nesting is kept one level up.
 */
const pointsField = z.unknown().transform((v): OutlineLine[] => normaliseOutline(v).lines).optional();

/** With items, the core message is DERIVED from them (one display line per item), so the two can never disagree. */
function withDerivedMessage(v: unknown): unknown {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
    const o = v as Record<string, unknown>;
    if (!Array.isArray(o.points) || o.points.length === 0) return v;
    const out: Record<string, unknown> = { ...o };
    // Under the content contract a visual the data cannot carry is NOT dropped silently: the slide
    // records what was asked for, and the outline check says so (consultantAuditService).
    const vd = o.visual_data as { type?: unknown } | undefined;
    if (vd && typeof vd.type === 'string' && !visualDataSchema.safeParse(vd).success) out.visual_dropped = vd.type.slice(0, 20);
    // A placeholder that passes the field's check; the transform replaces it from the items.
    if (!(typeof o.core_message === 'string' && o.core_message.trim())) out.core_message = '…';
    return out;
}

const storyboardSlideObject = z.object({
    id: z.string().min(1).max(80),
    role: slideRoleSchema,
    /** The so-what. Verb-bearing; quantified WHERE the data supports it; NOT a label. */
    action_title: text,
    core_message: prose,
    /** ids into the deck's evidence catalog backing the title's claims. */
    evidence_span_ids: z.array(spanId).transform((ids) => ids.slice(0, MAX_CITED)).default([]),
    suggested_visual: suggestedVisualSchema,
    // SYSTEMATIC FINISHER (2026-06-08): any visual_data too malformed to render
    // (e.g. a line with <2 points, a harvey with >8 columns, a missing required
    // field) DEGRADES to a prose 'bullets' visual instead of hard-failing the whole
    // storyboard — the slide keeps its action_title + core_message, just loses the
    // chart. This is the belt-and-braces that ends the per-constraint whack-a-mole:
    // we no longer chase each new visual schema rule the LLM occasionally violates.
    visual_data: visualDataSchema.catch({ type: 'bullets' as const }),
    points: pointsField,
    /** Content contract only: the visual the model asked for whose data could not be used (shown in the outline check). */
    visual_dropped: z.string().max(20).optional(),
}).strict().transform((s) => {
    // COERCE ragged table/harvey rows to the declared column count instead of
    // HARD-FAILING the whole storyboard (was a rejecting superRefine — too strict).
    // The LLM routinely emits a row whose cell/rating count ≠ columns and every
    // repair reproduces it (live 2026-06-08: "harvey row 0 has 3 ratings but 4
    // columns"). The header is authoritative: pad short rows (em-dash cell / 0
    // rating), truncate long ones. The downstream translator already pads ragged
    // rows, so this just stops a fixable mismatch from killing generation.
    const v = s.visual_data;
    if (v.type === 'table') {
        const n = v.columns.length;
        v.rows = v.rows.map((r) => {
            const cells = r.cells.slice(0, n);
            while (cells.length < n) cells.push({ text: '—' });
            return { ...r, cells };
        });
    } else if (v.type === 'harvey') {
        const n = v.columns.length;
        v.rows = v.rows.map((r) => {
            const ratings = r.ratings.slice(0, n);
            while (ratings.length < n) ratings.push(0);
            return { ...r, ratings };
        });
    }
    // RECONCILE suggested_visual to the (possibly .catch-degraded) visual type instead
    // of HARD-FAILING a mismatch (was a rejecting .refine) — the data type is
    // authoritative; the label just follows. The translator reads visual_data.type.
    s.suggested_visual = s.visual_data.type;
    if (s.points !== undefined) {
        if (s.points.length === 0) delete s.points;
        else s.core_message = truncateAtWord(outlineMessage(s.points, s.id), MAX_PROSE);
    }
    return s;
});
export const storyboardSlideSchema = z.preprocess(withDerivedMessage, storyboardSlideObject);
export type StoryboardSlide = z.infer<typeof storyboardSlideObject>;

export const consultantStoryboardSchema = z.object({
    schemaVersion: z.literal(STORYBOARD_SCHEMA_VERSION).default(STORYBOARD_SCHEMA_VERSION),
    thesis: prose,
    sections: z.array(z.object({ label: text, slide_ids: z.array(z.string()).min(1) }).strict()).optional(),
    slides: z.array(storyboardSlideSchema).min(1).max(MAX_SLIDES),
}).strict().superRefine((sb, ctx) => {
    // M4/M15: slide ids must be unique, and every section slide_id must exist.
    const ids = new Set<string>();
    sb.slides.forEach((s, i) => {
        if (ids.has(s.id)) ctx.addIssue({ code: 'custom', message: `duplicate slide id "${s.id}"`, path: ['slides', i, 'id'] });
        ids.add(s.id);
    });
    sb.sections?.forEach((sec, si) => {
        sec.slide_ids.forEach((id, idi) => {
            if (!ids.has(id)) ctx.addIssue({ code: 'custom', message: `section references unknown slide id "${id}"`, path: ['sections', si, 'slide_ids', idi] });
        });
    });
});
export type ConsultantStoryboard = z.infer<typeof consultantStoryboardSchema>;

/** Zero-width chars (ZWSP/ZWNJ/ZWJ/BOM) never carry meaning in storyboard content
 *  and otherwise ACCUMULATE across revision cycles (Gemini-gate): the prompt builder
 *  defangs `<` with a ZWSP, the LLM copies unchanged slides verbatim, and the echoed
 *  ZWSP re-enters the stored storyboard → re-defanged next cycle. Strip them at the
 *  parse boundary so the in-memory storyboard + rendered deck stay clean. */
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;
function stripZeroWidthDeep(value: unknown): unknown {
    if (typeof value === 'string') return value.replace(ZERO_WIDTH_RE, '');
    if (Array.isArray(value)) return value.map(stripZeroWidthDeep);
    if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) out[k] = stripZeroWidthDeep(v);
        return out;
    }
    return value;
}

/** Validate an already-parsed object against the storyboard schema (e.g. a
 *  persisted snapshot being restored). Same strict Zod gate as the LLM parser. */
export function validateStoryboard(value: unknown): Result<ConsultantStoryboard> {
    const parsed = consultantStoryboardSchema.safeParse(stripZeroWidthDeep(value));
    if (!parsed.success) {
        const first = parsed.error.issues[0];
        return err(`storyboard: schema validation failed — ${first.path.join('.')}: ${first.message}`);
    }
    return ok(parsed.data);
}

/**
 * Parse + validate an LLM storyboard response. Mirrors `parseIrFromResponse`:
 * tolerant JSON extraction (direct → fence → object-search) then a strict Zod
 * gate. Returns `Result` — the caller repairs/falls back on `err`.
 */
export function parseStoryboardFromResponse(raw: string): Result<ConsultantStoryboard> {
    const extracted = tryExtractJson(raw);
    if (!extracted) return err('storyboard: no JSON object found in response');
    const parsed = consultantStoryboardSchema.safeParse(stripZeroWidthDeep(extracted));
    if (!parsed.success) {
        const first = parsed.error.issues[0];
        return err(`storyboard: schema validation failed — ${first.path.join('.')}: ${first.message}`);
    }
    return ok(parsed.data);
}
