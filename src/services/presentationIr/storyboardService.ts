/**
 * Storyboard service (plan Cluster A): the ONE message-deciding LLM pass
 * (`generateStoryboard`) + the DETERMINISTIC `storyboard -> SlideDeckIr`
 * translator. The translator is pure code — it cannot re-decide the message; it
 * faithfully maps the storyboard's action titles + typed visual_data to IR
 * blocks. Phase 1 maps to the EXISTING block kinds; visuals whose native block
 * lands in Cluster C (waterfall/line/pyramid/2x2/harvey) fall back to
 * bar/table/bullets until then (plan H1) — never references a missing renderer.
 */
import type { Result } from '../../core/result';
import { ok, err } from '../../core/result';
import type { LLMFacadeContext } from '../llmFacade';
import { summarizeText } from '../llmFacade';
import { logger } from '../../utils/logger';
import { IR_SCHEMA_VERSION, MAX_SLIDE_SOURCES } from './slideIr';
import type { SlideDeckIr, SlideIr, Block } from './slideIr';
import { validateDeckIr } from './slideIr';
import type { ConsultantStoryboard, EvidenceSpan, StoryboardSlide, VisualData } from './consultantStoryboard';
import { parseStoryboardFromResponse, MAX_SLIDES } from './consultantStoryboard';
import { buildStoryboardPrompt, buildStoryboardRepairPrompt, buildStoryboardRevisionPrompt } from './storyboardPrompts';
import type { StorylineComment } from './storyboardPrompts';
import { getModelOutputLimit } from '../tokenLimits';
import type { Fidelity } from '../types';
import type { JudgementVisualsMode } from './featurePolicy';
import { outlineItems } from './outlineItems';
import { outlineBlocks, visualRestatesLines } from './outlineBlocks';

export interface GenerateStoryboardOptions {
    outputLanguage?: string;
    targetLength?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    onRetryStatus?: (seconds: number) => void;
    /** Model override for a SAME-provider role (Cluster B); '' / undefined = configured main model. */
    modelOverride?: string;
    /** Called with the `fidelity` of each SUCCESSFUL generation call, so the independent critic can be
     *  compared against what actually produced the storyboard (llm-option-fidelity D3). */
    onFidelity?: (fidelity: Fidelity) => void;
    /** The outline content contract: slides carry typed `points` lines (on when the designer is on). */
    outlineItems?: boolean;
}

const DEFAULT_TIMEOUT_MS = 180_000;

interface StoryboardCallOpts {
    timeoutMs: number;
    signal?: AbortSignal;
    label: string;
    onRetryStatus?: (seconds: number) => void;
    modelOverride?: string;
    onFidelity?: (fidelity: Fidelity) => void;
    /** Structured JSON task — adaptive thinking adds large latency (and competes
     *  with the JSON output) for no schema benefit; the Zod schema + repair retry
     *  are the correctness guardrails. Mirrors the audit/selective-refine calls. */
    disableThinking?: boolean;
    /** Output-token budget, SCALED with the target slide count (cloudService clamps
     *  it to the provider max). The whole storyboard JSON is one response, so a large
     *  deck (20–40 slides) overflows the fixed 8192 default → JSON truncates →
     *  "no JSON object found". */
    maxTokens?: number;
}

/** Output-token budget for a storyboard of `slides` slides: a base for the thesis +
 *  JSON structure, plus a per-slide allowance (action_title + core_message + visual +
 *  evidence spans). cloudService clamps the result to the provider's max output
 *  (azure-claude/claude = 64k), so a 40-slide deck (~59k) still fits. */
const STORYBOARD_BASE_TOKENS = 3000;       // thesis + sections + JSON envelope
const STORYBOARD_TOKENS_PER_SLIDE = 1400;  // action_title + core_message + visual + spans (generous)
// MAX_SLIDES is the SSOT (imported from consultantStoryboard) — no mirrored literal.

/**
 * Output-token budget for a deck of `targetLength` slides emitted as ONE JSON response
 * (storyboard OR direct IR — both have the same one-shot-overflow risk). cloudService
 * clamps the result to the provider max, so a 40-slide deck (~59k) still fits on 64k
 * providers. Exported so the direct `generateDeckIr` path scales identically.
 */
export function storyboardMaxTokens(targetLength?: number): number {
    const slides = Math.max(1, Math.min(MAX_SLIDES, Math.round(targetLength ?? 8)));
    return Math.max(8192, STORYBOARD_BASE_TOKENS + slides * STORYBOARD_TOKENS_PER_SLIDE);
}

/**
 * The most slides a provider can generate in ONE storyboard response, given its
 * output-token ceiling — the whole storyboard is a single JSON response, so a deck
 * larger than this overflows the model's max output and truncates ("no JSON object
 * found"). Provider-aware (NOT just Claude): a low-output model (Gemini 1.x, local)
 * is honestly capped low; azure-claude/claude (64k) reach the schema max (40). The UI
 * reads this to clamp + advise the slide-count input; the handler caps the request so
 * an over-large config can never silently truncate.
 */
export function maxStoryboardSlides(provider: string, model?: string): number {
    // Model-aware: an older model below its provider's flagship ceiling (e.g. gpt-4o
    // = 16384 under openai's 65536) caps lower, so the UI advises the REAL limit and
    // the request can't be sized past what the model accepts.
    const ceiling = getModelOutputLimit(provider, model);
    const fits = Math.floor((ceiling - STORYBOARD_BASE_TOKENS) / STORYBOARD_TOKENS_PER_SLIDE);
    return Math.max(3, Math.min(MAX_SLIDES, fits));
}

/** Total storyboard attempts (1 initial + 2 repairs). Azure Claude intermittently
 *  returns a 200 with non-JSON/empty content for the structured-JSON prompt; a
 *  single repair was not always enough (live: 1 of 2 cold runs failed through both
 *  the generator AND the one repair). Three attempts drop the all-fail odds sharply
 *  while staying bounded. */
const MAX_STORYBOARD_ATTEMPTS = 3;

/** Shared LLM-call: send the prompt → parse → repair up to `MAX_STORYBOARD_ATTEMPTS`.
 *  Distinguishes an EMPTY/failed response (transient — retry the SAME prompt fresh)
 *  from a non-empty UNPARSEABLE one (feed it to a repair prompt). Never throws. */
async function runStoryboardLLM(
    context: LLMFacadeContext,
    systemPrompt: string,
    callOpts: StoryboardCallOpts,
): Promise<Result<ConsultantStoryboard>> {
    // One content-free line per run (attempts used + outcome) so the retry rate is measurable:
    // caching the storyboard prefix only pays when extra attempts per run exceed ~0.28
    // (docs/features/azure-and-llm.md). Counts and the call label only — no prompt or reply text.
    let attempts = 0;
    const finish = (outcome: string, result: Result<ConsultantStoryboard>): Result<ConsultantStoryboard> => {
        logger.debug('Presentation', `storyboard run ${callOpts.label ?? 'presentation-storyboard'}: attempts=${attempts}/${MAX_STORYBOARD_ATTEMPTS} outcome=${outcome}`);
        return result;
    };
    try {
        let lastError = 'storyboard: no response';
        // The unparseable prior output to repair; null = retry the base prompt fresh
        // (used for the first attempt AND after an empty/failed response).
        let badOutput: string | null = null;
        for (let attempt = 0; attempt < MAX_STORYBOARD_ATTEMPTS; attempt++) {
            if (callOpts.signal?.aborted) return finish('aborted', err('Aborted'));
            attempts++;
            const prompt = badOutput == null
                ? systemPrompt
                : `${systemPrompt}\n\n${buildStoryboardRepairPrompt(badOutput, lastError)}`;
            // `onFidelity` is the critic handoff, not a call option — keep it out of the LLM request.
            const { onFidelity, ...llmOpts } = callOpts;
            const res = await summarizeText(context, prompt, llmOpts);
            if (callOpts.signal?.aborted) return finish('aborted', err('Aborted'));
            if (res.success && res.fidelity) onFidelity?.(res.fidelity);

            if (!res.success) {
                // The LLM call itself FAILED — and `summarizeText`/`postWithRetry` has
                // ALREADY done provider-level 429/5xx backoff+retries before returning
                // failure (Gemini-gate). Re-firing here would just hammer a struggling
                // provider, so surface the error instead of looping.
                return finish('llm-error', err(res.error || 'storyboard: LLM call failed'));
            }
            if (!res.content) {
                // A 200 with EMPTY content (rare Azure quirk, no rate-limit involved) —
                // retry the base prompt fresh; there's no malformed output to repair.
                lastError = 'storyboard: empty LLM response';
                badOutput = null;
                logger.warn('Presentation', `storyboard attempt ${attempt + 1}/${MAX_STORYBOARD_ATTEMPTS} empty content — retrying fresh`);
                continue;
            }
            const parsed = parseStoryboardFromResponse(res.content);
            if (parsed.ok) return finish('ok', parsed);
            // Non-empty but unparseable — feed it to a repair prompt next round.
            lastError = parsed.error;
            badOutput = res.content;
            logger.warn('Presentation', `storyboard attempt ${attempt + 1}/${MAX_STORYBOARD_ATTEMPTS} unparseable, repairing: ${parsed.error}`);
        }
        return finish('exhausted', err(lastError));
    } catch (e) {
        // Log the full error for diagnosis; return a clean message at the boundary (audit M10).
        logger.warn('Presentation', `storyboard LLM call failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
        return finish('threw', err(e instanceof Error ? e.message : 'storyboard: unknown error'));
    }
}

function toCallOpts(label: string, options: GenerateStoryboardOptions): StoryboardCallOpts {
    return {
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        signal: options.signal,
        label,
        onRetryStatus: options.onRetryStatus,
        disableThinking: true,
        maxTokens: storyboardMaxTokens(options.targetLength),
        ...(options.modelOverride ? { modelOverride: options.modelOverride } : {}),
        ...(options.onFidelity ? { onFidelity: options.onFidelity } : {}),
    };
}

/**
 * Generate a ConsultantStoryboard from the user's brief + the evidence catalog.
 * Mirrors `generateDeckIr`: LLM call → parse → 1 repair on validation failure.
 */
export async function generateStoryboard(
    context: LLMFacadeContext,
    userBrief: string,
    catalog: readonly EvidenceSpan[],
    options: GenerateStoryboardOptions = {},
): Promise<Result<ConsultantStoryboard>> {
    const systemPrompt = buildStoryboardPrompt(userBrief, catalog, {
        outputLanguage: options.outputLanguage,
        targetLength: options.targetLength,
        ...(options.outlineItems ? { outlineItems: true } : {}),
    });
    return runStoryboardLLM(context, systemPrompt, toCallOpts('presentation-storyboard', options));
}

/**
 * Conversationally revise the CURRENT storyboard with the user's request + any
 * reviewer comments, re-supplying the catalog so revisions stay grounded.
 */
export async function generateRevisedStoryboard(
    context: LLMFacadeContext,
    current: ConsultantStoryboard,
    request: string,
    comments: readonly StorylineComment[],
    catalog: readonly EvidenceSpan[],
    options: GenerateStoryboardOptions = {},
): Promise<Result<ConsultantStoryboard>> {
    const systemPrompt = buildStoryboardRevisionPrompt(JSON.stringify(current), request, comments, catalog, {
        outputLanguage: options.outputLanguage,
        ...(options.outlineItems ? { outlineItems: true } : {}),
    });
    return runStoryboardLLM(context, systemPrompt, toCallOpts('presentation-storyboard-revise', options));
}

// ── Deterministic translation: visual_data -> IR Block ───────────────────────

function clampPct(n: number): number {
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(100, Math.round(n)));
}

const HARVEY_FILLED = '●';
const HARVEY_EMPTY = '○';
function harveyGlyphs(rating: number): string {
    const r = Math.max(0, Math.min(4, Math.round(rating)));
    return HARVEY_FILLED.repeat(r) + HARVEY_EMPTY.repeat(4 - r);
}

const MAX_BARS = 12;          // bar-chart readability cap
const MAX_TABLE_ROWS_OUT = 20; // per-slide table cap (IR allows more, but a slide of 200 rows is unreadable)

/**
 * Format a numeric value WITH its unit + (optionally) sign so the bar-chart
 * fallback doesn't drop the raw number / direction (audit H8/H11) — the bar
 * length is magnitude-only (`pct`), but the LABEL keeps "EMEA (+20 €m)".
 */
function fmtValue(value: number, unit?: string, signed = false): string {
    const sign = signed && value > 0 ? '+' : '';
    const u = unit === '%' ? '%' : unit ? ` ${unit}` : '';
    return `${sign}${value}${u}`;
}

/** Cap an array to `max`, logging (not silently dropping) when it truncates (audit M6). */
function capWarn<T>(arr: readonly T[], max: number, what: string): T[] {
    if (arr.length > max) logger.warn('Presentation', `storyboard→IR: truncated ${arr.length} ${what} to ${max}`);
    return arr.slice(0, max);
}

/** Map a typed visual_data to a single IR block (Phase-1 existing kinds + H1 fallbacks). */
export function visualDataToBlock(v: VisualData): Block | null {
    switch (v.type) {
        case 'bar': {
            const items = capWarn(v.items, MAX_BARS, 'bar items');
            const max = Math.max(1, ...items.map((i) => Math.abs(i.value)));
            return {
                kind: 'bar-chart',
                bars: items.map((i) => ({ label: `${i.label} (${fmtValue(i.value, v.unit)})`, pct: clampPct((Math.abs(i.value) / max) * 100) })),
                ...(v.unit ? { axisLabel: v.unit } : {}),
            };
        }
        case 'table': {
            const cols = v.columns.slice(0, 8);
            return {
                kind: 'table',
                headers: cols,
                rows: capWarn(v.rows, MAX_TABLE_ROWS_OUT, 'table rows').map((r) => {
                    const cells = r.cells.slice(0, cols.length).map((c) => c.value ?? c.text);
                    while (cells.length < cols.length) cells.push('—'); // pad ragged rows to header count (audit M3)
                    return cells;
                }),
            };
        }
        case 'waterfall':
            // Cluster C: native waterfall block (HTML bridge bars / PPTX shapes).
            return {
                kind: 'waterfall',
                base: { label: v.base.label, value: v.base.value },
                deltas: capWarn(v.deltas, 10, 'waterfall deltas').map((d) => ({ label: d.label, value: d.value })),
                ...(v.total ? { total: { label: v.total.label } } : {}),
                ...(v.unit ? { unit: v.unit } : {}),
            };
        case 'line':
            // Cluster C: native line-chart block (HTML SVG polyline / PPTX line chart).
            return {
                kind: 'line-chart',
                series: capWarn(v.series, 4, 'line series').map((sr) => ({
                    label: sr.label,
                    points: capWarn(sr.points, 20, 'line points').map((p) => ({ x: p.x, y: p.y })),
                })),
                ...(v.series[0]?.unit ? { unit: v.series[0].unit } : {}),
            };
        case '2x2': {
            // Cluster C: a 3×3 styled matrix table — header row = x-axis labels, first
            // column = y-axis labels, the 4 data cells = quadrant regions.
            const byQuadrant = (q: 'tl' | 'tr' | 'bl' | 'br') => v.items.filter((it) => it.quadrant === q).map((it) => it.label).join(', ') || '—';
            return {
                kind: 'table',
                style: 'matrix-2x2',
                headers: [`${v.y_axis.label} / ${v.x_axis.label}`, v.x_axis.low_label, v.x_axis.high_label],
                rows: [
                    [v.y_axis.high_label, byQuadrant('tl'), byQuadrant('tr')],
                    [v.y_axis.low_label, byQuadrant('bl'), byQuadrant('br')],
                ],
            };
        }
        case 'pyramid':
            // Cluster C: native pyramid block (stacked levels).
            return {
                kind: 'pyramid',
                levels: capWarn(v.levels, 6, 'pyramid levels').map((l) => ({ label: l.label, ...(l.detail ? { detail: l.detail } : {}) })),
            };
        case 'harvey': {
            // Cap columns ONCE so headers and every row's rating cells stay the same
            // width (audit M5 — was headers→7 but ratings→columns.length).
            const cols = v.columns.slice(0, 7);
            return {
                kind: 'table',
                style: 'rating', // Cluster C: renderers add a visually-hidden a11y text alternative
                // First header must be non-empty ('text' is min(1), else validateDeckIr
                // rejects the whole deck — latent since Cluster A, caught by the Cluster C test).
                headers: ['Option', ...cols],
                rows: capWarn(v.rows, MAX_TABLE_ROWS_OUT, 'harvey rows').map((row) => [row.label, ...row.ratings.slice(0, cols.length).map(harveyGlyphs)]),
            };
        }
        default:
            return null; // 'bullets' | 'stat-grid' | 'process-flow' | 'none' → carried by core_message paragraph
    }
}

/** True when a catalog `source_ref` names a real origin (a URL or a file/note path). The
 *  active-note placeholder and a raw web-search query are labels, not origins, and are never cited. */
function isCitableSourceRef(ref: string): boolean {
    const raw = ref.trim();
    if (/^https?:\/\//i.test(raw)) return true;
    // Catalog refs for notes/files are vault paths WITH an extension; a typed web-search query
    // (even one containing a slash, "EV/EBITDA forecast 2024") has none.
    return /\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(raw);
}

/** Numbers a reader would take as figures: 2+ digits, decimals, percents, currency, magnitudes —
 *  not "Q3", "3 priorities" or a single digit. */
const FIGURE_IN_TEXT = /\d{2,}|\d[.,]\d|\d\s?%|[€$£]\s?\d|\d\s?(?:k|m|mn|bn|b|million|billion|thousand)\b/i;
/** A number followed by an upper-case ISO currency code ("5 EUR bn") — case-sensitive so "3 and" is not one. */
const FIGURE_WITH_CURRENCY_CODE = /\d\s?(?:EUR|USD|GBP|JPY|CHF|CNY|AUD|CAD|SEK|NOK|DKK|INR|PLN|ZAR)\b/;
const showsFigure = (t: string): boolean => FIGURE_IN_TEXT.test(t) || FIGURE_WITH_CURRENCY_CODE.test(t);

/** A short, readable origin for a catalog `source_ref` (a vault path or a URL):
 *  the note name without folders/extension, or the site's host. Never invents text. */
export function formatSourceRef(ref: string): string {
    const raw = ref.trim();
    if (/^https?:\/\//i.test(raw)) {
        try { return new URL(raw).hostname.replace(/^www\./i, '') || raw; } catch { return raw; }
    }
    const last = raw.split(/[\\/]/).filter(Boolean).pop() ?? raw;
    return last.replace(/\.(md|markdown|txt|pdf|docx?|pptx?|xlsx?|csv|html?)$/i, '') || raw;
}

/** Every evidence id the slide's visual quotes a value from. */
function visualEvidenceIds(v: VisualData): string[] {
    switch (v.type) {
        case 'line': return v.series.flatMap((sr) => sr.points.map((p) => p.evidence_span_id));
        case 'waterfall': return [v.base.evidence_span_id, ...v.deltas.map((d) => d.evidence_span_id)];
        case 'bar': return v.items.map((i) => i.evidence_span_id);
        case '2x2': return v.items.flatMap((i) => (i.evidence_span_id ? [i.evidence_span_id] : []));
        case 'harvey': return v.rows.flatMap((r) => (r.evidence_span_id ? [r.evidence_span_id] : []));
        case 'table': return v.rows.flatMap((r) => r.cells.flatMap((c) => (c.evidence_span_id ? [c.evidence_span_id] : [])));
        default: return [];
    }
}

/**
 * The slide's `sources`: the distinct origins of the evidence it cites, when the slide
 * SHOWS numbers (a numeric visual, or a digit in the title / supporting line). Only
 * spans that exist in the catalog count — a dangling id never becomes a source — and
 * nothing is added when there is no catalog (e.g. a deck rebuilt from a saved note).
 */
function slideSources(slide: StoryboardSlide, catalog: readonly EvidenceSpan[]): string[] {
    if (catalog.length === 0) return [];
    const ids = [...slide.evidence_span_ids, ...visualEvidenceIds(slide.visual_data)];
    const numeric = visualEvidenceIds(slide.visual_data).length > 0 || showsFigure(slide.action_title) || showsFigure(slide.core_message);
    if (!numeric || ids.length === 0) return [];
    const byId = new Map(catalog.map((c) => [c.id, c.source_ref] as const));
    const out: string[] = [];
    for (const id of ids) {
        const ref = byId.get(id);
        if (!ref || !isCitableSourceRef(ref)) continue;
        const name = formatSourceRef(ref);
        if (name && !out.includes(name)) out.push(name);
    }
    return out.slice(0, MAX_SLIDE_SOURCES);
}

/** Options of the deterministic translation; absent = today's behaviour (byte-identical). */
export interface TranslateOptions {
    /** Judgement visuals (Harvey ratings, 2x2 positions), plan §4.3 / O5. 'always' or absent = today's. */
    readonly judgementVisuals?: JudgementVisualsMode;
}

/** True when every rating row / quadrant item cites an evidence span that exists in the catalog. */
function judgementIsGrounded(v: VisualData, catalog: readonly EvidenceSpan[]): boolean {
    const known = new Set(catalog.map((c) => c.id));
    if (v.type === 'harvey') return v.rows.every((r) => !!r.evidence_span_id && known.has(r.evidence_span_id));
    if (v.type === '2x2') return v.items.every((i) => !!i.evidence_span_id && known.has(i.evidence_span_id));
    return true;
}

/** The table of the cited items a judgement visual falls back to (never an ungrounded visual). */
function judgementFallbackTable(v: VisualData): Block | null {
    if (v.type === 'harvey') {
        const cols = v.columns.slice(0, 7);
        return {
            kind: 'table',
            headers: ['Option', ...cols],
            rows: capWarn(v.rows, MAX_TABLE_ROWS_OUT, 'harvey rows').map((row) => [row.label, ...row.ratings.slice(0, cols.length).map((r) => `${Math.max(0, Math.min(4, Math.round(r)))}/4`)]),
        };
    }
    if (v.type === '2x2') {
        const pos = (q: 'tl' | 'tr' | 'bl' | 'br') => {
            const y = q.startsWith('t') ? v.y_axis.high_label : v.y_axis.low_label;
            const x = q.endsWith('l') ? v.x_axis.low_label : v.x_axis.high_label;
            return `${y}, ${x}`;
        };
        return { kind: 'table', headers: ['Item', `${v.y_axis.label} / ${v.x_axis.label}`], rows: v.items.map((it) => [it.label, pos(it.quadrant)]) };
    }
    return null;
}

function visualBlockFor(v: VisualData, catalog: readonly EvidenceSpan[], options: TranslateOptions): Block | null {
    const mode = options.judgementVisuals ?? 'always';
    if ((v.type === 'harvey' || v.type === '2x2') && (mode === 'off' || (mode === 'grounded-only' && !judgementIsGrounded(v, catalog)))) {
        return judgementFallbackTable(v);
    }
    return visualDataToBlock(v);
}

function slideToIr(slide: StoryboardSlide, catalog: readonly EvidenceSpan[], options: TranslateOptions = {}): SlideIr {
    const blocks: Block[] = [];
    let restated = false;
    if (slide.points?.length) {
        // Content contract: the slide's items in their plain layout (steps a process, figures cards, a list).
        const items = outlineItems(slide.id, slide.points);
        blocks.push(...outlineBlocks(items));
        // A text visual that only restates the lines is not drawn beside them: nothing shows twice.
        restated = visualRestatesLines(slide.visual_data, items);
        if (restated) logger.debug('Presentation', `slide ${slide.id}: its ${slide.visual_data.type} restates its lines, so only the lines are shown`);
    } else if (slide.core_message && slide.core_message !== slide.action_title) {
        // Supporting line first (Gestalt: title carries the message, body supports).
        blocks.push({ kind: 'paragraph', text: slide.core_message });
    }
    const visual = restated ? null : visualBlockFor(slide.visual_data, catalog, options);
    if (visual) blocks.push(visual);
    // Provenance (Cluster C): renderers can surface the action title; audits/repair
    // trace a rendered slide back to its storyboard origin.
    const sources = slideSources(slide, catalog);
    return { id: slide.id, type: 'content', title: slide.action_title, blocks, ...(sources.length > 0 ? { sources } : {}), action_title: slide.action_title, storyboard_slide_id: slide.id };
}

/**
 * DETERMINISTIC translate: ConsultantStoryboard -> SlideDeckIr. Pure; introduces
 * no new numbers. A title slide (the deck thesis) precedes the content slides.
 * Returns `Result` — `validateDeckIr` is the final gate (so a malformed mapping
 * surfaces as an err, never a broken render).
 */
export function translateStoryboardToIr(storyboard: ConsultantStoryboard, catalog: readonly EvidenceSpan[] = [], options: TranslateOptions = {}): Result<SlideDeckIr> {
    // Pick a title-slide id that can't collide with a storyboard slide id (audit M4).
    const usedIds = new Set(storyboard.slides.map((s) => s.id));
    let titleId = 'title';
    for (let n = 1; usedIds.has(titleId); n++) titleId = `title_${n}`;
    const titleSlide: SlideIr = { id: titleId, type: 'title', title: storyboard.thesis, blocks: [] };
    const content = storyboard.slides.map((sl) => slideToIr(sl, catalog, options));
    const deck: SlideDeckIr = { schemaVersion: IR_SCHEMA_VERSION, slides: [titleSlide, ...content] };
    // The translator never builds a timeline or tree: exhibits are the designer's.
    return validateDeckIr(deck, { policy: null });
}

export { ok, err };
