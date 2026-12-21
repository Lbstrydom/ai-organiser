/**
 * Pattern blocks (plan §6, §6.1 wave 1): one IR leaf block `{ kind: 'pattern', pattern, ... }`
 * per consulting pattern. The IR schema accepts the block loosely (every pattern field
 * optional, so it stays a plain ZodObject for the block union); this module owns the strict
 * per-pattern shape, the lossless fallback to existing blocks, and the text walk the checks
 * use. Schemas degrade, never reject: a pattern block that does not fit its shape is turned
 * into its fallback by `normalisePatternBlock`, never dropped.
 */

import { z } from 'zod';
import type { LeafBlock } from './slideIr';

/** Wave 1 (PR 3). Wave 2 joins in PR 7. */
export const WAVE1_PATTERNS = [
    'key-figure', 'kpi-row', 'chevron-process', 'from-to', 'status-cards',
    'comparison-columns', 'options-recommendation', 'pros-cons', 'next-steps',
] as const;
export type PatternId = typeof WAVE1_PATTERNS[number];

/** Closed status vocabulary (§2.3); a card with no accepted status shows no mark. */
export const STATUS_WORDS = ['on-track', 'at-risk', 'off-track', 'done', 'not-started'] as const;
export type StatusWord = typeof STATUS_WORDS[number];

/** Direction of a KPI change; shown as a shape AND a word, never colour alone (§6.1 rule 5). */
export const DIRECTIONS = ['up', 'down', 'flat'] as const;
export type Direction = typeof DIRECTIONS[number];

const MAX_PATTERN_TEXT = 400;
const textValue = z.string().min(1).max(MAX_PATTERN_TEXT);

/** A text with optional provenance: the designer's item reference and the evidence ids it carries. */
export const PatternTextSchema = z.object({
    text: textValue,
    itemId: z.string().min(1).max(80).optional(),
    evidenceIds: z.array(z.string().min(1).max(80)).max(12).optional(),
}).strict();
export type PatternText = z.infer<typeof PatternTextSchema>;

const pt = PatternTextSchema;
const kind = z.literal('pattern');

const keyFigure = z.object({
    kind, pattern: z.literal('key-figure'),
    figure: z.object({ value: pt, label: pt, bindingId: z.string().min(1).max(80).optional() }).strict(),
    lines: z.array(pt).max(3),
}).strict();

const kpiRow = z.object({
    kind, pattern: z.literal('kpi-row'),
    tiles: z.array(z.object({
        value: pt, label: pt, delta: pt.optional(), direction: z.enum(DIRECTIONS).optional(),
    }).strict()).min(3).max(5),
}).strict();

const chevronProcess = z.object({
    kind, pattern: z.literal('chevron-process'),
    steps: z.array(z.object({ label: pt, detail: pt.optional() }).strict()).min(3).max(6),
}).strict();

const fromTo = z.object({
    kind, pattern: z.literal('from-to'),
    header: z.object({ from: pt, to: pt }).strict().optional(),
    rows: z.array(z.object({ from: pt, to: pt }).strict()).min(2).max(5),
}).strict();

const statusCards = z.object({
    kind, pattern: z.literal('status-cards'),
    cards: z.array(z.object({ title: pt, status: z.enum(STATUS_WORDS).optional(), note: pt.optional() }).strict()).min(2).max(6),
}).strict();

const comparisonColumns = z.object({
    kind, pattern: z.literal('comparison-columns'),
    options: z.array(pt).min(2).max(4),
    attributes: z.array(z.object({ label: pt, cells: z.array(pt).min(2).max(4) }).strict()).min(2).max(6),
}).strict();

const optionsRecommendation = z.object({
    kind, pattern: z.literal('options-recommendation'),
    options: z.array(z.object({ name: pt, points: z.array(pt).min(1).max(3), recommended: z.boolean().optional() }).strict()).min(2).max(4),
    rationale: pt.optional(),
}).strict();

const prosCons = z.object({
    kind, pattern: z.literal('pros-cons'),
    subject: pt.optional(),
    pros: z.array(pt).min(1).max(5),
    cons: z.array(pt).min(1).max(5),
}).strict();

const nextSteps = z.object({
    kind, pattern: z.literal('next-steps'),
    steps: z.array(z.object({ action: pt, owner: pt.optional(), date: pt.optional() }).strict()).min(2).max(7),
}).strict();

export const PatternBlockSchema = z.discriminatedUnion('pattern', [
    keyFigure, kpiRow, chevronProcess, fromTo, statusCards, comparisonColumns, optionsRecommendation, prosCons, nextSteps,
]);
export type PatternBlock = z.infer<typeof PatternBlockSchema>;
export type PatternOf<P extends PatternId> = Extract<PatternBlock, { pattern: P }>;

/**
 * The loose IR member: what `slideIr` puts in the block union. Every pattern field is
 * optional here; the deck check (`checkPatternBlock`) applies the strict shape above.
 */
export const LoosePatternBlockSchema = z.object({
    kind,
    pattern: z.string().min(1).max(40),
    figure: z.unknown().optional(),
    lines: z.unknown().optional(),
    tiles: z.unknown().optional(),
    steps: z.unknown().optional(),
    header: z.unknown().optional(),
    rows: z.unknown().optional(),
    cards: z.unknown().optional(),
    options: z.unknown().optional(),
    attributes: z.unknown().optional(),
    rationale: z.unknown().optional(),
    subject: z.unknown().optional(),
    pros: z.unknown().optional(),
    cons: z.unknown().optional(),
}).strict();

export function isPatternId(v: unknown): v is PatternId {
    return typeof v === 'string' && (WAVE1_PATTERNS as readonly string[]).includes(v);
}

/** The strict pattern, or null when the block does not fit its pattern's shape. */
export function parsePatternBlock(block: unknown): PatternBlock | null {
    const r = PatternBlockSchema.safeParse(block);
    return r.success ? r.data : null;
}

// ── Text walk ───────────────────────────────────────────────────────────────

/** Every PatternText of a block in reading order (checks, grounding, the fallback). */
export function patternTexts(b: PatternBlock): PatternText[] {
    switch (b.pattern) {
        case 'key-figure': return [b.figure.value, b.figure.label, ...b.lines];
        case 'kpi-row': return b.tiles.flatMap((t) => [t.value, t.label, ...(t.delta ? [t.delta] : [])]);
        case 'chevron-process': return b.steps.flatMap((s) => [s.label, ...(s.detail ? [s.detail] : [])]);
        case 'from-to': return [...(b.header ? [b.header.from, b.header.to] : []), ...b.rows.flatMap((r) => [r.from, r.to])];
        case 'status-cards': return b.cards.flatMap((c) => [c.title, ...(c.note ? [c.note] : [])]);
        case 'comparison-columns': return [...b.options, ...b.attributes.flatMap((a) => [a.label, ...a.cells])];
        case 'options-recommendation': return [...b.options.flatMap((o) => [o.name, ...o.points]), ...(b.rationale ? [b.rationale] : [])];
        case 'pros-cons': return [...(b.subject ? [b.subject] : []), ...b.pros, ...b.cons];
        case 'next-steps': return b.steps.flatMap((s) => [s.action, ...(s.owner ? [s.owner] : []), ...(s.date ? [s.date] : [])]);
    }
}

/** Every string a loose (possibly malformed) pattern block carries, in document order. */
export function looseTexts(block: unknown): string[] {
    const out: string[] = [];
    const walk = (v: unknown, key?: string): void => {
        if (typeof v === 'string') { if (key !== 'kind' && key !== 'pattern' && key !== 'direction' && key !== 'status' && key !== 'itemId' && key !== 'bindingId') out.push(v); return; }
        if (Array.isArray(v)) { v.forEach((x) => walk(x)); return; }
        if (v && typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>)) { if (k !== 'evidenceIds') walk(x, k); }
    };
    walk(block);
    return out.map((s) => s.trim()).filter((s) => s.length > 0);
}

// ── Lossless fallback (§6: degrade, never reject) ────────────────────────────

const STATUS_LABEL: Record<StatusWord, string> = {
    'on-track': 'On track', 'at-risk': 'At risk', 'off-track': 'Off track', 'done': 'Done', 'not-started': 'Not started',
};
export function statusLabel(s: StatusWord): string { return STATUS_LABEL[s]; }

const DIRECTION_GLYPH: Record<Direction, string> = { up: '▲', down: '▼', flat: '▶' };
export function directionGlyph(d: Direction): string { return DIRECTION_GLYPH[d]; }

const t = (p: PatternText): string => p.text;
const MAX_TABLE_COLUMNS = 8;

/**
 * The pattern's fallback in existing IR blocks, keeping every text (§6.1 "Fallback" column).
 * Used for an over- or under-range pattern, by renderers that predate a pattern, and by
 * `normalisePatternBlock` for a block whose shape is broken.
 */
export function patternFallback(b: PatternBlock): LeafBlock[] {
    switch (b.pattern) {
        case 'key-figure':
            return [
                { kind: 'stat-grid', cards: [{ value: t(b.figure.value), label: t(b.figure.label) }] },
                ...(b.lines.length > 0 ? [{ kind: 'bullets' as const, items: b.lines.map(t) }] : []),
            ];
        case 'kpi-row':
            return [{ kind: 'stat-grid', cards: b.tiles.slice(0, 6).map((x) => ({
                value: t(x.value),
                label: x.delta ? `${t(x.label)} (${x.direction ? `${directionGlyph(x.direction)} ` : ''}${t(x.delta)})` : t(x.label),
            })) }];
        case 'chevron-process':
            return [{ kind: 'process-flow', steps: b.steps.slice(0, 8).map((s) => ({ title: t(s.label), ...(s.detail ? { sub: t(s.detail) } : {}) })) }];
        case 'from-to':
            return [{ kind: 'table', headers: [b.header ? t(b.header.from) : 'From', b.header ? t(b.header.to) : 'To'], rows: b.rows.map((r) => [t(r.from), t(r.to)]) }];
        case 'status-cards':
            return [{ kind: 'table', headers: ['Workstream', 'Status', 'Note'], rows: b.cards.map((c) => [t(c.title), c.status ? statusLabel(c.status) : '—', c.note ? t(c.note) : '—']) }];
        case 'comparison-columns': {
            const headers = ['', ...b.options.map(t)].slice(0, MAX_TABLE_COLUMNS);
            return [{ kind: 'table', headers: headers.map((h) => h || 'Attribute'), rows: b.attributes.map((a) => [t(a.label), ...b.options.map((_, i) => (a.cells[i] ? t(a.cells[i]) : '—'))].slice(0, MAX_TABLE_COLUMNS)) }];
        }
        case 'options-recommendation':
            return [
                { kind: 'table', headers: ['Option', 'Points'], rows: b.options.map((o) => [o.recommended ? `${t(o.name)} (recommended)` : t(o.name), o.points.map(t).join('; ')]) },
                ...(b.rationale ? [{ kind: 'callout' as const, text: t(b.rationale) }] : []),
            ];
        case 'pros-cons': {
            const n = Math.max(b.pros.length, b.cons.length);
            const rows = Array.from({ length: n }, (_, i) => [b.pros[i] ? t(b.pros[i]) : '—', b.cons[i] ? t(b.cons[i]) : '—']);
            return [
                ...(b.subject ? [{ kind: 'subhead' as const, text: t(b.subject) }] : []),
                { kind: 'table', headers: ['Pros', 'Cons'], rows },
            ];
        }
        case 'next-steps':
            return [{ kind: 'bullets', items: b.steps.map((s) => [t(s.action), s.owner ? t(s.owner) : '', s.date ? t(s.date) : ''].filter(Boolean).join(' — ')) }];
    }
}

/**
 * A loose pattern block as rendered blocks: the strict pattern itself when it fits, else
 * a bullets block with every text it carries (unknown pattern or broken shape). Never empty
 * unless the block carried no text at all.
 */
export function normalisePatternBlock(block: unknown): { pattern: PatternBlock | null; fallback: LeafBlock[] } {
    const strict = parsePatternBlock(block);
    if (strict) return { pattern: strict, fallback: patternFallback(strict) };
    const texts = looseTexts(block).slice(0, 12);
    return { pattern: null, fallback: texts.length > 0 ? [{ kind: 'bullets', items: texts }] : [] };
}
