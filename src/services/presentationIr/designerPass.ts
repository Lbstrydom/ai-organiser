/**
 * The designer pass (slide-designer-framework plan §2.3): ONE constrained model pass,
 * between outline approval and the build, that chooses each slide's exhibit from a
 * menu built by code. The designer fills slots BY REFERENCE to the slide's items and
 * writes no claims; code accepts or refuses every answer, and a refused slide keeps
 * the outline's own visual. Any failure returns the outline unchanged with the
 * `designer-pass-skipped` code, so the deck always builds.
 *
 * The model call is injected (`DesignerLlm`), so this module stays pure and testable.
 * Off (policy.designerPass false) the caller never calls it: the build is byte-identical.
 */
import type { Result } from '../../core/result';
import { ok, err } from '../../core/result';
import { tryExtractJson } from '../../utils/responseParser';
import { logger } from '../../utils/logger';
import type { ConsultantStoryboard, EvidenceSpan, StoryboardSlide, VisualData } from './consultantStoryboard';
import type { Block, SlideDeckIr, SlideIr } from './slideIr';
import { validateDeckIr, IR_SCHEMA_VERSION_PATTERNS } from './slideIr';
import { translateStoryboardToIr } from './storyboardService';
import type { TranslateOptions } from './storyboardService';
import type { PresentationFeaturePolicy } from './featurePolicy';
import type { Finding } from './findings';
import { boundDetail } from './findings';
import type { SlideItem } from './designerItems';
import { slideItems, numberTokens } from './designerItems';
import type { MenuEntry } from './designerMenu';
import { buildSlideMenu, buildEntryBlock, entryNamed } from './designerMenu';
import { buildDesignerStablePrefix, buildDesignerBody, buildDesignerRepairBody } from './designerPrompts';
import type { DesignerPatternAnswer, PatternAcceptance } from './designerPatterns';
import { acceptPatternAnswer, groundDesignedPattern } from './designerPatterns';
import { outlineItems, outlineMessage } from './outlineItems';
import { outlineBlocks } from './outlineBlocks';

/** At most this many slides per designer call (§2.3, audit r1 M5). */
export const MAX_SLIDES_PER_BATCH = 8;
/** At most this many characters of slide-and-menu body per call (the stable prefix excluded). */
export const MAX_BATCH_CHARS = 24_000;
/** Menu cut for the oversized-slide test (audit r2 M1). */
const MIN_MENU_FOR_SIZE_TEST = 3;
/** Output tokens one slide's answer may need at most (the largest pattern at capacity; pinned by a test). */
export const MAX_ANSWER_TOKENS = 700;

const MAX_HEADER = 60;
const MAX_UNIT_PERIOD = 40;
const MAX_REASON = 120;

/** The injected model call: stable prefix (cached) + body; returns the raw text. */
export type DesignerLlm = (stablePrefix: string, body: string, opts: { maxTokens: number; label: string }) => Promise<Result<string>>;

/** One bounded count of model calls (§2.3 "Call budget", audit r2 H1): announces and enforces the same ceiling. */
export class CallBudget {
    private used = 0;
    constructor(readonly limit: number) {}
    /** Take one call; false (and nothing taken) once the ceiling is reached. */
    take(): boolean {
        if (this.used >= this.limit) return false;
        this.used++;
        return true;
    }
    get spent(): number { return this.used; }
    get remaining(): number { return Math.max(0, this.limit - this.used); }
}

export interface SlidePlan {
    readonly slide: StoryboardSlide;
    readonly items: readonly SlideItem[];
    readonly menu: readonly MenuEntry[];
    /** The serialised body size of this slide with its menu. */
    readonly chars: number;
}

export interface BatchPlan {
    readonly batches: readonly (readonly string[])[];
    readonly skipped: readonly { slideId: string; reason: 'designer-input-too-large' | 'nothing-to-design' }[];
    /** Slides admitted only with their menu cut to its first entries: slideId -> entries kept (audit A-r1 M2). */
    readonly cutMenus: ReadonlyMap<string, number>;
}

/** Characters the slide occupies in a designer body (the same function the body builder uses). */
function slideBodyChars(slide: StoryboardSlide, items: readonly SlideItem[], menu: readonly MenuEntry[]): number {
    return buildDesignerBody([{ slide, items, menu }]).length;
}

/** Build each slide's items and menu (pure). */
export function planSlides(storyboard: ConsultantStoryboard, policy: PresentationFeaturePolicy): SlidePlan[] {
    return storyboard.slides.map((slide) => {
        const items = slideItems(slide);
        const menu = buildSlideMenu(slide, items, policy);
        return { slide, items, menu, chars: slideBodyChars(slide, items, menu) };
    });
}

/**
 * The deterministic batch plan (§2.3 "Bounded payload"): slides in deck order, a batch
 * closes at 8 slides or when the next slide would pass 24,000 characters. A slide whose
 * own body with its menu cut to 3 entries still passes the limit is not sent.
 */
export function planDesignerBatches(plans: readonly SlidePlan[]): BatchPlan {
    const batches: string[][] = [];
    const skipped: { slideId: string; reason: 'designer-input-too-large' | 'nothing-to-design' }[] = [];
    const cutMenus = new Map<string, number>();
    let current: string[] = [];
    let size = 0;
    for (const p of plans) {
        if (p.menu.length === 0) { skipped.push({ slideId: p.slide.id, reason: 'nothing-to-design' }); continue; }
        let chars = p.chars;
        if (chars > MAX_BATCH_CHARS) {
            const cut = slideBodyChars(p.slide, p.items, p.menu.slice(0, MIN_MENU_FOR_SIZE_TEST));
            if (cut > MAX_BATCH_CHARS) { skipped.push({ slideId: p.slide.id, reason: 'designer-input-too-large' }); continue; }
            chars = cut;
            cutMenus.set(p.slide.id, MIN_MENU_FOR_SIZE_TEST);
        }
        if (current.length > 0 && (current.length >= MAX_SLIDES_PER_BATCH || size + chars > MAX_BATCH_CHARS)) {
            batches.push(current);
            current = [];
            size = 0;
        }
        current.push(p.slide.id);
        size += chars;
    }
    if (current.length > 0) batches.push(current);
    return { batches, skipped, cutMenus };
}

/** Designer calls the plan may need: one per batch plus one unreadable-answer repair per batch. */
export function designerCallCeiling(plan: BatchPlan): number {
    return plan.batches.length * 2;
}

// ── Answers ─────────────────────────────────────────────────────────────────

export type DesignerAnswer =
    | { slideId: string; outcome: 'keep' }
    | { slideId: string; outcome: 'visual'; entryId: string; exhibitHeader?: string; unitPeriod?: string }
    | { slideId: string; outcome: 'split'; reason: string; splitAfterItemRef: string }
    | DesignerPatternAnswer;

function str(v: unknown): string | undefined {
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** Parse the designer's answer list. Degrades per answer: a malformed answer is dropped (that slide keeps its visual). */
export function parseDesignerAnswers(raw: string): Result<DesignerAnswer[]> {
    const json = tryExtractJson(raw);
    const list = Array.isArray(json) ? json : json && typeof json === 'object' && Array.isArray((json as { answers?: unknown }).answers) ? (json as { answers: unknown[] }).answers : null;
    if (!list) return err('designer: no answer list in response');
    const out: DesignerAnswer[] = [];
    for (const a of list.slice(0, 200)) {
        if (!a || typeof a !== 'object') continue;
        const r = a as Record<string, unknown>;
        const slideId = str(r.slideId);
        if (!slideId) continue;
        switch (r.outcome) {
            case 'keep': out.push({ slideId, outcome: 'keep' }); break;
            case 'visual': {
                const entryId = str(r.entryId);
                if (!entryId) break;
                out.push({ slideId, outcome: 'visual', entryId, ...(str(r.exhibitHeader) ? { exhibitHeader: str(r.exhibitHeader) } : {}), ...(str(r.unitPeriod) ? { unitPeriod: str(r.unitPeriod) } : {}) });
                break;
            }
            case 'split': {
                const ref = str(r.splitAfterItemRef);
                if (ref) out.push({ slideId, outcome: 'split', reason: (str(r.reason) ?? '').slice(0, MAX_REASON), splitAfterItemRef: ref });
                break;
            }
            case 'pattern': {
                const entryId = str(r.entryId);
                // No slots is a whole answer for an entry that lists none; one that needs them refuses it with a reason.
                if (entryId) out.push({ slideId, outcome: 'pattern', entryId, slots: r.slots && typeof r.slots === 'object' ? r.slots as Record<string, unknown> : {} });
                break;
            }
            default: break;
        }
    }
    return ok(out);
}

// ── Acceptance ──────────────────────────────────────────────────────────────

export type SlideDecision =
    | { kind: 'keep' }
    | { kind: 'visual'; entry: MenuEntry; exhibitHeader?: string; unitPeriod?: string }
    | { kind: 'split'; afterItemId: string }
    | { kind: 'pattern'; entry: MenuEntry; accepted: PatternAcceptance };

export interface AcceptResult {
    readonly decision: SlideDecision;
    /** Why a non-keep answer was refused (the slide then keeps its visual). */
    readonly refused?: string;
}

/** Numbers the slide's outline states (title, message, visual rows). */
export function slideNumbers(slide: StoryboardSlide, items: readonly SlideItem[]): Set<string> {
    return new Set([...numberTokens(slide.action_title), ...items.flatMap((i) => numberTokens(i.text))]);
}

function textAllowed(text: string | undefined, max: number, numbers: Set<string>): string | null {
    if (text === undefined) return null;
    if (text.length > max) return 'over-budget';
    if (numberTokens(text).some((n) => !numbers.has(n))) return 'invented-number';
    return null;
}

/** Code acceptance of one answer for one slide (§2.3). Never throws. */
export function acceptAnswer(answer: DesignerAnswer | undefined, plan: SlidePlan): AcceptResult {
    if (!answer || answer.outcome === 'keep') return { decision: { kind: 'keep' } };
    const numbers = slideNumbers(plan.slide, plan.items);
    if (answer.outcome === 'split') {
        const idx = plan.items.findIndex((i) => i.itemId === answer.splitAfterItemRef);
        if (idx < 0) return { decision: { kind: 'keep' }, refused: 'foreign-item' };
        const kind = plan.items[idx].kind;
        const sameKind = plan.items.filter((i) => i.kind === kind);
        const pos = sameKind.findIndex((i) => i.itemId === answer.splitAfterItemRef);
        // A split leaves at least one item of that kind on each side.
        if (pos < 0 || pos >= sameKind.length - 1) return { decision: { kind: 'keep' }, refused: 'bad-split' };
        // A waterfall is cumulative: its second half would need a derived starting value, so it is not split (audit A-r1 H7).
        if (kind === 'row' && plan.slide.visual_data.type === 'waterfall') return { decision: { kind: 'keep' }, refused: 'bad-split' };
        // Only when the items exceed every entry's capacity (§2.3).
        const fits = plan.menu.some((m) => m.itemKind === kind && sameKind.length <= m.maxItems);
        if (fits) return { decision: { kind: 'keep' }, refused: 'split-not-needed' };
        return { decision: { kind: 'split', afterItemId: answer.splitAfterItemRef } };
    }
    // The menu says what an entry is; whether the answer called it a visual or a pattern changes nothing.
    const entry = entryNamed(plan.menu, answer.entryId);
    if (!entry) return { decision: { kind: 'keep' }, refused: 'off-menu' };
    if (entry.kind === 'pattern') {
        const slots = answer.outcome === 'pattern' ? answer.slots : {};
        const res = acceptPatternAnswer({ slideId: answer.slideId, outcome: 'pattern', entryId: entry.id, slots }, entry, plan.items, plan.slide);
        return res.ok ? { decision: { kind: 'pattern', entry, accepted: res.value } } : { decision: { kind: 'keep' }, refused: res.error };
    }
    const { exhibitHeader, unitPeriod } = answer.outcome === 'visual' ? answer : { exhibitHeader: undefined, unitPeriod: undefined };
    const bad = textAllowed(exhibitHeader, MAX_HEADER, numbers) ?? textAllowed(unitPeriod, MAX_UNIT_PERIOD, numbers);
    if (bad) return { decision: { kind: 'keep' }, refused: bad };
    return { decision: { kind: 'visual', entry, ...(exhibitHeader ? { exhibitHeader } : {}), ...(unitPeriod ? { unitPeriod } : {}) } };
}

// ── From decisions to IR ────────────────────────────────────────────────────

/** Rows of a visual kept by a split (lossless subset). A waterfall is never split (see acceptAnswer). */
function subsetVisual(v: VisualData, keep: (rowIndex: number) => boolean): VisualData {
    switch (v.type) {
        case 'bar': return { ...v, items: v.items.filter((_, i) => keep(i)) };
        case 'table': return { ...v, rows: v.rows.filter((_, i) => keep(i)) };
        case 'line': return { ...v, series: v.series.filter((_, i) => keep(i)) };
        case '2x2': return { ...v, items: v.items.filter((_, i) => keep(i)) };
        case 'harvey': return { ...v, rows: v.rows.filter((_, i) => keep(i)) };
        case 'pyramid': return { ...v, levels: v.levels.filter((_, i) => keep(i)) };
        default: return v;
    }
}

function isEmptyVisual(v: VisualData): boolean {
    switch (v.type) {
        case 'bar': case '2x2': return v.items.length === 0;
        case 'table': case 'harvey': return v.rows.length === 0;
        case 'line': return v.series.length === 0;
        case 'pyramid': return v.levels.length < 2;
        case 'waterfall': return v.deltas.length === 0;
        default: return false;
    }
}

/** A slide id that cannot collide: the parent id + a reserved suffix (debt C4). */
function continuationId(parent: string, used: Set<string>): string {
    let id = `${parent}~2`;
    for (let n = 3; used.has(id); n++) id = `${parent}~${n}`;
    used.add(id);
    return id;
}

/** The two storyboard halves of an accepted split (titles and texts come only from the parent). */
export function splitSlide(slide: StoryboardSlide, items: readonly SlideItem[], afterItemId: string, used: Set<string>): [StoryboardSlide, StoryboardSlide] {
    const pivot = items.find((i) => i.itemId === afterItemId)!;
    const sentences = items.filter((i) => i.kind === 'sentence');
    const second = { ...slide, id: continuationId(slide.id, used), action_title: `${slide.action_title} (continued)` };
    if (pivot.role !== undefined && slide.points?.length) {
        // Content contract: split between top-level lines, after the line holding the pivot; its subtree stays whole.
        const all = outlineItems(slide.id, slide.points);
        let top = all.findIndex((i) => i.id === pivot.itemId);
        while (top > 0 && all[top].depth > 0) top--;
        const cut = all.slice(0, top + 1).filter((i) => i.depth === 0).length;
        const firstLines = slide.points.slice(0, cut);
        const secondLines = slide.points.slice(cut);
        const firstSlide: StoryboardSlide = { ...slide, points: firstLines, core_message: outlineMessage(firstLines, slide.id) };
        const secondSlide: StoryboardSlide = { ...second, points: secondLines, core_message: outlineMessage(secondLines, second.id), visual_data: { type: 'none' }, suggested_visual: 'none' };
        return secondLines.length ? [firstSlide, secondSlide] : [slide, { ...second, points: undefined, core_message: slide.action_title, visual_data: { type: 'none' }, suggested_visual: 'none' }];
    }
    if (pivot.kind === 'sentence') {
        const cut = sentences.findIndex((i) => i.itemId === afterItemId) + 1;
        return [
            { ...slide, core_message: sentences.slice(0, cut).map((i) => i.text).join(' ') },
            { ...second, core_message: sentences.slice(cut).map((i) => i.text).join(' '), visual_data: { type: 'none' }, suggested_visual: 'none' },
        ];
    }
    const rows = items.filter((i) => i.kind === 'row');
    const cut = rows.findIndex((i) => i.itemId === afterItemId) + 1;
    const firstVisual = subsetVisual(slide.visual_data, (i) => i < cut);
    const secondVisual = subsetVisual(slide.visual_data, (i) => i >= cut);
    return [
        { ...slide, visual_data: firstVisual },
        // The continuation repeats no prose: its message is the parent's title restated as context.
        { ...second, core_message: slide.action_title, visual_data: isEmptyVisual(secondVisual) ? { type: 'none' } : secondVisual },
    ];
}

/**
 * A slide under the content contract, recomposed around its designed block: the lines before the
 * first line the block uses, the block, the lines after it (each in their plain layout), then the
 * outline's own visual unless the block was built from its rows. Every line is shown exactly once.
 */
function composeTyped(irSlide: SlideIr, slide: StoryboardSlide, designed: Block | readonly Block[], used: ReadonlySet<string>): SlideIr {
    const added: readonly Block[] = Array.isArray(designed) ? designed : [designed as Block];
    const lines = outlineItems(slide.id, slide.points);
    const bodyCount = outlineBlocks(lines).length;
    const firstUsed = lines.findIndex((l) => used.has(l.id));
    const left = lines.filter((l) => !used.has(l.id));
    const before = firstUsed < 0 ? left : left.filter((l) => lines.indexOf(l) < firstUsed);
    const after = firstUsed < 0 ? [] : left.filter((l) => lines.indexOf(l) > firstUsed);
    const rowsUsed = [...used].some((id) => !lines.some((l) => l.id === id));
    const visual = rowsUsed ? [] : irSlide.blocks.slice(bodyCount);
    return { ...irSlide, blocks: [...outlineBlocks(before), ...added, ...outlineBlocks(after), ...visual] };
}

/** Replace the outline visual of an IR slide with a designed block; sentence-built blocks replace the paragraph too. */
function applyDesignedBlock(irSlide: SlideIr, designed: Block | readonly Block[], consumesSentences: boolean): SlideIr {
    const added: readonly Block[] = Array.isArray(designed) ? designed : [designed as Block];
    const blocks = irSlide.blocks.filter((b, i) => !(consumesSentences && i === 0 && b.kind === 'paragraph'));
    // The translator emits [paragraph?, visual?]; the visual is the last non-paragraph block.
    const visualIdx = blocks.findIndex((b) => b.kind !== 'paragraph');
    if (visualIdx >= 0) blocks.splice(visualIdx, 1, ...added);
    else blocks.push(...added);
    return { ...irSlide, blocks };
}

export interface DesignOutcome {
    readonly accepted: readonly { slideId: string; choice: string }[];
    readonly refused: readonly { slideId: string; reason: string }[];
    readonly skipped: readonly { slideId: string; reason: string }[];
    readonly splits: readonly string[];
    readonly findings: readonly Finding[];
}

/**
 * Wrap the deterministic translator (§2.3 "From answer to IR"): kept, refused and
 * unanswered slides go through `translateStoryboardToIr` unchanged; designed slides get
 * their block; a split yields two slides. The deck is validated as a whole.
 */
export function designedStoryboardToIr(
    storyboard: ConsultantStoryboard,
    plans: readonly SlidePlan[],
    decisions: ReadonlyMap<string, SlideDecision>,
    catalog: readonly EvidenceSpan[],
    policy: PresentationFeaturePolicy,
    translate: TranslateOptions = {},
): Result<SlideDeckIr> {
    const used = new Set(storyboard.slides.map((s) => s.id));
    const expanded: StoryboardSlide[] = [];
    const continuationParent = new Map<string, string>();
    const blockFor = new Map<string, { block: Block | readonly Block[]; consumesSentences: boolean; itemIds?: readonly string[]; slide: StoryboardSlide }>();
    let hasPattern = false;
    for (const p of plans) {
        const d = decisions.get(p.slide.id) ?? { kind: 'keep' };
        if (d.kind === 'split') {
            const [first, second] = splitSlide(p.slide, p.items, d.afterItemId, used);
            continuationParent.set(second.id, p.slide.id);
            expanded.push(first, second);
            continue;
        }
        expanded.push(p.slide);
        if (d.kind === 'visual') {
            const built = buildEntryBlock(d.entry, p.slide, p.items, { exhibitHeader: d.exhibitHeader, unitPeriod: d.unitPeriod });
            if (built) blockFor.set(p.slide.id, { block: built, consumesSentences: d.entry.itemKind === 'sentence', itemIds: d.entry.itemIds, slide: p.slide });
        } else if (d.kind === 'pattern') {
            // Quotes and judgement placements are checked against the catalog, as the translator does for 2x2 and Harvey.
            blockFor.set(p.slide.id, { block: groundDesignedPattern(d.accepted.block, catalog, translate.judgementVisuals ?? 'always'), consumesSentences: d.accepted.consumesSentences, itemIds: d.accepted.itemIds, slide: p.slide });
            // A timeline or tree block built by a wave-2 pattern is not a pattern block: the schema version stays.
            if ((d.accepted.block as { kind?: string }).kind === 'pattern') hasPattern = true;
        }
    }
    const base = translateStoryboardToIr({ ...storyboard, slides: expanded }, catalog, translate);
    if (!base.ok) return base;
    const slides = base.value.slides.map((s) => {
        const designed = s.storyboard_slide_id ? blockFor.get(s.storyboard_slide_id) : undefined;
        if (!designed || s.id !== s.storyboard_slide_id) return s;
        if (designed.itemIds && designed.slide.points?.length) return composeTyped(s, designed.slide, designed.block, new Set(designed.itemIds));
        return applyDesignedBlock(s, designed.block, designed.consumesSentences);
    });
    // Split halves point back to their parent (debt C4), from the record made at the split,
    // never inferred from an id's shape (audit A-r1 H5).
    const withParents = slides.map((s) => {
        const parent = continuationParent.get(s.id);
        return parent ? { ...s, storyboard_slide_id: parent } : s;
    });
    const deck: SlideDeckIr = { ...base.value, slides: withParents, ...(hasPattern ? { schemaVersion: IR_SCHEMA_VERSION_PATTERNS } : {}) };
    // Validated with the policy that offered the exhibits, or every timeline and tree degrades.
    return validateDeckIr(deck, { policy, evidence: catalog });
}

// ── The pass ────────────────────────────────────────────────────────────────

export interface DesignerPassOptions {
    readonly llm: DesignerLlm;
    readonly budget: CallBudget;
    readonly signal?: AbortSignal;
    readonly translate?: TranslateOptions;
    /** A repair round (§2.2 step 10): only these slides are sent; every other slide keeps its outline visual. */
    readonly only?: ReadonlySet<string>;
    /** A repair round: the findings to fix, per slide, shown to the designer after the cache marker. */
    readonly notes?: ReadonlyMap<string, readonly string[]>;
}

export interface DesignerPassResult {
    readonly deck: SlideDeckIr;
    readonly outcome: DesignOutcome;
}

function designerFinding(slideId: string, ruleId: string, detail: string): Finding {
    return {
        id: `${ruleId}:${slideId}`,
        source: 'code',
        family: 'designer',
        ruleId,
        status: 'shadow',
        subject: { slideId },
        predicate: ruleId,
        coverage: 'failed',
        severity: 'minor',
        evidence: { kind: 'storyboard', detail: boundDetail(detail) },
        path: 'storyline',
    };
}

/** One batch: call, one repair on an unreadable answer; err when both fail (the pass is then skipped). */
async function runBatch(ids: readonly string[], byId: ReadonlyMap<string, SlidePlan>, prefix: string, opts: DesignerPassOptions): Promise<Result<DesignerAnswer[]>> {
    const plans = ids.map((id) => ({ ...byId.get(id)!, notes: opts.notes?.get(id) }));
    const body = buildDesignerBody(plans);
    const maxTokens = Math.max(1024, plans.length * MAX_ANSWER_TOKENS);
    if (!opts.budget.take()) return err('designer: call budget exhausted');
    const first = await opts.llm(prefix, body, { maxTokens, label: 'presentation-designer' });
    if (opts.signal?.aborted) return err('Aborted');
    const parsed = first.ok ? parseDesignerAnswers(first.value) : first;
    if (parsed.ok) return parsed;
    if (!first.ok) return err(first.error);
    logger.warn('Presentation', `designer answer unreadable, repairing: ${parsed.error}`);
    if (!opts.budget.take()) return err('designer: call budget exhausted');
    const second = await opts.llm(prefix, buildDesignerRepairBody(body, first.value, parsed.error), { maxTokens, label: 'presentation-designer-repair' });
    if (opts.signal?.aborted) return err('Aborted');
    if (!second.ok) return err(second.error);
    return parseDesignerAnswers(second.value);
}

/**
 * Run the designer pass over an approved storyboard. Result.err means "skipped": the caller
 * shows `designer-pass-skipped` and builds the outline's own visuals. Never throws.
 */
export async function runDesignerPass(
    storyboard: ConsultantStoryboard,
    catalog: readonly EvidenceSpan[],
    policy: PresentationFeaturePolicy,
    opts: DesignerPassOptions,
): Promise<Result<DesignerPassResult>> {
    try {
        const plans = planSlides(storyboard, policy);
        const batchPlan = planDesignerBatches(opts.only ? plans.filter((p) => opts.only!.has(p.slide.id)) : plans);
        // A slide admitted with a cut menu is sent, and judged, with that same cut menu.
        const byId = new Map(plans.map((p) => {
            const keep = batchPlan.cutMenus.get(p.slide.id);
            return [p.slide.id, keep === undefined ? p : { ...p, menu: p.menu.slice(0, keep) }] as const;
        }));
        const prefix = buildDesignerStablePrefix(policy);
        const decisions = new Map<string, SlideDecision>();
        const accepted: { slideId: string; choice: string }[] = [];
        const refused: { slideId: string; reason: string }[] = [];
        const findings: Finding[] = [];
        const skipped = batchPlan.skipped.map((s) => ({ ...s }));
        for (const s of batchPlan.skipped) {
            if (s.reason === 'designer-input-too-large') findings.push(designerFinding(s.slideId, 'designer-input-too-large', 'Slide too large for the designer; it keeps its outline visual.'));
        }
        for (const ids of batchPlan.batches) {
            if (opts.signal?.aborted) return err('Aborted');
            const answers = await runBatch(ids, byId, prefix, opts);
            if (!answers.ok) return err(answers.error);
            const bySlide = new Map(answers.value.map((a) => [a.slideId, a] as const));
            for (const id of ids) {
                const plan = byId.get(id)!;
                const res = acceptAnswer(bySlide.get(id), plan);
                decisions.set(id, res.decision);
                if (res.refused) {
                    refused.push({ slideId: id, reason: res.refused });
                    findings.push(designerFinding(id, 'designer-answer-refused', `Designer answer refused (${res.refused}); the slide keeps its outline visual.`));
                } else if (res.decision.kind !== 'keep') {
                    const choice = res.decision.kind === 'split' ? 'split' : res.decision.entry.id;
                    accepted.push({ slideId: id, choice });
                }
            }
        }
        const deck = designedStoryboardToIr(storyboard, plans, decisions, catalog, policy, opts.translate);
        if (!deck.ok) return err(`designer: ${deck.error}`);
        const splits = [...decisions].filter(([, d]) => d.kind === 'split').map(([id]) => id);
        logger.debug('Presentation', `designer pass: batches=${batchPlan.batches.length} accepted=${accepted.length} refused=${refused.length} skipped=${skipped.length} calls=${opts.budget.spent}`);
        // Which slide got what, and why a refusal or skip happened (codes only, never slide text).
        const detail = [
            ...accepted.map((a) => `${a.slideId}=${a.choice}`),
            ...refused.map((r) => `${r.slideId}!${r.reason}`),
            ...skipped.map((s) => `${s.slideId}-${s.reason}`),
        ];
        if (detail.length) logger.debug('Presentation', `designer pass detail: ${detail.join(' ')}`);
        return ok({ deck: deck.value, outcome: { accepted, refused, skipped, splits, findings } });
    } catch (e) {
        logger.warn('Presentation', `designer pass failed: ${e instanceof Error ? e.message : String(e)}`);
        return err(e instanceof Error ? e.message : 'designer: unknown error');
    }
}
