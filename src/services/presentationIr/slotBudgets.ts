/**
 * Slot character budgets (slide-designer-framework plan §2.4): ONE module that derives,
 * from `irLayout` geometry and the `IR_RENDER_SPEC` font sizes, how many characters each
 * primitive's and pattern slot's text box holds. The storyboard/designer prompts, the
 * designer's acceptance checks and the FILL-LOW / FILL-HIGH check all read it, so the
 * prompt and the check cannot drift.
 *
 * FORMULA (an estimate; it is the inverse of `estimateTextHeight` in irLayout.ts, which
 * measures 0.5 em per character and a 1.35 line height, plus 0.05 in):
 *   charsPerLine(widthIn, pt) = max(8, floor(widthIn / (pt × 0.5 / 72)))
 *   linesIn(heightIn, pt)     = max(1, floor((heightIn − 0.05) / (pt × 1.35 / 72)))
 *   slot budget               = min(cap, charsPerLine × lines)
 * where a slot's width is its WORST-CASE box (the narrowest the layout makes it, at the
 * pattern's maximum item count), `lines` is the number of text rows the design gives it,
 * and `cap` is the plan's own limit for the slot (§6.1), so geometry can only tighten it.
 *   slideBodyBudget(irKind) = floor(charsPerLine(contentWidth, pt) × linesIn(bodyHeight, pt) × density)
 * with bodyHeight = CONTENT_HEIGHT − the footer band (source line), `pt` the role font of
 * that primitive and `density` the share of the area its text can fill (bullets leave gaps,
 * charts are mostly graphics): a documented estimate until PR 4's measured checks calibrate it.
 *
 * Pure module: no Obsidian imports.
 */
import { resolveTheme, type ExportTheme } from '../export/exportTheme';
import { CONTENT_HEIGHT, CONTENT_WIDTH, gridColumns, splitColumns } from './irLayout';
import { IR_RENDER_SPEC } from './irRenderSpec';
import type { SlideDeckIr } from './slideIr';

/** The reference theme the budgets are computed for: default scheme, 16 pt body (plan §5.2 core body). */
const REF_THEME: ExportTheme = resolveTheme('navy-gold', '', '', 'Calibri', 16);

const CHAR_EM = 0.5;
const LINE_EM = 1.35;
const BOX_PAD_IN = 0.05;

export function charsPerLine(widthIn: number, pt: number): number {
    const avgCharWidthIn = (pt * CHAR_EM) / 72;
    return Math.max(8, Math.floor(Math.max(0.5, widthIn) / avgCharWidthIn));
}

export function linesIn(heightIn: number, pt: number): number {
    return Math.max(1, Math.floor((heightIn - BOX_PAD_IN) / ((pt * LINE_EM) / 72)));
}

interface SlotSpec {
    readonly widthIn: number;
    readonly lines: number;
    readonly pt: number;
    /** The plan's own limit for this slot (§6.1); geometry can only tighten it. */
    readonly cap?: number;
}

const F = IR_RENDER_SPEC.font;
const BODY_PT = F.paragraphPt(REF_THEME);
const CAPTION_PT = F.captionPt(REF_THEME);
const SMALL_PT = F.statLabelPt(REF_THEME);
const TABLE_PT = F.tablePt(REF_THEME);
const COLS = (n: number): number => gridColumns(n)[0].w;
const COL_W = splitColumns().left.w;

/** Slots by primitive id, then slot name. The FIRST slot of each is its primary one. */
const SLOT_SPECS: Readonly<Record<string, Readonly<Record<string, SlotSpec>>>> = {
    'slide-title': { title: { widthIn: CONTENT_WIDTH, lines: 2, pt: F.slideTitlePt } },
    // ── primitives ──────────────────────────────────────────────────────────
    bullets: { label: { widthIn: CONTENT_WIDTH - IR_RENDER_SPEC.geometry.bulletIndentIn, lines: 2, pt: BODY_PT } },
    none: { label: { widthIn: CONTENT_WIDTH, lines: 3, pt: BODY_PT } },
    heading: { label: { widthIn: CONTENT_WIDTH, lines: 1, pt: F.headingPt(1) } },
    subhead: { label: { widthIn: CONTENT_WIDTH, lines: 1, pt: F.subheadPt(REF_THEME) } },
    paragraph: { label: { widthIn: CONTENT_WIDTH, lines: 5, pt: BODY_PT } },
    caption: { label: { widthIn: CONTENT_WIDTH, lines: 1, pt: CAPTION_PT } },
    callout: { label: { widthIn: CONTENT_WIDTH, lines: 3, pt: BODY_PT } },
    'two-column': { label: { widthIn: COL_W, lines: 2, pt: BODY_PT } },
    'stat-grid': {
        label: { widthIn: COLS(6), lines: 2, pt: SMALL_PT },
        value: { widthIn: COLS(6), lines: 1, pt: IR_RENDER_SPEC.statValueFontPt(6) },
    },
    'bar-chart': { label: { widthIn: 2.5, lines: 1, pt: F.barLabelPt(REF_THEME) } },
    'line-chart': { label: { widthIn: 2.5, lines: 1, pt: SMALL_PT } },
    waterfall: { label: { widthIn: CONTENT_WIDTH / 12, lines: 2, pt: SMALL_PT } },
    pyramid: { label: { widthIn: CONTENT_WIDTH / 2, lines: 1, pt: BODY_PT } },
    timeline: { label: { widthIn: 2.4, lines: 3, pt: SMALL_PT, cap: 60 } },
    tree: { label: { widthIn: 2.6, lines: 3, pt: SMALL_PT, cap: 40 } },
    'process-flow': { title: { widthIn: COLS(8), lines: 2, pt: F.processStepPt(REF_THEME) } },
    table: { label: { widthIn: CONTENT_WIDTH / 4, lines: 2, pt: TABLE_PT } },
    'matrix-2x2': { label: { widthIn: COL_W, lines: 1, pt: TABLE_PT } },
    harvey: { label: { widthIn: CONTENT_WIDTH / 4, lines: 1, pt: TABLE_PT } },
    // ── wave-1 patterns (worst case = the pattern's maximum item count, §6.1) ──
    'key-figure': {
        label: { widthIn: CONTENT_WIDTH * 0.7, lines: 1, pt: BODY_PT + 2, cap: 60 },
        value: { widthIn: 4.0, lines: 1, pt: 54, cap: 12 },
        line: { widthIn: CONTENT_WIDTH, lines: 1, pt: BODY_PT, cap: 90 },
    },
    'kpi-row': {
        label: { widthIn: COLS(5), lines: 2, pt: CAPTION_PT, cap: 40 },
        value: { widthIn: COLS(5), lines: 1, pt: 32, cap: 10 },
        delta: { widthIn: COLS(5), lines: 1, pt: CAPTION_PT, cap: 12 },
    },
    'chevron-process': {
        label: { widthIn: COLS(6) * 0.8, lines: 2, pt: CAPTION_PT, cap: 24 },
        detail: { widthIn: COLS(6), lines: 4, pt: CAPTION_PT, cap: 80 },
    },
    'from-to': { side: { widthIn: (CONTENT_WIDTH - 1.0) / 2, lines: 2, pt: BODY_PT, cap: 60 } },
    'status-cards': {
        title: { widthIn: COLS(3), lines: 1, pt: CAPTION_PT, cap: 40 },
        note: { widthIn: COLS(3), lines: 3, pt: CAPTION_PT, cap: 90 },
    },
    'comparison-columns': { cell: { widthIn: COLS(4) - 0.2, lines: 3, pt: CAPTION_PT, cap: 60 } },
    'options-recommendation': {
        name: { widthIn: COLS(4), lines: 2, pt: BODY_PT, cap: 40 },
        point: { widthIn: COLS(4), lines: 3, pt: CAPTION_PT, cap: 80 },
        rationale: { widthIn: COLS(4), lines: 3, pt: CAPTION_PT, cap: 90 },
    },
    'pros-cons': { point: { widthIn: COL_W, lines: 2, pt: BODY_PT, cap: 90 } },
    'next-steps': {
        action: { widthIn: 6.5, lines: 2, pt: BODY_PT, cap: 80 },
        owner: { widthIn: 2.0, lines: 1, pt: CAPTION_PT, cap: 30 },
        date: { widthIn: 1.5, lines: 1, pt: CAPTION_PT, cap: 12 },
    },
    // ── wave-2 patterns without the timeline and tree blocks (PR 7) ──
    'before-after': { point: { widthIn: (CONTENT_WIDTH - 1.0) / 2 - 0.6, lines: 3, pt: BODY_PT, cap: 90 } },
    agenda: { title: { widthIn: CONTENT_WIDTH / 2 - 1.2, lines: 2, pt: BODY_PT, cap: 50 } },
    quote: {
        text: { widthIn: CONTENT_WIDTH - 0.85, lines: 4, pt: 24, cap: 240 },
        attribution: { widthIn: CONTENT_WIDTH - 0.85, lines: 1, pt: BODY_PT, cap: 60 },
    },
    'risk-matrix': { label: { widthIn: 3.5, lines: 2, pt: BODY_PT, cap: 40 } },
    // ── wave-2 patterns built on the timeline and tree blocks (PR 7) ──
    roadmap: {
        label: { widthIn: 2.4, lines: 3, pt: SMALL_PT, cap: 60 },
        when: { widthIn: 2.4, lines: 1, pt: SMALL_PT, cap: 24 },
    },
    'issue-tree': { node: { widthIn: 2.6, lines: 3, pt: SMALL_PT, cap: 50 } },
    'team-org': {
        name: { widthIn: 2.6, lines: 2, pt: SMALL_PT, cap: 40 },
        role: { widthIn: 2.6, lines: 2, pt: SMALL_PT, cap: 40 },
    },
};

/**
 * The character budget of one slot of a primitive or pattern, or `undefined` when the
 * primitive has no text slots (image, svg, custom) or the slot is unknown. With no slot
 * name, the primitive's primary (first) slot.
 */
/**
 * The step-title budget of a process of `steps` steps: the 8-step (worst-case) budget, widened as
 * the steps get fewer and so wider. A step's title is its own words, never a generic "Step n".
 */
export function processTitleMax(steps: number): number {
    const at8 = budgetFor('process-flow', 'title') ?? 32;
    return Math.floor((at8 * 8) / Math.max(2, Math.min(8, steps)));
}

/** The label budget of a stat grid of `cards` cards: the 6-card (worst-case) budget, widened as the cards get wider. */
export function statLabelMax(cards: number): number {
    const at6 = budgetFor('stat-grid', 'label') ?? 40;
    return Math.floor((at6 * 6) / Math.max(1, Math.min(6, cards)));
}

export function budgetFor(primitiveId: string, slot?: string): number | undefined {
    const slots = SLOT_SPECS[primitiveId];
    if (!slots) return undefined;
    const spec = slot === undefined ? Object.values(slots)[0] : slots[slot];
    if (!spec) return undefined;
    const geometric = charsPerLine(spec.widthIn, spec.pt) * spec.lines;
    return spec.cap === undefined ? geometric : Math.min(spec.cap, geometric);
}

/** The slot names a primitive defines, primary first. */
export function slotsOf(primitiveId: string): string[] {
    return Object.keys(SLOT_SPECS[primitiveId] ?? {});
}

/** The plan's own limit for a slot (geometry only tightens it), when it has one. */
export function slotCap(primitiveId: string, slot: string): number | undefined {
    return SLOT_SPECS[primitiveId]?.[slot]?.cap;
}

/** What share of the body area an IR kind's text can fill, and the role font it is set in. */
const BODY_PROFILE: Readonly<Record<string, { pt: number; density: number; columns?: number }>> = {
    paragraph: { pt: BODY_PT, density: 0.9 },
    bullets: { pt: BODY_PT, density: 0.8 },
    callout: { pt: BODY_PT, density: 0.5 },
    custom: { pt: BODY_PT, density: 0.5 },
    'two-column': { pt: BODY_PT, density: 0.8, columns: 2 },
    table: { pt: TABLE_PT, density: 0.6 },
    'stat-grid': { pt: SMALL_PT, density: 0.25 },
    'bar-chart': { pt: SMALL_PT, density: 0.25 },
    waterfall: { pt: SMALL_PT, density: 0.25 },
    'line-chart': { pt: SMALL_PT, density: 0.2 },
    pyramid: { pt: BODY_PT, density: 0.2 },
    timeline: { pt: SMALL_PT, density: 0.2 },
    tree: { pt: SMALL_PT, density: 0.2 },
    'process-flow': { pt: SMALL_PT, density: 0.3 },
    pattern: { pt: BODY_PT, density: 0.5 },
    heading: { pt: F.headingPt(1), density: 0.1 },
    subhead: { pt: F.subheadPt(REF_THEME), density: 0.1 },
    caption: { pt: CAPTION_PT, density: 0.1 },
    image: { pt: CAPTION_PT, density: 0.05 },
    svg: { pt: CAPTION_PT, density: 0.05 },
};

/** The body area under the title: the content zone less one source line and its gaps. */
function bodyHeightIn(): number {
    const footer = IR_RENDER_SPEC.geometry.footer;
    const sourceLine = (F.footerLinePt(REF_THEME) * LINE_EM) / 72;
    return CONTENT_HEIGHT - footer.gapIn - sourceLine - footer.bandClearIn;
}

/**
 * How many characters of body text a content slide holds when its exhibit is `irKind`
 * (the FILL-LOW / FILL-HIGH reference and the designer menu's per-entry budget).
 * `undefined` for an unknown kind: the check is then skipped ("budget unknown").
 */
export function slideBodyBudget(irKind: string): number | undefined {
    const profile = BODY_PROFILE[irKind];
    if (!profile) return undefined;
    const columns = profile.columns ?? 1;
    const width = columns === 1 ? CONTENT_WIDTH : COL_W;
    const perColumn = charsPerLine(width, profile.pt) * linesIn(bodyHeightIn(), profile.pt);
    return Math.floor(perColumn * columns * profile.density);
}

/** FILL-* budget of an IR slide: by its main exhibit (the first block that is not text), else prose. */
export function irSlideBudget(slide: SlideDeckIr['slides'][number]): number | undefined {
    const exhibit = slide.blocks.find((b) => b.kind !== 'paragraph' && b.kind !== 'subhead' && b.kind !== 'heading' && b.kind !== 'caption');
    return slideBodyBudget(exhibit?.kind ?? 'paragraph');
}
