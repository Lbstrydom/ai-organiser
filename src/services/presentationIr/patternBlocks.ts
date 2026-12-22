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
import type { PresentationFeaturePolicy } from './featurePolicy';

/** Wave 1 (PR 3). */
export const WAVE1_PATTERNS = [
    'key-figure', 'kpi-row', 'chevron-process', 'from-to', 'status-cards',
    'comparison-columns', 'options-recommendation', 'pros-cons', 'next-steps',
] as const;
/** Wave 2 (PR 7), the four that need no timeline or tree block. */
export const WAVE2_PATTERNS = ['before-after', 'agenda', 'quote', 'risk-matrix'] as const;
export const ALL_PATTERNS = [...WAVE1_PATTERNS, ...WAVE2_PATTERNS] as const;
export type PatternId = typeof ALL_PATTERNS[number];

/** Three-step scale of a risk's likelihood and impact (§6.1 row 14). */
export const RISK_LEVELS = ['low', 'medium', 'high'] as const;
export type RiskLevel = typeof RISK_LEVELS[number];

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

const beforeAfter = z.object({
    kind, pattern: z.literal('before-after'),
    header: z.object({ before: pt, after: pt }).strict().optional(),
    before: z.array(pt).min(1).max(5),
    after: z.array(pt).min(1).max(5),
}).strict();

const agenda = z.object({
    kind, pattern: z.literal('agenda'),
    sections: z.array(z.object({ title: pt, current: z.boolean().optional() }).strict()).min(3).max(8),
}).strict();

/** A quote is at most 240 characters (§6.1 row 13). */
const MAX_QUOTE = 240;
const quoteText = PatternTextSchema.extend({ text: z.string().min(1).max(MAX_QUOTE) });
const quote = z.object({
    kind, pattern: z.literal('quote'),
    quotes: z.array(z.object({ text: quoteText, attribution: pt.optional() }).strict()).min(1).max(2),
}).strict();

const riskMatrix = z.object({
    kind, pattern: z.literal('risk-matrix'),
    risks: z.array(z.object({ label: pt, likelihood: z.enum(RISK_LEVELS), impact: z.enum(RISK_LEVELS) }).strict()).min(2).max(8),
}).strict();

export const PatternBlockSchema = z.discriminatedUnion('pattern', [
    keyFigure, kpiRow, chevronProcess, fromTo, statusCards, comparisonColumns, optionsRecommendation, prosCons, nextSteps,
    beforeAfter, agenda, quote, riskMatrix,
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
    before: z.unknown().optional(),
    after: z.unknown().optional(),
    sections: z.unknown().optional(),
    quotes: z.unknown().optional(),
    risks: z.unknown().optional(),
}).strict();

export function isPatternId(v: unknown): v is PatternId {
    return typeof v === 'string' && (ALL_PATTERNS as readonly string[]).includes(v);
}

/** Keys whose string value is a closed-vocabulary word or an id, never a PatternText. */
const NON_TEXT_KEYS = new Set(['kind', 'pattern', 'status', 'direction', 'likelihood', 'impact', 'bindingId', 'itemId', 'text']);

/**
 * The IR model may write a pattern's texts as plain strings (the direct-path vocabulary,
 * §2.5): every string that stands where a PatternText belongs becomes `{ text }`.
 */
function coerceTexts(v: unknown, key?: string): unknown {
    if (typeof v === 'string') return key !== undefined && NON_TEXT_KEYS.has(key) ? v : { text: v };
    if (Array.isArray(v)) return v.map((x) => coerceTexts(x));
    if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (typeof o.text === 'string') return v;
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(o)) out[k] = k === 'evidenceIds' || typeof x === 'boolean' ? x : coerceTexts(x, k);
        return out;
    }
    return v;
}

/** The strict pattern, or null when the block does not fit its pattern's shape. */
export function parsePatternBlock(block: unknown): PatternBlock | null {
    const r = PatternBlockSchema.safeParse(block);
    const coerced = r.success ? r : PatternBlockSchema.safeParse(coerceTexts(block));
    return coerced.success ? tidy(coerced.data) : null;
}

/** Shape rules a schema cannot say: one recommendation at most (extra marks go, the first stays, §2.5). */
function tidy(b: PatternBlock): PatternBlock {
    // One current agenda item at most: extra marks go, the first stays.
    if (b.pattern === 'agenda') {
        const cur = b.sections.findIndex((x) => x.current);
        if (cur < 0 || b.sections.every((x, i) => i === cur || !x.current)) return b;
        return { ...b, sections: b.sections.map((x, i) => (i === cur || !x.current ? x : { title: x.title })) };
    }
    if (b.pattern !== 'options-recommendation') return b;
    const first = b.options.findIndex((o) => o.recommended);
    if (first < 0 || b.options.every((o, i) => i === first || !o.recommended)) return b;
    return { ...b, options: b.options.map((o, i) => (i === first || !o.recommended ? o : { name: o.name, points: o.points })) };
}

/**
 * The patterns the IR model may write (§2.5), one line per pattern in the block list. Texts
 * are plain strings here; code turns them into PatternText. Pure function of the id list,
 * so the system prompt stays byte-stable per vocabulary.
 */
const PATTERN_PROMPT_LINES: Record<PatternId, string> = {
    'key-figure': '{ "kind": "pattern", "pattern": "key-figure", "figure": { "value": string, "label": string }, "lines": string[] }   // ONE headline number; 0–3 supporting lines',
    'kpi-row': '{ "kind": "pattern", "pattern": "kpi-row", "tiles": [ { "value": string, "label": string, "delta"?: string, "direction"?: "up"|"down"|"flat" } ] }   // 3–5 KPIs; a delta only when the input states it',
    'chevron-process': '{ "kind": "pattern", "pattern": "chevron-process", "steps": [ { "label": string, "detail"?: string } ] }   // 3–6 ordered steps; label ≤ 24 characters',
    'from-to': '{ "kind": "pattern", "pattern": "from-to", "header"?: { "from": string, "to": string }, "rows": [ { "from": string, "to": string } ] }   // 2–5 current → target pairs',
    'status-cards': '{ "kind": "pattern", "pattern": "status-cards", "cards": [ { "title": string, "status"?: "on-track"|"at-risk"|"off-track"|"done"|"not-started", "note"?: string } ] }   // 2–6 workstreams; a status only when the input states it',
    'comparison-columns': '{ "kind": "pattern", "pattern": "comparison-columns", "options": string[], "attributes": [ { "label": string, "cells": string[] } ] }   // 2–4 options × 2–6 qualitative attributes; one cell per option',
    'options-recommendation': '{ "kind": "pattern", "pattern": "options-recommendation", "options": [ { "name": string, "points": string[], "recommended"?: true } ], "rationale"?: string }   // 2–4 options, 1–3 points each, exactly ONE recommended',
    'pros-cons': '{ "kind": "pattern", "pattern": "pros-cons", "subject"?: string, "pros": string[], "cons": string[] }   // one option; 1–5 points per side',
    'next-steps': '{ "kind": "pattern", "pattern": "next-steps", "steps": [ { "action": string, "owner"?: string, "date"?: string } ] }   // 2–7 actions; owner and date only when the input states them',
    'before-after': '{ "kind": "pattern", "pattern": "before-after", "header"?: { "before": string, "after": string }, "before": string[], "after": string[] }   // two panels describing the state before and after; 1–5 points each',
    'agenda': '{ "kind": "pattern", "pattern": "agenda", "sections": [ { "title": string, "current"?: true } ] }   // 3–8 numbered sections; at most one current',
    'quote': '{ "kind": "pattern", "pattern": "quote", "quotes": [ { "text": string, "attribution"?: string } ] }   // 1–2 verbatim quotes, each copied exactly from the input; ≤ 240 characters',
    'risk-matrix': '{ "kind": "pattern", "pattern": "risk-matrix", "risks": [ { "label": string, "likelihood": "low"|"medium"|"high", "impact": "low"|"medium"|"high" } ] }   // 2–8 risks the input rates',
};

/** Patterns whose placements are judgements: they honour the `judgementVisuals` member (§4.3). */
export function isJudgementPattern(id: string): boolean { return id === 'risk-matrix'; }

/**
 * The patterns the direct path may write (§2.5): the ones that need no storyboard state.
 * `quote` needs a cited span, `risk-matrix` is grounded-only and `agenda` is built by code
 * from storyboard sections, so none of them is offered there.
 */
const DIRECT_EXTRA: readonly PatternId[] = ['before-after'];
export const DIRECT_PATTERNS: readonly PatternId[] = [...WAVE1_PATTERNS, ...DIRECT_EXTRA];

/**
 * The patterns the IR model may write on generate, refine and polish (§2.5): every pattern that
 * needs no storyboard state (`DIRECT_PATTERNS`) while the policy's `patterns` member is on,
 * none otherwise.
 */
export function irPatternVocabulary(policy: PresentationFeaturePolicy | null | undefined): readonly PatternId[] {
    return policy?.patterns ? DIRECT_PATTERNS : [];
}

export function patternPromptLines(patterns: readonly PatternId[]): string[] {
    return patterns.map((p) => `- ${PATTERN_PROMPT_LINES[p]}`);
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
        case 'before-after': return [...(b.header ? [b.header.before, b.header.after] : []), ...b.before, ...b.after];
        case 'agenda': return b.sections.map((s) => s.title);
        case 'quote': return b.quotes.flatMap((q) => [q.text, ...(q.attribution ? [q.attribution] : [])]);
        case 'risk-matrix': return b.risks.map((r) => r.label);
    }
}

/** Every string a loose (possibly malformed) pattern block carries, in document order. */
const LOOSE_LINES_PER_LIST = 12;
/** The IR's longest text (slideIr MAX_TEXT); a longer line splits into its parts, then truncates (audit B-r3 H2). */
const LOOSE_LINE_MAX = 2_048;

function fitLine(parts: string[]): string[] {
    const joined = parts.join(' — ');
    if (joined.length <= LOOSE_LINE_MAX) return joined ? [joined] : [];
    return parts.map((p) => (p.length <= LOOSE_LINE_MAX ? p : `${p.slice(0, LOOSE_LINE_MAX - 1)}…`));
}

/**
 * A pattern that does not fit its shape, as lines: one line per entry (a step, a card, an option),
 * its texts joined with its status and recommendation marks, which are facts the reader needs
 * (audit B-r1 H7); top-level texts are lines of their own.
 */
export function looseLines(block: unknown): string[] {
    if (!block || typeof block !== 'object') return [];
    const lines: string[] = [];
    for (const [k, v] of Object.entries(block as Record<string, unknown>)) {
        if (k === 'kind' || k === 'pattern') continue;
        const entries = Array.isArray(v) ? v : [v];
        for (const e of entries) {
            lines.push(...entryLine(e));
        }
    }
    return lines;
}

function entryLine(e: unknown): string[] {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return fitLine(looseTexts(e));
    const o = e as Record<string, unknown>;
    const parts = looseTexts(o);
    if (typeof o.status === 'string' && (STATUS_WORDS as readonly string[]).includes(o.status)) parts.push(statusLabel(o.status as StatusWord));
    if (o.recommended === true) parts.push('recommended');
    // A risk's placement and the current agenda section are facts too.
    if (typeof o.likelihood === 'string' && (RISK_LEVELS as readonly string[]).includes(o.likelihood)) parts.push(`likelihood ${o.likelihood}`);
    if (typeof o.impact === 'string' && (RISK_LEVELS as readonly string[]).includes(o.impact)) parts.push(`impact ${o.impact}`);
    if (o.current === true) parts.push('current');
    // A KPI's direction is a fact too (audit B-r5 H2).
    if (o.direction === 'up' || o.direction === 'down' || o.direction === 'flat') parts.push(o.direction);
    return fitLine(parts);
}

export function looseTexts(block: unknown): string[] {
    const out: string[] = [];
    const walk = (v: unknown, key?: string): void => {
        if (typeof v === 'string') { if (key !== 'kind' && key !== 'pattern' && key !== 'direction' && key !== 'status' && key !== 'likelihood' && key !== 'impact' && key !== 'itemId' && key !== 'bindingId') out.push(v); return; }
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

const LEVEL_LABEL: Record<RiskLevel, string> = { low: 'Low', medium: 'Medium', high: 'High' };
export function riskLevelLabel(l: RiskLevel): string { return LEVEL_LABEL[l]; }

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
            // As many columns as the widest row, so a cell without its option keeps its text.
            const width = Math.max(b.options.length, ...b.attributes.map((a) => a.cells.length));
            const cols = Array.from({ length: width }, (_, i) => i);
            const headers = ['Attribute', ...cols.map((i) => (b.options[i] ? t(b.options[i]) : '—'))].slice(0, MAX_TABLE_COLUMNS);
            return [{ kind: 'table', headers, rows: b.attributes.map((a) => [t(a.label), ...cols.map((i) => (a.cells[i] ? t(a.cells[i]) : '—'))].slice(0, MAX_TABLE_COLUMNS)) }];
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
        case 'before-after': {
            // The from-to table, paired by position; the shorter side shows a dash.
            const n = Math.max(b.before.length, b.after.length);
            const rows = Array.from({ length: n }, (_, i) => [b.before[i] ? t(b.before[i]) : '—', b.after[i] ? t(b.after[i]) : '—']);
            return [{ kind: 'table', headers: [b.header ? t(b.header.before) : 'Before', b.header ? t(b.header.after) : 'After'], rows }];
        }
        case 'agenda':
            return [{ kind: 'bullets', items: b.sections.map((s) => (s.current ? `${t(s.title)} (current)` : t(s.title))), ordered: true }];
        case 'quote':
            return b.quotes.map((q) => ({ kind: 'callout' as const, text: `\u201C${t(q.text)}\u201D`, ...(q.attribution ? { cite: t(q.attribution) } : {}) }));
        case 'risk-matrix':
            return [{ kind: 'table', headers: ['Risk', 'Likelihood', 'Impact'], rows: b.risks.map((r) => [t(r.label), riskLevelLabel(r.likelihood), riskLevelLabel(r.impact)]) }];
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
    const lines = looseLines(block);
    const fallback: LeafBlock[] = [];
    // Lossless (audit B-r1 H3/H14): every line is kept, in bullet lists of at most 12.
    for (let i = 0; i < lines.length; i += LOOSE_LINES_PER_LIST) fallback.push({ kind: 'bullets', items: lines.slice(i, i + LOOSE_LINES_PER_LIST) });
    return { pattern: null, fallback };
}

// ── Grounding of quotes and judgement placements (§6.1 rows 13, 14) ─────────

const QUOTE_MARKS: readonly [string, string][] = [['"', '"'], ['\u201C', '\u201D'], ['\u2018', '\u2019'], ["'", "'"]];

/** The text without ONE enclosing pair of quotation marks (the pairs verbatimQuote tolerates); inner punctuation is kept. */
export function stripEnclosingQuotes(text: string): string {
    const trimmed = text.trim();
    for (const [open, close] of QUOTE_MARKS) {
        if (trimmed.length > 2 && trimmed.startsWith(open) && trimmed.endsWith(close)) {
            const inner = trimmed.slice(open.length, trimmed.length - close.length).trim();
            if (inner.length > 0) return inner;
        }
    }
    return text;
}

/**
 * The quote as it appears in a source: the text, trimmed of surrounding whitespace (and of one
 * pair of enclosing quotation marks), when it is an EXACT substring of one of `sources`. Any other
 * edit (a changed word, collapsed inner spacing, different case) returns null, so nothing altered
 * is ever shown as someone's words.
 */
export function verbatimQuote(text: string, sources: readonly string[]): string | null {
    const trimmed = text.trim();
    const candidates = [trimmed];
    for (const [open, close] of QUOTE_MARKS) {
        if (trimmed.length > 2 && trimmed.startsWith(open) && trimmed.endsWith(close)) candidates.push(trimmed.slice(open.length, trimmed.length - close.length).trim());
    }
    for (const c of candidates) {
        if (c.length > 0 && sources.some((s) => s.includes(c))) return c;
    }
    return null;
}

/**
 * A quote block checked against the texts of its cited sources: every verbatim quote stays a quote
 * (its text trimmed to the source's own), every other one degrades to a plain paragraph with no
 * quotation marks and no attribution (never shown as a quote, plan §6.1 row 13).
 */
export function groundQuoteBlock(
    block: PatternOf<'quote'>,
    sources: readonly string[] | ((quote: PatternOf<'quote'>['quotes'][number]) => readonly string[]),
): (PatternBlock | LeafBlock)[] {
    // Document order is kept: a run of verified quotes is one quote block, flushed before a degraded paragraph.
    let run: PatternOf<'quote'>['quotes'] = [];
    const out: (PatternBlock | LeafBlock)[] = [];
    const flush = (): void => {
        if (run.length > 0) out.push({ ...block, quotes: run });
        run = [];
    };
    for (const q of block.quotes) {
        const exact = verbatimQuote(q.text.text, typeof sources === 'function' ? sources(q) : sources);
        if (exact !== null) run.push({ ...q, text: { ...q.text, text: exact } });
        else { flush(); out.push({ kind: 'paragraph', text: stripEnclosingQuotes(q.text.text) }); }
    }
    flush();
    return out;
}

/**
 * A judgement pattern under the `judgementVisuals` member, as the 2x2 and Harvey are (§4.3):
 * 'always' keeps it, 'off' never draws it, 'grounded-only' draws it only when every placement cites
 * at least one evidence span and every cited span resolves in `knownEvidenceIds`. Otherwise the
 * table of the same items takes its place. Other patterns pass through.
 */
export function groundJudgementBlock(block: PatternBlock, knownEvidenceIds: ReadonlySet<string>, mode: 'always' | 'grounded-only' | 'off'): PatternBlock | LeafBlock {
    if (!isJudgementPattern(block.pattern) || mode === 'always') return block;
    if (mode === 'grounded-only' && patternTexts(block).every((x) => (x.evidenceIds?.length ?? 0) > 0 && x.evidenceIds!.every((id) => knownEvidenceIds.has(id)))) return block;
    return patternFallback(block)[0];
}
