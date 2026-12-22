/**
 * Evidence grounding — the load-bearing "no fabricated numbers" guarantee (plan
 * Cluster A). Our decks are built from the user's notes, so a confident but
 * ungrounded action title ("EMEA drove 60%") is the #1 failure mode.
 *
 * TIERED + deterministic-first (cheap before expensive):
 *   - exact      : the claim's numeric token appears verbatim in a cited span
 *   - numeric    : a normalised numeric match (60% ≡ 60 percent ≡ 0.60)
 *   - inferential: the claim has a number with no deterministic match → needs the
 *                  LLM judge (source says "40→64", title says "60% growth")
 *   - grounded-text : a non-numeric claim — passes deterministically (prose isn't
 *                  a fabrication risk the way a number is)
 *   - ungrounded : a number that resolves to nothing → a BLOCKER
 *
 * Only `inferential` reaches an LLM, and the audit payload is `{claim, cited_spans}`
 * ONLY — blind to the generator's rationale (true independence).
 *
 * Pure, dependency-light, fully unit-testable. The LLM inferential tier is a seam
 * (an injected judge), not baked in here.
 */
import { decimalsOf, roundHalfUp } from './numberFormat';
import type { ConsultantStoryboard, EvidenceSpan, StoryboardSlide, VisualData } from './consultantStoryboard';

export type GroundingTier = 'exact' | 'numeric' | 'inferential' | 'grounded-text' | 'ungrounded';

export interface ClaimCheck {
    readonly slideId: string;
    /** Where the claim text came from — for the audit + the dot-dash ⚠ marker. */
    readonly field: 'action_title' | 'core_message' | 'visual_data' | 'table-cell';
    readonly claim: string;
    /** The numeric token under scrutiny, if any (normalised display form). */
    readonly numeric?: string;
    readonly tier: GroundingTier;
    readonly citedSpanIds: readonly string[];
    /** True for `inferential` — the orchestrator routes these to the LLM judge. */
    readonly needsLlm: boolean;
}

export interface GroundingReport {
    readonly checks: readonly ClaimCheck[];
    /** evidence_span_ids cited by a slide that are NOT in the catalog (dangling). */
    readonly danglingSpanIds: readonly string[];
    readonly blockers: readonly ClaimCheck[]; // tier === 'ungrounded'
    readonly inferential: readonly ClaimCheck[]; // tier === 'inferential' (→ LLM)
}

// Captures a trailing "%" / "percent" (M6/M12) AND a magnitude suffix (k / m / b /
// t, attached or as a word) so "$50 billion" tokenises WITH its magnitude — the
// `[kmbt](?![a-z])` guard means "60 models" does NOT capture a spurious "m".
// One number token, robust to the realistic claim formats:
//  • leading-OR-dot decimals (".5", "-.25") — renderer-gate R1
//  • a MINUS even when a currency symbol separates it from the digits ("-$50") — R3,
//    so a negative value keeps its sign and can't false-match a positive source
//  • a `(?<![a-z\d])` lookbehind that skips letter-prefixed IDENTIFIERS ("Q3","FY24","v2") — R2;
//    the digit keeps a match from restarting INSIDE one ("FY24" never yields "4")
//  • a trailing %/percent or magnitude word/letter (the magnitudeKey gate) — R1
export const NUMERIC_RE = /(?<![a-z\d])-?\s*[$€£]?\s*(?:\d[\d,]*(?:\.\d+)?|\.\d+)\s*(?:%|percent|million|billion|trillion|thousand|bn|[kmbt](?![a-z]))?/gi;

/**
 * Magnitude key of a numeric token (audit, consolidated gate H1): '$50 billion' →
 * 'b', '50k' → 'k', '50' → ''. Used as a MATCH GATE — two numbers only match when
 * their magnitudes agree, so "50 billion" can't falsely match a source's bare "50".
 * Deliberately NOT multiplied into the value (that risks mis-grounding "60 models");
 * a magnitude mismatch simply routes the claim to the inferential LLM judge.
 */
function magnitudeKey(token: string): string {
    const t = token.trim().toLowerCase();
    if (/\bbillion\b|\bbn\b|\d\s*b(?![a-z])/.test(t)) return 'b';
    if (/\btrillion\b|\d\s*t(?![a-z])/.test(t)) return 't';
    if (/\bmillion\b|\d\s*m(?![a-z])/.test(t)) return 'm';
    if (/\bthousand\b|\d\s*k(?![a-z])/.test(t)) return 'k';
    return '';
}

// A cell is a NUMBER (not a label-with-a-digit) only when the whole value is
// numeric — currency prefix + thousands + decimal + optional %/percent (audit H10).
// A WHOLLY-numeric cell, incl. a minus BEFORE the currency ("-$50", renderer-gate R2).
// Deliberately whole-cell: a prose cell ("Loss of $50") or a year ("Q3 2024") is NOT
// matched — that avoids false-positive grounding nags on identifiers/years (the
// primary title/visual claims are grounded; a number buried in prose is accepted-gap).
const NUMERIC_CELL_RE = /^\s*-?\s*[$€£]?\s*(?:\d[\d,]*(?:\.\d+)?|\.\d+)\s*(?:%|percent|million|billion|trillion|thousand|bn|[kmbt])?\s*$/i;

/** Normalise a numeric token to a canonical numeric value for matching:
 *  "60%"→0.6, "60 percent"→0.6, "0.60"→0.6, "1,234"→1234, "64"→64. */
export function normaliseNumeric(token: string): number | null {
    // Strip thousands commas AND the currency symbol so a minus that sits BEFORE the
    // symbol ("-$50") stays attached to the digits (renderer-gate R3 — else the
    // sign-less "50" would false-match a positive source).
    const t = token.trim().toLowerCase().replace(/[,$€£]/g, '');
    const pct = /%|percent/.test(t);
    const m = t.match(/-?(?:\d+(?:\.\d+)?|\.\d+)/);
    if (!m) return null;
    let n = parseFloat(m[0]);
    if (Number.isNaN(n)) return null;
    if (pct) n = n / 100;
    return n;
}

function spanText(span: EvidenceSpan): string {
    return (span.text + ' ' + (span.value ?? '')).toLowerCase();
}

/**
 * Does a numeric appear in any cited span? TOKEN-based (audit H10): the claim token
 * is matched against each span's tokenized numbers, NOT by substring — so "60" no
 * longer falsely matches "160". `exact` = a verbatim numeric token; `numeric` = a
 * normalised-value match (60% ≡ 0.60).
 */
function numericInSpans(rawToken: string, spans: readonly EvidenceSpan[]): 'exact' | 'numeric' | null {
    const rawNorm = rawToken.trim().toLowerCase().replace(/\s+/g, '');
    const rawMag = magnitudeKey(rawToken);
    const target = normaliseNumeric(rawToken);
    let numericHit = false;
    for (const s of spans) {
        const toks = spanText(s).match(NUMERIC_RE) || [];
        for (const tk of toks) {
            if (magnitudeKey(tk) !== rawMag) continue; // magnitude/unit must agree (H1: "50 billion" ≠ "50")
            if (tk.trim().toLowerCase().replace(/\s+/g, '') === rawNorm) return 'exact'; // verbatim token (bounded)
            if (target !== null) {
                const v = normaliseNumeric(tk);
                if (v !== null && Math.abs(v - target) < 1e-9) numericHit = true;
            }
        }
    }
    return numericHit ? 'numeric' : null;
}

/** Check one textual claim against its cited spans. */
export function checkClaim(
    claim: string,
    citedSpans: readonly EvidenceSpan[],
    meta: { slideId: string; field: ClaimCheck['field'] },
): ClaimCheck {
    const numbers = claim.match(NUMERIC_RE)?.map((s) => s.trim()).filter((s) => /\d/.test(s)) ?? [];
    const base = { slideId: meta.slideId, field: meta.field, claim, citedSpanIds: citedSpans.map((s) => s.id) };
    if (numbers.length === 0) {
        return { ...base, tier: 'grounded-text', needsLlm: false };
    }
    // A claim is only as grounded as its WEAKEST number.
    let worst: GroundingTier = 'exact';
    const rank: Record<GroundingTier, number> = { exact: 0, numeric: 1, 'grounded-text': 1, inferential: 2, ungrounded: 3 };
    let firstNumeric: string | undefined;
    for (const tok of numbers) {
        firstNumeric ??= tok;
        const hit = numericInSpans(tok, citedSpans);
        const tier: GroundingTier = hit ?? (citedSpans.length > 0 ? 'inferential' : 'ungrounded');
        if (rank[tier] > rank[worst]) worst = tier;
    }
    return { ...base, numeric: firstNumeric, tier: worst, needsLlm: worst === 'inferential' };
}

/** Pull the evidence ids a visual_data payload references (for resolving spans). */
function visualEvidenceIds(v: VisualData): string[] {
    const ids: string[] = [];
    switch (v.type) {
        case 'bar': for (const i of v.items) ids.push(i.evidence_span_id); break;
        case 'waterfall': ids.push(v.base.evidence_span_id); for (const d of v.deltas) ids.push(d.evidence_span_id); break;
        case 'line': for (const s of v.series) for (const p of s.points) ids.push(p.evidence_span_id); break;
        case '2x2': for (const it of v.items) if (it.evidence_span_id) ids.push(it.evidence_span_id); break;
        case 'harvey': for (const r of v.rows) if (r.evidence_span_id) ids.push(r.evidence_span_id); break;
        case 'table': for (const r of v.rows) for (const c of r.cells) if (c.evidence_span_id) ids.push(c.evidence_span_id); break;
        default: break;
    }
    return ids;
}

/** Numeric claims carried by a visual_data payload (label + value pairs). */
function visualNumericClaims(v: VisualData): Array<{ claim: string; spanId?: string }> {
    const out: Array<{ claim: string; spanId?: string }> = [];
    const push = (label: string, value: number, spanId: string, unit?: string) =>
        out.push({ claim: `${label}: ${value}${unit === '%' ? '%' : unit ? ' ' + unit : ''}`, spanId });
    switch (v.type) {
        case 'bar': for (const i of v.items) push(i.label, i.value, i.evidence_span_id, v.unit); break;
        case 'waterfall': push(v.base.label, v.base.value, v.base.evidence_span_id, v.unit); for (const d of v.deltas) push(d.label, d.value, d.evidence_span_id, v.unit); break;
        case 'line': for (const s of v.series) for (const p of s.points) push(`${s.label} ${p.x}`, p.y, p.evidence_span_id, s.unit); break;
        case 'table':
            // WHOLLY-numeric table cells are factual claims (audit H4/H8/H10): cited →
            // grounded against its span; UNCITED → no span → ungrounded blocker. Label
            // cells that merely contain a digit ("Q3", "FY24") are NOT numbers — skipped.
            for (const row of v.rows) for (const c of row.cells) {
                const cellText = (c.value ?? c.text).trim();
                if (NUMERIC_CELL_RE.test(cellText)) out.push({ claim: cellText, spanId: c.evidence_span_id });
            }
            break;
        case '2x2':
            // A 2×2 item LABEL that carries a number ("$50M revenue") is a factual
            // claim (consolidated gate H3) — ground it against the item's citation.
            for (const it of v.items) if (/\d/.test(it.label)) out.push({ claim: it.label, spanId: it.evidence_span_id });
            break;
        case 'harvey':
            // Same for a harvey ROW label that carries a number (the 0-4 ratings are
            // subjective scores, not source figures — not grounded).
            for (const r of v.rows) if (/\d/.test(r.label)) out.push({ claim: r.label, spanId: r.evidence_span_id });
            break;
        default: break; // pyramid carries concept labels with no citations — grounded as text
    }
    return out;
}

/**
 * Deterministic self-check over a whole storyboard against its evidence catalog.
 * (1) every cited evidence_span_id must exist (no dangling); (2) each rendered
 * factual claim (title + core_message + visual_data numerics) is tiered.
 * Pure — no LLM. The orchestrator routes `inferential` to the judge + treats
 * `ungrounded` / dangling as blockers.
 */
export function selfCheckStoryboard(storyboard: ConsultantStoryboard, catalog: readonly EvidenceSpan[]): GroundingReport {
    const byId = new Map(catalog.map((s) => [s.id, s]));
    const checks: ClaimCheck[] = [];
    const dangling = new Set<string>();

    const resolve = (ids: readonly string[]): EvidenceSpan[] => {
        const spans: EvidenceSpan[] = [];
        for (const id of ids) { const s = byId.get(id); if (s) spans.push(s); else dangling.add(id); }
        return spans;
    };

    for (const slide of storyboard.slides) {
        const titleSpans = resolve(slide.evidence_span_ids);
        checks.push(checkClaim(slide.action_title, titleSpans, { slideId: slide.id, field: 'action_title' }));
        checks.push(checkClaim(slide.core_message, titleSpans, { slideId: slide.id, field: 'core_message' }));
        // visual_data numerics resolve against THEIR own per-value spans.
        const vIds = visualEvidenceIds(slide.visual_data);
        resolve(vIds); // surfaces dangling visual ids
        for (const vc of visualNumericClaims(slide.visual_data)) {
            // An uncited numeric claim resolves to NO spans → ungrounded (audit H10).
            checks.push(checkClaim(vc.claim, vc.spanId ? resolve([vc.spanId]) : [], { slideId: slide.id, field: 'visual_data' }));
        }
    }

    return {
        checks,
        danglingSpanIds: [...dangling],
        blockers: checks.filter((c) => c.tier === 'ungrounded'),
        inferential: checks.filter((c) => c.tier === 'inferential'),
    };
}

/** Blind audit payload for the LLM inferential tier — `{claim, cited_spans}` ONLY. */
export function buildGroundingAuditPayload(check: ClaimCheck, catalog: readonly EvidenceSpan[]): { claim: string; cited_spans: string[] } {
    const byId = new Map(catalog.map((s) => [s.id, s]));
    return { claim: check.claim, cited_spans: check.citedSpanIds.map((id) => byId.get(id)?.text ?? '').filter(Boolean) };
}

/** A slide is shippable when no rendered number is a blocker. */
export function slideIsGrounded(report: GroundingReport, slide: StoryboardSlide): boolean {
    // Conservative (audit H3/H6 — no fail-open): grounded only when the slide has no
    // blocker, no dangling ref, AND no INFERENTIAL (cited-but-unverified) number — an
    // inferential claim needs the LLM judge's verdict before it can be called grounded.
    return !report.blockers.some((b) => b.slideId === slide.id)
        && !report.inferential.some((c) => c.slideId === slide.id)
        && !report.danglingSpanIds.length; // dangling anywhere is a contract break
}

// ── Numeric binding (plan §4.1, R8) ──────────────────────────────────────────

export type NumericScale = 'absolute' | 'percent' | 'fraction';

/** One number found in an evidence span; `id` is `<spanId>#<n>` (n = index among the span's numbers). */
export interface NumericOperand {
    readonly id: string;
    readonly spanId: string;
    /** Finite. A percent is on the 0-100 scale; a magnitude suffix is part of `unit`, not multiplied in. */
    readonly value: number;
    /** Normalised: currency symbol + magnitude letter (k m b t) + '%', e.g. '$m', '%', ''. */
    readonly unit: string;
    /** `fraction` is reserved for callers that mark a 0-1 ratio; extraction yields absolute or percent. */
    readonly scale: NumericScale;
    readonly locator: { readonly start: number; readonly end: number };
}

export type BindingOp = 'identity' | 'sum' | 'difference' | 'ratio' | 'percent-change' | 'share';
export type BindingState = 'verified' | 'inferential' | 'invalid' | 'legacy';

export interface NumericBinding {
    readonly id: string;
    readonly value: number;
    readonly unit: string;
    readonly metric: string;
    readonly population?: string;
    readonly period?: string;
    readonly op: BindingOp;
    /** Ordered operand ids. */
    readonly operands: readonly string[];
    readonly rounding?: { readonly decimals: number; readonly mode: 'half-up' };
}

export interface BindingCheck {
    readonly state: BindingState;
    readonly reason?: string;
}

/** Normalise a unit string ("USD m", "percent", "$ million") to the operand unit form. */
export function normaliseUnit(unit: string | undefined): string {
    let u = (unit ?? '').toLowerCase().replace(/\s+/g, '');
    u = u.replace(/percent|pct/g, '%').replace(/trillion|tn/g, 't').replace(/billion|bn/g, 'b')
        .replace(/million|mn/g, 'm').replace(/thousand/g, 'k');
    return u;
}

/** Parse one number token (as NUMERIC_RE yields it) into value, normalised unit and scale. */
export function parseNumberToken(token: string): { value: number; unit: string; scale: NumericScale } | null {
    const norm = normaliseNumeric(token);
    if (norm === null) return null;
    const t = token.toLowerCase();
    const pct = /%|percent/.test(t);
    const value = pct ? norm * 100 : norm;
    if (!Number.isFinite(value)) return null;
    const cur = t.match(/[$€£]/)?.[0] ?? '';
    const unit = `${cur}${magnitudeKey(token)}${pct ? '%' : ''}`;
    return { value: Math.round(value * 1e9) / 1e9, unit, scale: pct ? 'percent' : 'absolute' };
}

/** Every number in a span's text, in order, using the one number grammar of this file. */
export function extractOperands(span: EvidenceSpan): NumericOperand[] {
    const out: NumericOperand[] = [];
    const text = span.text ?? '';
    for (const m of text.matchAll(new RegExp(NUMERIC_RE.source, 'gi'))) {
        if (!/\d/.test(m[0])) continue;
        const parsed = parseNumberToken(m[0]);
        if (!parsed) continue;
        const lead = m[0].length - m[0].trimStart().length;
        const start = (m.index ?? 0) + lead;
        out.push({
            id: `${span.id}#${out.length}`,
            spanId: span.id,
            value: parsed.value,
            unit: parsed.unit,
            scale: parsed.scale,
            locator: { start, end: (m.index ?? 0) + m[0].trimEnd().length },
        });
    }
    return out;
}

const OP_ARITY: Record<BindingOp, (n: number) => boolean> = {
    identity: (n) => n === 1,
    sum: (n) => n >= 2,
    difference: (n) => n === 2,
    ratio: (n) => n === 2,
    'percent-change': (n) => n === 2,
    share: (n) => n === 2,
};

function compute(op: BindingOp, v: readonly number[]): number | null {
    const [a, b] = v;
    switch (op) {
        case 'identity': return a;
        case 'sum': return v.reduce((s, x) => s + x, 0);
        case 'difference': return a - b;
        case 'ratio': return b === 0 ? null : a / b;
        case 'percent-change': return a === 0 ? null : ((b - a) / a) * 100;
        case 'share': return b === 0 ? null : (a / b) * 100;
        default: return null;
    }
}

function words(s: string): string[] {
    return (s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
}

/** Are all significant words of `phrase` (by 5-letter stem) present in `haystack`? */
function phraseShown(phrase: string, haystack: string): boolean {
    const ws = words(phrase);
    if (ws.length === 0) return false;
    const hay = haystack.toLowerCase();
    return ws.every((w) => hay.includes(w.slice(0, 5)));
}

export function periodShown(period: string, haystack: string): boolean {
    const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const p = squash(period);
    return p.length > 0 && squash(haystack).includes(p);
}

/**
 * Check one binding against the evidence catalog (§4.1). `undefined`/`null` is a legacy
 * (unbound) number. An operand that cannot be resolved is invalid, never guessed.
 */
export function checkBinding(binding: NumericBinding | null | undefined, catalog: readonly EvidenceSpan[]): BindingCheck {
    if (!binding) return { state: 'legacy' };
    if (!Number.isFinite(binding.value)) return { state: 'invalid', reason: 'binding value is not finite' };
    const ids = Array.isArray(binding.operands) ? binding.operands : [];
    // Own keys only: "toString" or "__proto__" are unknown ops, never prototype lookups (audit C r3 H2).
    const arity = Object.prototype.hasOwnProperty.call(OP_ARITY, binding.op) ? OP_ARITY[binding.op] : undefined;
    if (!arity) return { state: 'invalid', reason: `unknown op "${String(binding.op)}"` };
    if (!arity(ids.length)) return { state: 'invalid', reason: `op ${binding.op} cannot take ${ids.length} operand(s)` };

    const byId = new Map(catalog.map((s) => [s.id, s]));
    const operands: NumericOperand[] = [];
    const spans = new Set<EvidenceSpan>();
    for (const id of ids) {
        const cut = typeof id === 'string' ? id.lastIndexOf('#') : -1;
        const span = cut > 0 ? byId.get(id.slice(0, cut)) : undefined;
        const op = span ? extractOperands(span).find((o) => o.id === id) : undefined;
        if (!span || !op) return { state: 'invalid', reason: `operand ${String(id)} does not resolve` };
        operands.push(op);
        spans.add(span);
    }

    // Units: summed, subtracted, shared and compared operands must agree; identity/sum/difference
    // must also equal the binding unit; a share or percent change is a percentage.
    const bu = normaliseUnit(binding.unit);
    const first = operands[0].unit;
    if (operands.some((o) => o.unit !== first)) return { state: 'invalid', reason: 'operand units differ' };
    if (['identity', 'sum', 'difference'].includes(binding.op) && first !== bu) {
        return { state: 'invalid', reason: `unit mismatch: operands "${first}" vs binding "${bu}"` };
    }
    if ((binding.op === 'share' || binding.op === 'percent-change') && bu !== '%') {
        return { state: 'invalid', reason: `${binding.op} must carry unit %` };
    }
    // A ratio of like units is unitless (shown bare or as a multiple, "5x").
    if (binding.op === 'ratio' && bu !== '' && bu !== 'x') {
        return { state: 'invalid', reason: `ratio of "${first}" values cannot carry unit "${bu}"` };
    }

    const result = compute(binding.op, operands.map((o) => o.value));
    if (result === null) return { state: 'invalid', reason: 'zero denominator' };
    if (!Number.isFinite(result)) return { state: 'invalid', reason: 'result is not finite' };

    let ok: boolean;
    if (binding.rounding) {
        const d = Math.max(0, Math.floor(binding.rounding.decimals));
        // The shown value must BE the half-up rounding of the recomputed result, not merely near it.
        ok = Math.abs(roundHalfUp(result, d) - binding.value) <= 1e-9 * Math.max(1, Math.abs(binding.value));
    } else {
        ok = Math.abs(result - binding.value) <= 1e-9 * Math.max(1, Math.abs(result));
    }
    if (!ok) {
        const d = binding.rounding ? binding.rounding.decimals : decimalsOf(String(binding.value));
        return { state: 'invalid', reason: `recomputed ${roundHalfUp(result, Math.min(d + 2, 6))} does not match ${binding.value}` };
    }

    const text = [...spans].map((s) => s.text ?? '').join(' ');
    if (!phraseShown(binding.metric ?? '', text)) return { state: 'inferential', reason: 'metric not confirmed in the cited text' };
    if (binding.period && !periodShown(binding.period, text)) return { state: 'inferential', reason: 'period not confirmed in the cited text' };
    if (binding.population && !phraseShown(binding.population, text)) return { state: 'inferential', reason: 'population not confirmed in the cited text' };
    return { state: 'verified' };
}

// ── Temporal and text references (plan §7.3, audit r2 H1 / r3 H1) ────────────
// A dated or phased timeline milestone cites a reference kept in the deck's `temporalRefs` /
// `textRefs` tables, the way a number cites a binding. The verifier is pure: the token must be
// found at its locator in the cited span and parse to the stated `iso` at the stated precision;
// a milestone is valid only when its own date/phase agrees with the reference. A failure is
// `invalid` with a reason, shown and never silently corrected or dropped.

export type TemporalPrecision = 'year' | 'month' | 'day';
export type RefState = 'verified' | 'invalid';

export interface TemporalRef {
    readonly spanId: string;
    /** The date exactly as written in the span. */
    readonly token: string;
    readonly locator: { readonly start: number; readonly end: number };
    readonly precision: TemporalPrecision;
    /** `YYYY`, `YYYY-MM` or `YYYY-MM-DD`, matching `precision`. */
    readonly iso: string;
    readonly state: RefState;
    readonly reason?: string;
}

export interface TextRef {
    readonly spanId: string;
    readonly text: string;
    readonly locator: { readonly start: number; readonly end: number };
    readonly state: RefState;
    readonly reason?: string;
}

export interface RefCheck {
    readonly state: RefState;
    readonly reason?: string;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function monthNumber(word: string): number | null {
    const w = word.toLowerCase().replace(/\.$/, '');
    if (w.length < 3) return null;
    const i = MONTHS.findIndex((m) => m === w || (w.length === 3 && m.startsWith(w)) || (w === 'sept' && m === 'september'));
    return i < 0 ? null : i + 1;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

function validDay(y: number, m: number, d: number): boolean {
    if (m < 1 || m > 12 || d < 1) return false;
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** The precision of an ISO date string (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`), or null when it is none of them. */
export function isoPrecision(iso: string): TemporalPrecision | null {
    if (/^\d{4}$/.test(iso)) return 'year';
    if (/^\d{4}-\d{2}$/.test(iso)) return 'month';
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return 'day';
    return null;
}

/** Calendar validity of an ISO date at its own precision (month 13 and 30 February are not dates). */
export function isValidIsoDate(iso: string): boolean {
    const p = isoPrecision(iso);
    if (!p) return false;
    const [y, m, d] = iso.split('-').map(Number);
    if (y < 1) return false;
    if (p === 'year') return true;
    if (p === 'month') return m >= 1 && m <= 12;
    return validDay(y, m, d);
}

/**
 * Parse a date token as written into its canonical ISO form and precision. Accepts ISO forms and
 * English month names ("March 2025", "12 March 2025", "March 12, 2025"); anything else, or an
 * impossible calendar date, is null (the reference is then invalid, never guessed).
 */
export function parseTemporalToken(token: string): { iso: string; precision: TemporalPrecision } | null {
    const s = token.trim().replace(/\s+/g, ' ');
    if (isoPrecision(s)) return isValidIsoDate(s) ? { iso: s, precision: isoPrecision(s) as TemporalPrecision } : null;
    let m = /^([A-Za-z]{3,9}\.?) (\d{4})$/.exec(s);
    if (m) {
        const mo = monthNumber(m[1]);
        const iso = mo ? `${m[2]}-${pad2(mo)}` : '';
        return mo && isValidIsoDate(iso) ? { iso, precision: 'month' } : null;
    }
    m = /^(\d{1,2})(?:st|nd|rd|th)? ([A-Za-z]{3,9}\.?),? (\d{4})$/.exec(s);
    if (m) {
        const mo = monthNumber(m[2]);
        const iso = mo ? `${m[3]}-${pad2(mo)}-${pad2(Number(m[1]))}` : '';
        return mo && isValidIsoDate(iso) ? { iso, precision: 'day' } : null;
    }
    m = /^([A-Za-z]{3,9}\.?) (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(s);
    if (m) {
        const mo = monthNumber(m[1]);
        const iso = mo ? `${m[3]}-${pad2(mo)}-${pad2(Number(m[2]))}` : '';
        return mo && isValidIsoDate(iso) ? { iso, precision: 'day' } : null;
    }
    return null;
}

function locatorOk(l: { start: number; end: number } | undefined, len: number): l is { start: number; end: number } {
    return !!l && Number.isInteger(l.start) && Number.isInteger(l.end) && l.start >= 0 && l.end > l.start && l.end <= len;
}

/** Check one temporal reference against the evidence catalog. */
export function checkTemporalRef(ref: TemporalRef | null | undefined, catalog: readonly EvidenceSpan[]): RefCheck {
    if (!ref || typeof ref !== 'object') return { state: 'invalid', reason: 'reference is missing' };
    const span = catalog.find((s) => s.id === ref.spanId);
    if (!span) return { state: 'invalid', reason: `span ${String(ref.spanId)} does not resolve` };
    const text = span.text ?? '';
    if (!locatorOk(ref.locator, text.length)) return { state: 'invalid', reason: 'locator is outside the span' };
    if (text.slice(ref.locator.start, ref.locator.end) !== ref.token) return { state: 'invalid', reason: 'token is not at its locator' };
    const parsed = parseTemporalToken(ref.token);
    if (!parsed) return { state: 'invalid', reason: `token "${ref.token}" is not a valid calendar date` };
    if (isoPrecision(ref.iso) !== ref.precision) return { state: 'invalid', reason: 'iso does not match the stated precision' };
    if (parsed.precision !== ref.precision) return { state: 'invalid', reason: `token has ${parsed.precision} precision, reference says ${ref.precision}` };
    if (parsed.iso !== ref.iso) return { state: 'invalid', reason: `token parses to ${parsed.iso}, reference says ${ref.iso}` };
    return { state: 'verified' };
}

/** Check one text reference: its text must be an exact substring of the span at the locator. */
export function checkTextRef(ref: TextRef | null | undefined, catalog: readonly EvidenceSpan[]): RefCheck {
    if (!ref || typeof ref !== 'object') return { state: 'invalid', reason: 'reference is missing' };
    const span = catalog.find((s) => s.id === ref.spanId);
    if (!span) return { state: 'invalid', reason: `span ${String(ref.spanId)} does not resolve` };
    const text = span.text ?? '';
    if (!locatorOk(ref.locator, text.length)) return { state: 'invalid', reason: 'locator is outside the span' };
    if (text.slice(ref.locator.start, ref.locator.end) !== ref.text) return { state: 'invalid', reason: 'text is not at its locator' };
    return { state: 'verified' };
}

const MALFORMED_REF = { spanId: '', token: '', text: '', locator: { start: 0, end: 1 }, precision: 'year', iso: '', state: 'invalid', reason: 'reference is malformed' };

/**
 * Re-verify every entry of a reference table with the given checker; the state is recomputed, never
 * trusted. The result has no prototype, so an id such as "__proto__" is an own entry like any other (audit r2 M6).
 */
function verifyRefTable<R extends { state: RefState; reason?: string }>(refs: Readonly<Record<string, R>> | undefined, check: (r: R) => RefCheck): Record<string, R> | undefined {
    if (!refs) return undefined;
    const out: Record<string, R> = Object.create(null) as Record<string, R>;
    for (const id of Object.keys(refs)) {
        const ref = (refs as Record<string, unknown>)[id];
        if (!ref || typeof ref !== 'object' || Array.isArray(ref)) {
            // A malformed entry (null, a primitive) keeps its id as an invalid placeholder; it never throws.
            Object.defineProperty(out, id, { value: { ...MALFORMED_REF } as unknown as R, enumerable: true, writable: true, configurable: true });
            continue;
        }
        const c = check(ref as R);
        const { reason: _drop, ...rest } = ref as R & { reason?: string };
        void _drop;
        Object.defineProperty(out, id, { value: { ...rest, state: c.state, ...(c.reason ? { reason: c.reason } : {}) } as unknown as R, enumerable: true, writable: true, configurable: true });
    }
    return out;
}

/** Re-verify a table of temporal references against the catalog. */
export function verifyTemporalRefs<R extends TemporalRef>(refs: Readonly<Record<string, R>> | undefined, catalog: readonly EvidenceSpan[]): Record<string, R> | undefined {
    return verifyRefTable(refs, (r) => checkTemporalRef(r, catalog));
}

/** Re-verify a table of text references against the catalog (audit r2 M8: its own checker, never the temporal one). */
export function verifyTextRefs<R extends TextRef>(refs: Readonly<Record<string, R>> | undefined, catalog: readonly EvidenceSpan[]): Record<string, R> | undefined {
    return verifyRefTable(refs, (r) => checkTextRef(r, catalog));
}

/** Whitespace-collapsed, trimmed NFC form used to compare a phase with its text reference (case kept). */
export function normalisePhaseText(s: string): string {
    return s.normalize('NFC').replace(/\s+/g, ' ').trim();
}

export interface MilestoneProvenance { readonly kind: 'sourced' | 'planned'; readonly temporalRefId?: string; readonly textRefId?: string }

/**
 * Milestone-level agreement (audit r3 H1): a sourced dated milestone is valid only when its date
 * equals the reference's iso at the same precision; a sourced phase milestone only when its phase
 * equals the reference's text after NFC, trimming and whitespace collapsing. A planned milestone
 * makes no evidence claim. The result carries the reason, never a corrected value.
 */
export function checkMilestone(
    m: { readonly date?: string; readonly phase?: string; readonly provenance: MilestoneProvenance },
    temporalRefs: Readonly<Record<string, TemporalRef>> | undefined,
    textRefs: Readonly<Record<string, TextRef>> | undefined,
): RefCheck {
    const p = m.provenance;
    if (p.kind === 'planned') return { state: 'verified' };
    if (p.kind !== 'sourced') return { state: 'invalid', reason: 'unknown provenance kind' };
    if (m.date !== undefined) {
        if (!p.temporalRefId) return { state: 'invalid', reason: 'a dated milestone needs a temporal reference' };
        const ref = Object.prototype.hasOwnProperty.call(temporalRefs ?? {}, p.temporalRefId) ? temporalRefs?.[p.temporalRefId] : undefined;
        if (!ref) return { state: 'invalid', reason: `temporal reference ${p.temporalRefId} not found` };
        if (ref.state !== 'verified') return { state: 'invalid', reason: ref.reason ? `reference not verified: ${ref.reason}` : 'reference not verified' };
        if (isoPrecision(m.date) !== ref.precision) return { state: 'invalid', reason: `date precision differs from its evidence (${ref.token})` };
        if (m.date !== ref.iso) return { state: 'invalid', reason: `date ${m.date} differs from its evidence (${ref.token} = ${ref.iso})` };
        return { state: 'verified' };
    }
    if (!p.textRefId) return { state: 'invalid', reason: 'a phase milestone needs a text reference' };
    const ref = Object.prototype.hasOwnProperty.call(textRefs ?? {}, p.textRefId) ? textRefs?.[p.textRefId] : undefined;
    if (!ref) return { state: 'invalid', reason: `text reference ${p.textRefId} not found` };
    if (ref.state !== 'verified') return { state: 'invalid', reason: ref.reason ? `reference not verified: ${ref.reason}` : 'reference not verified' };
    if (normalisePhaseText(m.phase ?? '') !== normalisePhaseText(ref.text)) return { state: 'invalid', reason: `phase differs from its evidence ("${ref.text}")` };
    return { state: 'verified' };
}
