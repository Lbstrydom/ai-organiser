/**
 * IR → PPTX renderer. Deterministic, never throws — returns `Result`. No DOM
 * parsing: every slide is composed from native pptxgenjs primitives
 * (text boxes, shapes, tables, charts, images) placed by the pure geometry in
 * `irLayout.ts`. This is the core fix for the HTML-reverse-engineering defect.
 *
 * Test/DI seam (plan M3): `opts.pptxModule` injects a pptxgenjs stub so tests
 * can assert which primitives each slide emitted without parsing the .pptx zip,
 * and can force per-block failures to prove isolation.
 *
 * Phase A renders synchronously, so the `custom`/`svg` escape hatch degrades to
 * a labelled placeholder. Phase B injects a canvas/iframe rasterizer (see
 * `RasterizeFn`) to turn those into images. Plan:
 * docs/plans/presentation-structured-ir.md
 */

import { normalisePatternBlock } from './patternBlocks';
import { layoutPattern, patternFallbackNote, type LayoutItem, type LayoutLine, type PatternColor, type PatternFill, type ShapeKind } from './patternLayout';
import { normaliseTimelineBlock, timelineTableBlocks } from './timelineBlocks';
import { layoutTimeline } from './timelineLayout';
import { normaliseTreeBlock, treeListBlocks } from './treeBlocks';
import { layoutTree, TREE_NOTES } from './treeSvg';
import { exhibitEnv, exhibitSlot, exhibitOverrunNotice } from './exhibitEnv';
import type { Result } from '../../core/result';
import { ok, err } from '../../core/result';
import { logger } from '../../utils/logger';
import type { ExportTheme } from '../export/exportTheme';
import { sanitizeSvgMarkup } from '../../utils/svgSanitize';
import {
    CANVAS, MARGIN, CONTENT_TOP, CONTENT_WIDTH, FOOTER_Y,
    splitColumns, gridColumns, estimateTextHeight, tableColumnWidths, TRACKER_Y, TRACKER_H, TRACKER_BOTTOM, safeContentWidth,
} from './irLayout';
import { trackerStrips, type TrackerMode, type TrackerStrip } from './tracker';
import { withStatusColors, statusMarkHex, type StatusColors } from './houseStyleRender';
import type { Block, FidelityNotice, LeafBlock, SlideDeckIr, SlideIr } from './slideIr';
import { contrastTextColor, stripBulletPrefix } from './slideIr';
import { reflowFloorPt } from './typeScale';
import { barAxisLabel, barFigures, figuresFitInside, figureWidthIn } from './barFigures';
import { MIN_SPARE_IN, bodyGrowth, grownPt, grownTheme, wordsFit } from './bodyGrowth';
import { IR_RENDER_SPEC } from './irRenderSpec';
import { fontFloor } from './fontFloor';
import { resolvePresentationIcon } from './iconRegistry';
import {
    base64, createSvgAssetCache, gradientSvgMarkup, renderIconSvgMarkup, addSvgImageSafe,
    type SvgAssetCache,
} from './svgAsset';
import { slideFailureNotice, DEFAULT_PLACEHOLDER_LABEL } from './renderIsolation';
import { slideFooterLines, DEFAULT_SOURCE_LABEL } from './slideFooter';
import { sanitizeExportTheme } from './themeSafe';
// Type-only — erased at compile, so the pure renderer keeps NO runtime
// dependency on the Obsidian-bound brand-asset module (plan M6).
import type { ResolvedBrandAssets } from '../export/brand/brandRenderContext';
import type { OutputSlide, TemplateRenderTarget } from '../slideTemplate/templateLayoutResolver';

// ── Injected pptxgenjs surface (structural typing — avoids `any`) ────────────

interface SlideLike {
    background?: { color: string };
    addText(text: unknown, opts: Record<string, unknown>): void;
    addShape(shape: string, opts: Record<string, unknown>): void;
    addTable(rows: unknown[], opts: Record<string, unknown>): void;
    addChart(type: unknown, data: unknown, opts: Record<string, unknown>): void;
    addImage(opts: Record<string, unknown>): void;
    addNotes(notes: string): void;
}
interface PptxLike {
    layout: string;
    addSlide(): SlideLike;
    write(opts: { outputType: string }): Promise<unknown>;
}
type PptxCtor = new () => PptxLike;

/** Escape-hatch rasterizer (plan H4/G2). Input markup is ALREADY sanitized;
 *  target pixel dims let it wrap text + match aspect ratio. Returns a raster
 *  data-URI. Injected app-side (Phase B); absent in the pure core. */
export type RasterizeFn = (input: { html?: string; svg?: string; widthPx: number; heightPx: number }) => Promise<string>;

export interface RenderPptxOptions {
    barChartStyle?: 'native' | 'bars';
    /** Escape-hatch rasterizer for `custom.html` / fallback `svg` (plan H4). */
    rasterize?: RasterizeFn;
    /** Test seam — inject a pptxgenjs stub/class. Defaults to the real module. */
    pptxModule?: PptxCtor;
    /** Localised label for a slide that fails to render (caller injects via
     *  plugin.t — the renderer stays Obsidian-free). Default English. */
    placeholderLabel?: string;
    /** Localised word printed before a slide's sources ("Source"). Default English. */
    sourceLabel?: string;
    /** Pre-resolved brand assets (icons by concept, both variants). When a slide
     *  references an icon concept present here, the variant PNG matching the
     *  slide background is used; else the existing Lucide path. Absent → Lucide
     *  only (byte-identical to today). */
    brandAssets?: ResolvedBrandAssets;
    /** Plan §5.2. 'reflow': no shrink-to-fit, no silent row truncation (rows continue on a
     *  continuation slide), text at or above its role floor. Absent/'legacy' → today's output. */
    overflowPolicy?: 'legacy' | 'reflow';
    /** Section tracker (plan §7.2 R14), already resolved by the caller (`trackerMode`). Absent/'off': no strip. */
    tracker?: TrackerMode;
    /** Status-mark colours (plan §7.2): recolour ONLY the status marks of a status-cards pattern. Absent: today's tones. */
    statusColors?: StatusColors;
    /**
     * PowerPoint template mode: one generated slide per planned output slide, in plan order. Titles and placeholder
     * text are left to the package writer; only drawn blocks (inside `bodyRect`), the source band and notes are drawn
     * here. Absent → today's output.
     */
    template?: TemplateRenderTarget;
    // NOTE(brand): a centred-logo draw on closing slides is deferred. The inert
    // `drawLogo?: boolean` option was removed (audit M14 — no shipped no-op flag);
    // logos still RESOLVE via `brandAssets.logoLightPng/logoDarkPng` for future
    // use. Re-introduce the option only when the actual draw is implemented.
}

export interface PptxRenderOutput {
    buffer: ArrayBuffer;
    slideCount: number;
    notices: FidelityNotice[];
    downgrades: string[];
    /** Template mode only: the slides drawn, in order, continuations included — what the package writer fills. */
    templatePlan?: OutputSlide[];
}

const hx = (hex: string): string => hex.replace('#', '');

interface RenderState {
    barStyle: 'native' | 'bars';
    theme: ExportTheme;
    rasterize?: RasterizeFn;
    notices: FidelityNotice[];
    downgrades: string[];
    /** Per-export-pass dedup cache for generated SVG assets (icons/gradients). */
    svgCache: SvgAssetCache;
    /** Localised placeholder label for a failed slide (default English). */
    placeholderLabel: string;
    /** Word printed before a slide's sources (default English). */
    sourceLabel: string;
    /** Footer-band Y for the CURRENT slide (safe-area aware). Block-flow helpers
     *  clip against this instead of the module `FOOTER_Y` constant. Reset per
     *  slide; defaults to the module constant when no safe-area is set. */
    footerY: number;
    /** Content width of the CURRENT slide (safe-area aware): a narrower box is a column (exhibit slot). */
    contentW: number;
    /** Pre-resolved brand icon assets (absent → Lucide only). */
    brandAssets?: ResolvedBrandAssets;
    /** Whether the CURRENT slide's background is dark — selects the icon variant
     *  (dark bg → light icon, light bg → dark icon). Reset per slide. */
    slideBgDark: boolean;
    /** Overflow policy for this export (plan §5.2). */
    reflow: boolean;
    /** Tracker strip per content slide index (empty when off). */
    strips: Map<number, TrackerStrip>;
    /** Blocks that did not fit the current slide under reflow: rendered on a continuation slide. */
    continuation?: Block[];
    /** Set when a block was left off a slide (clipped or failed): template mode refuses such a deck. */
    contentLost?: boolean;
    /** A template deck: a caption keeps its room under a picture, and blocks past the body area continue on the next slide. */
    template?: boolean;
    /** Text enlargement of the CURRENT template slide (1 = as designed); `theme` is enlarged with it. */
    scale: number;
    /** Extra height (inches) offered to the block being drawn; 0 except for a table, chart or card row with room under it. */
    grow: number;
    /** A continuation slide: its text keeps the size it had on the first page. */
    continued?: boolean;
    /** A trial draw into a sink, to measure; never sets anything on a slide. */
    trial?: boolean;
    /** A block got less than its natural height. */
    squeezed?: boolean;
    /** A block got less height than it can be read in. */
    cramped?: boolean;
    /** The lowest edge drawn so far (inches). */
    bottom?: number;
}

const RASTER_PX_PER_IN = 96;   // rasteriser pixel hint — NOT the 144 canvas density (debt D6)

/** Icon fill colour from the shared spec (primary | accent). */
const iconColor = (theme: ExportTheme): string =>
    IR_RENDER_SPEC.icon.colorRole === 'primary' ? theme.primaryColor : theme.accentColor;

/**
 * Draw a resolved icon at `rect`, preferring a brand-asset PNG over the Lucide
 * vector (plan §5a G2 / §6).
 *
 * Lookup: the resolved Lucide name doubles as the brand concept key (both are
 * lowercase-hyphen normalised). When `brandAssets.icons` has the concept, the
 * variant PNG matching the slide background is used; on a miss (or no assets) we
 * fall back to the existing Lucide SVG path. `onFail` fires only if the Lucide
 * fallback itself fails (brand-PNG failure silently falls through to Lucide).
 */
function drawIcon(
    s: SlideLike, iconName: string, rect: { x: number; y: number; w: number; h: number },
    st: RenderState, onFail: () => void,
): void {
    const brand = st.brandAssets?.icons.get(iconName);
    if (brand) {
        // dark bg → light icon; light bg → dark icon.
        const png = st.slideBgDark ? brand.lightPng : brand.darkPng;
        if (png) {
            try { s.addImage({ data: png, x: rect.x, y: rect.y, w: rect.w, h: rect.h }); return; }
            catch (e) {
                // Fidelity downgrade — surface it instead of silently falling back
                // to the generic Lucide vector (audit M9/M13).
                logger.warn('Brand', `brand icon raster failed, using Lucide fallback for "${iconName}"`, e);
            }
        }
    }
    addSvgImageSafe(s, renderIconSvgMarkup(iconName, iconColor(st.theme)), rect, onFail, st.svgCache);
}

// Min-font floor helpers (`clampFixedFont`/`fontFloor`/`MinFontRole`) now live in
// `./fontFloor` — the shared home so the spec + both renderers apply identical
// floors (renderer-fidelity Phase 2). Imported above.

// ── Safe-area geometry (plan §7) ─────────────────────────────────────────────
// When `theme.safeArea` is present (brand exports), the content layout rectangle
// is derived from the brand's POTX zones; absent → the current module constants
// (CONTENT_TOP / FOOTER_Y / MARGIN / CONTENT_WIDTH) — byte-identical to today.

/** Resolved content rectangle for a slide (inches on the 13.33×7.5 canvas). */
interface SlideGeometry { left: number; top: number; width: number; footerY: number }

/** Default geometry = the existing module constants (no safe-area). */
const DEFAULT_GEOMETRY: SlideGeometry = { left: MARGIN, top: CONTENT_TOP, width: CONTENT_WIDTH, footerY: FOOTER_Y };

/**
 * Compute the content rectangle for `slideType` from the theme's safe-area.
 *
 * - content / title carry the master logo → reserve `logoReserveIn` on the right.
 * - section / closing centre their own content → logo reserve N/A; footer band
 *   still reserved.
 *
 * Absent `safeArea` → the unchanged default geometry.
 */
function geometryFor(theme: ExportTheme, slideType: SlideIr['type']): SlideGeometry {
    const sa = theme.safeArea;
    if (!sa) return DEFAULT_GEOMETRY;
    const carriesLogo = slideType === 'content' || slideType === 'title';
    return { left: sa.sideMarginIn, top: sa.contentTopIn, width: safeContentWidth(sa, carriesLogo), footerY: sa.footerBandIn };
}

export async function renderDeckToPptx(
    deck: SlideDeckIr,
    theme: ExportTheme,
    opts: RenderPptxOptions = {},
): Promise<Result<PptxRenderOutput>> {
    // Defensive guard (audit M1) — dereference safely before the main try.
    if (!deck || !Array.isArray(deck.slides) || deck.slides.length === 0) return err('empty-deck');

    const notices: FidelityNotice[] = [];
    // D2 — validate the theme ONCE at the boundary (config-sourced, not Zod).
    const safeTheme = withStatusColors(sanitizeExportTheme(theme, f =>
        notices.push({ slideIndex: 0, blockKind: 'paragraph', severity: 'info', description: `theme.${f} invalid; using fallback` })), opts.statusColors);
    const state: RenderState = { barStyle: opts.barChartStyle ?? 'native', theme: safeTheme, rasterize: opts.rasterize, notices, downgrades: [], svgCache: createSvgAssetCache(), placeholderLabel: opts.placeholderLabel ?? DEFAULT_PLACEHOLDER_LABEL, sourceLabel: opts.sourceLabel ?? safeTheme.houseStyle?.sourceLabel ?? DEFAULT_SOURCE_LABEL, footerY: FOOTER_Y, contentW: CONTENT_WIDTH, brandAssets: opts.brandAssets, slideBgDark: false, reflow: opts.overflowPolicy === 'reflow', strips: trackerStrips(deck, opts.tracker ?? 'off'), scale: 1, grow: 0 };

    let pres: PptxLike;
    try {
        const Ctor: PptxCtor = opts.pptxModule ?? ((await import('pptxgenjs')).default as unknown as PptxCtor);
        pres = new Ctor();
        pres.layout = 'LAYOUT_WIDE';
    } catch (e) {
        return err(`fatal: pptxgenjs init failed: ${msg(e)}`);
    }
    // A template deck always reflows: it never ships with rows or blocks missing, and refusing a whole deck over one full slide helps nobody.
    if (opts.template) return renderTemplateDeck(pres, deck, opts.template, { ...state, reflow: true, template: true });

    // D1 — every slide is added; one that fails to render degrades to a VISIBLE
    // placeholder card (+ notice) instead of either sinking the deck or shipping
    // a silent partial slide. Direct rendering preserves the per-OP fallbacks
    // (native-chart→bars, svg-image→solid) that need a synchronous throw — a
    // buffer-then-commit recorder would defer those throws past their try/catch.
    // Blocks are already isolated per-block in flowBlocks; this catches the rare
    // uncaught scaffolding error.
    const slideCount = deck.slides.length;
    let builtCount = 0;
    for (let i = 0; i < deck.slides.length; i++) {
        // Guard addSlide too (audit H2) — if pptxgenjs rejects it, record a
        // notice and skip rather than letting it escape the never-throws contract.
        let s: SlideLike;
        try {
            s = pres.addSlide();
        } catch (e) {
            state.notices.push(slideFailureNotice(i, 'build', e));
            continue;
        }
        try {
            await renderSlide(s, deck.slides[i], i, state);
            builtCount++;
        } catch (e) {
            state.notices.push(slideFailureNotice(i, 'build', e));
            try { buildPptxPlaceholder(s, state); } catch { /* never throw */ }
        }
        // Reflow: what did not fit continues on its own slide, never truncated (plan §5.2, §7.3).
        await renderContinuations(pres, deck.slides[i], i, state);
    }

    // Nothing rendered → don't hand back an all-placeholder deck as success
    // (audit H4/M10).
    if (builtCount === 0) return err('fatal: every slide failed to render');

    try {
        const out = await pres.write({ outputType: 'arraybuffer' });
        const buffer = toArrayBuffer(out);
        if (!buffer) return err('fatal: pptxgenjs returned unexpected output type');
        return ok({ buffer, slideCount, notices: state.notices, downgrades: state.downgrades });
    } catch (e) {
        return err(`fatal: pptx write failed: ${msg(e)}`);
    }
}

/**
 * Template mode: every planned slide is drawn, in order, because the package writer pairs generated slides with the
 * plan one to one; a slide that cannot be added stops the export rather than shifting every later slide.
 */
async function renderTemplateDeck(pres: PptxLike, deck: SlideDeckIr, target: TemplateRenderTarget, st: RenderState): Promise<Result<PptxRenderOutput>> {
    const drawn: OutputSlide[] = [];
    const footerDone = new Set<number>();
    const notesDone = new Set<number>();
    for (const planned of target.plan) {
        const slide = deck.slides[planned.sourceIndex];
        if (!slide) return err('fatal: template plan names a slide the deck does not have');
        for (const n of planned.notices) st.notices.push({ slideIndex: planned.sourceIndex, blockKind: 'paragraph', severity: 'info', description: n });
        let piece: OutputSlide | undefined = planned;
        let before = Number.POSITIVE_INFINITY;
        st.continued = false;
        for (let page = 2; piece; page++) {
            let s: SlideLike;
            try {
                s = pres.addSlide();
            } catch (e) {
                return err(`fatal: pptxgenjs addSlide failed: ${msg(e)}`);
            }
            drawn.push(piece);
            try {
                await renderTemplateSlide(s, slide, piece, st, footerDone, notesDone);
            } catch (e) {
                logger.warn('PptxRender', `template slide ${piece.sourceIndex + 1} failed: ${msg(e)}`);
                st.contentLost = true;
            }
            // A template deck never ships with content missing (plan D7): a dropped block refuses the export.
            if (st.contentLost) return err(contentTooLarge(piece.sourceIndex));
            // Reflow: what did not fit continues on a slide of the same layout, never truncated.
            const rest = st.continuation;
            st.continuation = undefined;
            const left = rest ? rest.reduce((n, b) => n + (b.kind === 'table' ? b.rows.length : 1), 0) : 0;
            if (!rest || left === 0) break;
            if (left >= before) return err(contentTooLarge(piece.sourceIndex));
            before = left;
            const title = `${planned.slots.title ?? slide.title ?? ''} (continued, page ${page})`.trim();
            piece = { ...planned, slots: { title }, blocks: rest, extraNotes: undefined, notices: [] };
            st.continued = true;
        }
    }
    try {
        const out = await pres.write({ outputType: 'arraybuffer' });
        const buffer = toArrayBuffer(out);
        if (!buffer) return err('fatal: pptxgenjs returned unexpected output type');
        return ok({ buffer, slideCount: drawn.length, notices: st.notices, downgrades: st.downgrades, templatePlan: drawn });
    } catch (e) {
        return err(`fatal: pptx write failed: ${msg(e)}`);
    }
}

/** The refusal code with the number of the slide it is about, so the message can say which one to shorten. */
export const CONTENT_TOO_LARGE = 'slide-template-content-too-large';
const contentTooLarge = (sourceIndex: number): string => `${CONTENT_TOO_LARGE}:${sourceIndex + 1}`;

/** Band text when sources move to the notes; generated content, never a UI string. */
const TEMPLATE_SOURCES_IN_NOTES = 'Sources in speaker notes.';

/**
 * The footer lines a band of height `h` shows. All of them when they fit; otherwise as many as fit together with the
 * `moved` line, whose height is reserved first. When even that line alone does not fit, it is still the one line shown:
 * the band then says where the sources are rather than showing part of them.
 */
export function fitBandLines(lines: readonly string[], h: number, movedLine: string, measure: (line: string) => number): { lines: string[]; moved: boolean } {
    const total = lines.reduce((n, l) => n + measure(l), 0);
    if (total <= h) return { lines: [...lines], moved: false };
    const room = h - measure(movedLine);
    const shown: string[] = [];
    let used = 0;
    for (const l of lines) {
        const lh = measure(l);
        if (used + lh > room) break;
        shown.push(l);
        used += lh;
    }
    return { lines: [...shown, movedLine], moved: true };
}

/** One template slide: drawn blocks inside the body area, the source line in its band, notes once per source slide. */
async function renderTemplateSlide(s: SlideLike, slide: SlideIr, piece: OutputSlide, st: RenderState, footerDone: Set<number>, notesDone: Set<number>): Promise<void> {
    const { theme } = st;
    // Content layouts are assumed light, as the template's own text styles decide; icons use the dark variant.
    st.slideBgDark = false;
    const band = piece.sourceBand;
    const notes: string[] = [];
    if (band && !footerDone.has(piece.sourceIndex)) {
        footerDone.add(piece.sourceIndex);
        const lines = slideFooterLines(slide, st.sourceLabel);
        if (lines.length > 0) {
            const pt = Math.max(IR_RENDER_SPEC.font.footerLinePt(theme), reflowFloorPt('secondary', theme, 'footer'));
            // Never shrunk below the floor, never clipped: lines that do not fit the band move, in full, to the notes.
            const shown = fitBandLines(lines, band.h, TEMPLATE_SOURCES_IN_NOTES, (l) => estimateTextHeight(l, band.w, pt));
            if (shown.moved) {
                st.notices.push({ slideIndex: piece.sourceIndex, blockKind: 'paragraph', severity: 'substantive', description: 'core-text-overfull: footnotes and sources moved to the speaker notes.' });
                // The full list, not the band's capped source line.
                const label = st.sourceLabel.trim() || DEFAULT_SOURCE_LABEL;
                notes.push([...(slide.footnotes ?? []), ...((slide.sources?.length ?? 0) > 0 ? [`${label}: ${(slide.sources ?? []).join('; ')}`] : [])].join('\n'));
            }
            s.addText(shown.lines.join('\n'), { x: band.x, y: band.y, w: band.w, h: band.h, fontFace: theme.fontFace, fontSize: pt, color: hx(theme.bodyColor), transparency: 35, valign: 'bottom' });
        }
    }
    if (piece.blocks.length > 0 && piece.bodyRect) {
        const r = piece.bodyRect;
        st.footerY = r.y + r.h;
        st.contentW = r.w;
        const box = { x: r.x, y: r.y, w: r.w };
        const scale = st.continued ? 1 : await bodyGrowth(theme.fontSize, async (k) => tryBlocks(piece.blocks, box, piece.sourceIndex, enlarged(st, k), blockGap(k), true), st.footerY);
        const { scale: was } = st;
        Object.assign(st, { theme: grownTheme(theme, scale), scale });
        try {
            await flowBlocks(s, piece.blocks, box, piece.sourceIndex, st);
        } finally {
            Object.assign(st, { theme, scale: was });
        }
    }
    if (slide.notes && !notesDone.has(piece.sourceIndex)) { notesDone.add(piece.sourceIndex); notes.unshift(slide.notes); }
    if (piece.extraNotes) notes.push(piece.extraNotes);
    if (notes.length > 0) s.addNotes(notes.join('\n\n'));
}

async function renderContinuations(pres: PptxLike, slide: SlideIr, index: number, st: RenderState): Promise<void> {
    // No page cap: every page places at least one row, so the remainder shrinks each time. A
    // remainder that does not shrink is the only stop, reported, never silent (audit C r4 H3).
    const size = (bs: readonly Block[]): number => bs.reduce((n, b) => n + (b.kind === 'table' ? b.rows.length : 1), 0);
    let before = Number.POSITIVE_INFINITY;
    for (let page = 2; st.continuation && st.continuation.length > 0; page++) {
        const blocks = st.continuation;
        st.continuation = undefined;
        const left = size(blocks);
        if (left >= before) {
            st.notices.push({ slideIndex: index, blockKind: blocks[0].kind, severity: 'substantive', description: `core-text-overfull: ${left} rows could not be placed on a continuation slide.` });
            return;
        }
        before = left;
        try {
            const s = pres.addSlide();
            await renderSlide(s, { ...slide, title: `${slide.title ?? ''} (continued, page ${page})`.trim(), blocks }, index, st);
        } catch (e) {
            st.notices.push(slideFailureNotice(index, 'build', e));
            return;
        }
    }
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function toArrayBuffer(out: unknown): ArrayBuffer | null {
    if (out instanceof ArrayBuffer) return out;
    if (out instanceof Uint8Array) {
        const copy = new ArrayBuffer(out.byteLength);
        new Uint8Array(copy).set(out);
        return copy;
    }
    return null;
}

interface Box { x: number; y: number; w: number }

async function renderSlide(s: SlideLike, slide: SlideIr, index: number, st: RenderState): Promise<void> {
    const { theme } = st;
    // Safe-area geometry for this archetype (no-op when theme.safeArea absent).
    const baseGeom = geometryFor(theme, slide.type);
    const strip = slide.type === 'content' ? st.strips.get(index) : undefined;
    // The tracker band sits above the title; the content zone never starts inside it.
    const geom = strip ? { ...baseGeom, top: Math.max(baseGeom.top, TRACKER_BOTTOM) } : baseGeom;
    st.footerY = geom.footerY;
    st.contentW = geom.width;
    // Slide background darkness drives the brand-icon variant (dark bg → light
    // icon). Content slides are white unless a per-slide background overrides it;
    // title/section/closing carry a dark brand bg. Mirrors IR_RENDER_SPEC.
    st.slideBgDark = slide.background
        ? contrastTextColor(slide.background) === 'ffffff'
        : slide.type !== 'content';

    if (slide.type === 'title' || slide.type === 'section' || slide.type === 'closing') {
        // #4 — gradient via a full-bleed SVG image (a single vector fill, no
        // banding seams — pptxgenjs 4.0.1 has no per-shape gradient fill). The
        // image is the FIRST add on the slide so the title text sits on top of
        // it (Gemini draw-order); on failure it falls back to a solid fill.
        const sb = IR_RENDER_SPEC.slideBackground(slide, theme);
        const fg = slide.background ? contrastTextColor(slide.background) : 'FFFFFF';
        if (sb.kind === 'gradient') {
            const markup = gradientSvgMarkup({ from: sb.from, to: sb.to, angleDeg: sb.angleDeg, w: 1333, h: 750 });
            addSvgImageSafe(s, markup, { x: 0, y: 0, w: CANVAS.w, h: CANVAS.h }, () => {
                s.background = { color: hx(sb.from) };
                st.notices.push({ slideIndex: index, blockKind: 'paragraph', severity: 'info', description: 'gradient image failed; solid-fill fallback.' });
            }, st.svgCache);
        } else {
            s.background = { color: hx(sb.color) };
        }
        const heroAlign = IR_RENDER_SPEC.titleLayout.align;   // #3 — left (matches HTML hero)
        s.addText(slide.title ?? '', {
            x: geom.left, y: CANVAS.h / 2 - 1, w: geom.width, h: 1.4,
            fontFace: theme.fontFace, fontSize: slide.type === 'title' ? IR_RENDER_SPEC.font.heroTitlePt : IR_RENDER_SPEC.font.sectionTitlePt,
            color: fg, bold: true, align: heroAlign, valign: 'middle',
        });
        if (slide.subtitle) {
            s.addText(slide.subtitle, {
                x: geom.left, y: CANVAS.h / 2 + 0.5, w: geom.width, h: 0.9,
                fontFace: theme.fontFace, fontSize: IR_RENDER_SPEC.font.heroSubtitlePt, color: fg, align: heroAlign, valign: 'middle',
            });
        }
        if (slide.notes) s.addNotes(slide.notes);
        return;
    }

    // Content slide: title + accent UNDERLINE (motif shared with HTML — #2) + blocks.
    // (The old full-width top bar was a PPTX-only motif that diverged from the
    // preview; both now draw a short underline beneath the title.)
    if (strip) drawTracker(s, strip, geom, st);
    if (slide.title) {
        s.addText(slide.title, { x: geom.left, y: 0.35, w: geom.width, h: 0.6, fontFace: theme.fontFace, fontSize: IR_RENDER_SPEC.font.slideTitlePt, bold: true, color: hx(theme.primaryColor) });
        const u = IR_RENDER_SPEC.accentUnderline;
        s.addShape('rect', { x: geom.left, y: 0.35 + 0.6 + u.gapBelowTitleIn * 0.5, w: u.widthIn, h: u.heightIn, fill: { color: hx(theme.accentColor) }, line: { width: 0 } });
    }
    // Footnotes + source line: drawn at the bottom, and their height is taken OUT of the
    // content zone so a block never runs under them (the HTML footer sits in the flex flow).
    const footerLines = slideFooterLines(slide, st.sourceLabel);
    if (footerLines.length > 0) {
        const pt = st.reflow ? Math.max(IR_RENDER_SPEC.font.footerLinePt(theme), reflowFloorPt('secondary', theme, 'footer')) : IR_RENDER_SPEC.font.footerLinePt(theme);
        const fg = IR_RENDER_SPEC.geometry.footer;
        // Capped so a long footer can never swallow the content zone; sits ABOVE the (brand) footer band.
        const natural = footerLines.reduce((acc, l) => acc + estimateTextHeight(l, geom.width, pt), 0);
        // Reflow cannot shrink, so the band takes the text's full height (up to half the content
        // zone); past that the overfull footer is reported, never silently squeezed.
        const reflowCap = (geom.footerY - geom.top) / 2;
        const h = st.reflow ? Math.min(natural, reflowCap) : Math.min(fg.maxIn, natural);
        if (st.reflow && natural > reflowCap) {
            st.notices.push({ slideIndex: index, blockKind: 'paragraph', severity: 'substantive', description: 'core-text-overfull: footnotes and sources do not fit their band at the minimum font.' });
        }
        const y = geom.footerY - fg.bandClearIn - h;
        const color = slide.background ? contrastTextColor(slide.background) : hx(theme.bodyColor);
        s.addText(footerLines.join('\n'), { x: geom.left, y, w: geom.width, h, fontFace: theme.fontFace, fontSize: pt, color, transparency: 35, valign: 'bottom', ...(st.reflow ? {} : { fit: 'shrink' as const }) });
        st.footerY = Math.min(st.footerY, y - fg.gapIn);
    }
    await flowBlocks(s, slide.blocks, { x: geom.left, y: geom.top, w: geom.width }, index, st);
    if (slide.notes) s.addNotes(slide.notes);
}

/** The section tracker (plan §7.2 R14): one text cell per section, the slide's own bold with an accent underline. */
function drawTracker(s: SlideLike, strip: TrackerStrip, geom: SlideGeometry, st: RenderState): void {
    const { theme } = st;
    const gap = 0.12;
    const cw = (geom.width - gap * (strip.sections.length - 1)) / strip.sections.length;
    const pt = IR_RENDER_SPEC.font.footerLinePt(theme);
    strip.sections.forEach((name, i) => {
        const on = i === strip.current;
        const x = geom.left + i * (cw + gap);
        // Under reflow no text shrinks to fit (audit r2 M5): the name is cut with an ellipsis by code, at the role size, as the HTML cell clips it.
        const maxChars = Math.max(1, Math.floor(cw / ((pt * 0.6) / 72)));
        const label = st.reflow && name.length > maxChars ? `${name.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…` : name;
        s.addText(label, { x, y: TRACKER_Y, w: cw, h: TRACKER_H - 0.04, margin: 0, fontFace: theme.fontFace, fontSize: pt, bold: on, color: on ? hx(theme.primaryColor) : hx(theme.bodyColor), ...(on ? {} : { transparency: 40 }), valign: 'middle', ...(st.reflow ? {} : { fit: 'shrink' as const }) });
        s.addShape('rect', { x, y: TRACKER_Y + TRACKER_H - 0.03, w: cw, h: 0.03, fill: { color: on ? hx(theme.accentColor) : 'E2E8F0' }, line: { width: 0 } });
    });
}

/** Render the user-visible placeholder card for a slide that failed to build
 *  (D1). Label is the caller-injected localised string (default English). */
function buildPptxPlaceholder(s: SlideLike, st: RenderState): void {
    const { theme } = st;
    s.background = { color: 'FFFFFF' };
    s.addShape('roundRect', { x: 1.5, y: 2.75, w: CANVAS.w - 3, h: 2, rectRadius: IR_RENDER_SPEC.geometry.placeholderRadiusIn, fill: { color: 'F1F5F9' }, line: { color: hx(theme.bodyColor), width: 0.5, dashType: 'dash' } });
    s.addText(st.placeholderLabel, { x: 1.5, y: 2.75, w: CANVAS.w - 3, h: 2, fontFace: theme.fontFace, fontSize: IR_RENDER_SPEC.font.placeholderTitlePt, italic: true, color: hx(theme.bodyColor), align: 'center', valign: 'middle' });
}

const blockGap = (scale: number): number => IR_RENDER_SPEC.geometry.blockGapIn * scale;
const enlarged = (st: RenderState, scale: number): RenderState => ({ ...st, theme: grownTheme(st.theme, scale), scale });

/** Draws nowhere: a trial draw runs the real renderer, so what is measured is what would be drawn. */
const SINK: SlideLike = { addText: () => {}, addShape: () => {}, addTable: () => {}, addChart: () => {}, addImage: () => {}, addNotes: () => {} };

interface Trial { clean: boolean; cramped: boolean; bottom: number; notes: string[] }

/** What drawing these blocks here would do: whether each had its natural room, and where the last one ends. */
async function tryBlocks(blocks: readonly Block[], box: Box, slideIndex: number, st: RenderState, gap: number, continues: boolean): Promise<Trial> {
    const t: RenderState = { ...st, trial: true, notices: [], downgrades: [], rasterize: undefined, continuation: undefined, contentLost: undefined, squeezed: undefined, cramped: undefined, bottom: undefined, grow: 0 };
    await stackBlocks(SINK, blocks, box, slideIndex, t, gap, { clipped: (k) => `clipped ${k}`, failed: (k) => `failed ${k}` }, continues);
    return {
        clean: !(t.squeezed || t.cramped || t.contentLost || t.continuation),
        cramped: Boolean(t.cramped || t.contentLost), bottom: t.bottom ?? box.y, notes: t.notices.map((n) => n.description),
    };
}

/** Blocks that look better taller. On a continuation slide only charts: a table or card row matches its first page. */
const CHART_KINDS: ReadonlySet<Block['kind']> = new Set(['bar-chart', 'line-chart', 'waterfall']);
const ELASTIC_KINDS: ReadonlySet<Block['kind']> = new Set([...CHART_KINDS, 'table', 'pyramid', 'stat-grid', 'process-flow']);

/** The free height under a template slide's (or column's) content, shared between the blocks that can use it. */
async function spareHeight(blocks: readonly Block[], box: Box, slideIndex: number, st: RenderState, gap: number, continues: boolean): Promise<{ each: number; kinds: ReadonlySet<Block['kind']> }> {
    const kinds = st.continued ? CHART_KINDS : ELASTIC_KINDS;
    const n = blocks.filter((b) => kinds.has(b.kind)).length;
    if (!st.template || st.trial || n === 0) return { each: 0, kinds };
    const t = await tryBlocks(blocks, box, slideIndex, st, gap, continues);
    const spare = st.footerY - t.bottom;
    return { each: t.clean && spare >= MIN_SPARE_IN ? spare / n : 0, kinds };
}

/** A block's height: its natural height plus what it is offered (up to `most`), never past the content zone; notes what it did not get. */
function heightIn(natural: number, least: number, most: number, box: Box, st: RenderState): number {
    const room = st.footerY - box.y;
    if (room < natural - ROUNDING_IN) st.squeezed = true;
    if (room < Math.min(least, natural) - ROUNDING_IN) st.cramped = true;
    return Math.min(room, Math.max(natural, Math.min(natural + st.grow, most)));
}

/** Enlarged text must keep whole words on a line; when it does not, the trial fails and a smaller size is tried. */
function needWords(st: RenderState, text: string, w: number, pt: number): void {
    if (st.scale > 1 && !wordsFit(text, w, pt)) st.squeezed = true;
}

/** Place blocks top-to-bottom within a column box, advancing a y cursor. */
async function flowBlocks(s: SlideLike, blocks: Block[], box: Box, slideIndex: number, st: RenderState): Promise<void> {
    await stackBlocks(s, blocks, box, slideIndex, st, blockGap(st.scale), {
        clipped: (k) => `block "${k}" clipped — content exceeds slide.`,
        failed: (k, e) => `block "${k}" failed: ${e}`,
    }, st.template === true);
}

/** A heading grows with the text, but not past the size of a slide title. */
const headingSize = (level: 1 | 2 | 3, scale: number): number => {
    const pt = IR_RENDER_SPEC.font.headingPt(level);
    return Math.max(pt, Math.min(IR_RENDER_SPEC.font.slideTitlePt, grownPt(pt, scale)));
};

/** The height a text block needs at width `w` (inches); null for a block that is not plain text. */
function textBlockHeight(block: Block, w: number, theme: ExportTheme, scale: number): number | null {
    switch (block.kind) {
        case 'heading': return estimateTextHeight(block.text, w, headingSize(block.level, scale));
        case 'paragraph': return estimateTextHeight(block.text, w, IR_RENDER_SPEC.font.paragraphPt(theme));
        case 'subhead': return estimateTextHeight(block.text, w, IR_RENDER_SPEC.font.subheadPt(theme));
        case 'caption': return estimateTextHeight(block.text, w, IR_RENDER_SPEC.font.captionPt(theme));
        case 'callout': return estimateTextHeight(block.text, w - 0.4, theme.fontSize) + 0.3;
        case 'bullets':
            // Measure each item's WRAPPED height instead of a flat 0.32"/item: a long multi-line bullet otherwise
            // under-measures, so the next block (or the footer) overlaps the overflow. Bullet glyph + indent is about 0.3".
            return Math.max(0.4, block.items.reduce(
                (acc, it) => acc + estimateTextHeight(stripBulletPrefix(it), Math.max(0.5, w - IR_RENDER_SPEC.geometry.bulletIndentIn), theme.fontSize) + 0.04,
                0.1));
        default: return null;
    }
}

/** Pictures fill the room they get, so the captions right under one need theirs kept free. */
const PICTURE_KINDS: ReadonlySet<Block['kind']> = new Set(['image', 'svg', 'custom']);
/** A picture is never made lower than this to keep room for its captions. */
const MIN_PICTURE_IN = 1.5;
/** Heights are added up in inches: a sum that lands on the edge must not count as over it. */
const ROUNDING_IN = 0.001;

function captionRoom(blocks: readonly Block[], i: number, box: Box, y: number, st: RenderState, gap: number): number {
    if (!st.template || !PICTURE_KINDS.has(blocks[i].kind)) return 0;
    let room = 0;
    for (let j = i + 1; j < blocks.length && blocks[j].kind === 'caption'; j++) room += gap + (textBlockHeight(blocks[j], box.w, st.theme, st.scale) ?? 0);
    return st.footerY - y - room >= MIN_PICTURE_IN ? room : 0;
}

/**
 * Stack blocks down a box; a block past the footer, or one that throws, is left off with a notice and marks the slide.
 * With `continues` (the body of a template slide) what does not fit goes to the next slide instead, in order.
 */
async function stackBlocks(
    s: SlideLike, blocks: readonly Block[], box: Box, slideIndex: number, st: RenderState, gap: number,
    say: { clipped: (kind: string) => string; failed: (kind: string, error: string) => string },
    continues = false,
): Promise<void> {
    let y = box.y;
    const footerY = st.footerY;
    const spare = await spareHeight(blocks, box, slideIndex, st, gap, continues);
    for (const [i, block] of blocks.entries()) {
        if (continues && i > 0) {
            const need = textBlockHeight(block, box.w, st.theme, st.scale);
            // A table that already continues comes first there, so what follows it stays after it.
            const full = st.continuation || y >= footerY || (need !== null && y + need > footerY + ROUNDING_IN);
            // A chart, diagram or card row that cannot be read in the room left goes to the next slide, when it can be read there.
            if (full || (need === null && (await tryBlocks([block], { ...box, y }, slideIndex, st, gap, false)).cramped
                && !(await tryBlocks([block], box, slideIndex, st, gap, false)).cramped)) {
                st.continuation = [...(st.continuation ?? []), ...blocks.slice(i)];
                st.notices.push({ slideIndex, blockKind: block.kind, severity: 'info', description: 'the rest of this slide continues on a new slide.' });
                return;
            }
        }
        if (y >= st.footerY) {
            st.notices.push({ slideIndex, blockKind: block.kind, severity: 'substantive', description: say.clipped(block.kind) });
            st.contentLost = true;
            continue;
        }
        try {
            st.footerY = footerY - captionRoom(blocks, i, box, y, st, gap);
            st.grow = spare.kinds.has(block.kind) ? spare.each : 0;
            const h = await renderBlock(s, block, { x: box.x, y, w: box.w }, slideIndex, st);
            // The columns of a two-column block report their own ends: the block itself takes all the room left.
            if (block.kind !== 'two-column') st.bottom = Math.max(st.bottom ?? 0, y + h);
            y += h + gap;
        } catch (e) {
            st.notices.push({ slideIndex, blockKind: block.kind, severity: 'substantive', description: say.failed(block.kind, msg(e)) });
            st.contentLost = true;
        } finally {
            st.footerY = footerY;
            st.grow = 0;
        }
    }
}

/** Clamp a block's height to the remaining content zone so it never runs off
 *  the slide; emit a clip notice when it had to be cut (audit H7). */
function clampH(natural: number, box: Box, kind: Block['kind'], slideIndex: number, st: RenderState): number {
    const remaining = st.footerY - box.y;
    if (natural > remaining) {
        st.squeezed = st.cramped = true;
        st.notices.push({ slideIndex, blockKind: kind, severity: 'substantive', description: `block "${kind}" clipped to fit slide.` });
        return Math.max(0.2, remaining);
    }
    return natural;
}

/** Render one block at `box`; return the height it consumed (inches). */
async function renderBlock(s: SlideLike, block: Block, box: Box, slideIndex: number, st: RenderState): Promise<number> {
    const { theme } = st;
    switch (block.kind) {
        case 'timeline':
            return renderTimelinePptx(s, block, box, slideIndex, st);
        case 'tree':
            return renderTreePptx(s, block, box, slideIndex, st);
        case 'pattern': {
            // Its own native layout when the content fits at the role-floor type sizes; otherwise
            // the lossless fallback at normal size (split, never shrink — plan §6).
            const norm = normalisePatternBlock(block);
            if (norm.pattern) {
                // The shared exhibit rectangle (exhibitEnv): the same fit decision as the preview.
                const lay = layoutPattern(norm.pattern, exhibitEnv(theme, exhibitSlot(box.w, st.contentW)));
                if (lay) return drawExhibit(s, 'pattern', lay, box, slideIndex, st);
                pushExhibitNotes(st, slideIndex, 'pattern', [patternFallbackNote(norm.pattern.pattern)]);
            }
            let used = 0;
            for (const b of norm.fallback) {
                used += await renderBlock(s, b, { ...box, y: box.y + used }, slideIndex, st) + IR_RENDER_SPEC.geometry.blockGapIn;
            }
            return Math.max(0, used - IR_RENDER_SPEC.geometry.blockGapIn);
        }
        case 'heading': {
            const size = headingSize(block.level, st.scale);
            const h = clampH(textBlockHeight(block, box.w, theme, st.scale) ?? 0, box, block.kind, slideIndex, st);
            s.addText(block.text, { x: box.x, y: box.y, w: box.w, h, fontFace: theme.fontFace, fontSize: size, bold: true, color: hx(theme.primaryColor), valign: 'top' });
            return h;
        }
        case 'paragraph': {
            const para = IR_RENDER_SPEC.font.paragraphPt(theme);
            const h = clampH(textBlockHeight(block, box.w, theme, st.scale) ?? 0, box, block.kind, slideIndex, st);
            s.addText(block.text, { x: box.x, y: box.y, w: box.w, h, fontFace: theme.fontFace, fontSize: para, bold: Boolean(block.emphasis), color: hx(theme.bodyColor), valign: 'top' });
            return h;
        }
        case 'subhead': {
            const size = IR_RENDER_SPEC.font.subheadPt(theme);
            const h = clampH(textBlockHeight(block, box.w, theme, st.scale) ?? 0, box, block.kind, slideIndex, st);
            s.addText(block.text, { x: box.x, y: box.y, w: box.w, h, fontFace: theme.fontFace, fontSize: size, bold: true, color: hx(theme.primaryColor), valign: 'top' });
            return h;
        }
        case 'caption': {
            // Shrink-to-fit derivation (body − 2), lower-bounded at the caption floor.
            const captionSize = IR_RENDER_SPEC.font.captionPt(theme);
            const h = clampH(textBlockHeight(block, box.w, theme, st.scale) ?? 0, box, block.kind, slideIndex, st);
            s.addText(block.text, { x: box.x, y: box.y, w: box.w, h, fontFace: theme.fontFace, fontSize: captionSize, italic: true, color: hx(theme.bodyColor), valign: 'top' });
            return h;
        }
        case 'bullets': {
            const lines = block.items.map(it => ({ text: stripBulletPrefix(it), options: { bullet: block.ordered ? { type: 'number' as const } : true } }));
            const h = clampH(textBlockHeight(block, box.w, theme, st.scale) ?? 0, box, block.kind, slideIndex, st);
            s.addText(lines, { x: box.x, y: box.y, w: box.w, h, fontFace: theme.fontFace, fontSize: theme.fontSize, color: hx(theme.bodyColor), valign: 'top' });
            return h;
        }
        case 'callout': {
            const h = clampH(textBlockHeight(block, box.w, theme, st.scale) ?? 0, box, block.kind, slideIndex, st);
            const stripe = IR_RENDER_SPEC.calloutStripe.widthIn;   // #6 — left accent stripe (matches HTML border-left)
            s.addShape('rect', { x: box.x, y: box.y, w: box.w, h, fill: { color: lighten(theme.accentColor) }, line: { color: hx(theme.accentColor), width: 0.5 } });
            s.addShape('rect', { x: box.x, y: box.y, w: stripe, h, fill: { color: hx(theme.accentColor) }, line: { width: 0 } });
            s.addText(block.text + (block.cite ? `  — ${block.cite}` : ''), { x: box.x + stripe + 0.12, y: box.y + 0.1, w: box.w - stripe - 0.24, h: h - 0.2, fontFace: theme.fontFace, fontSize: theme.fontSize, color: hx(theme.bodyColor), valign: 'middle' });
            return h;
        }
        case 'stat-grid': {
            const cols = gridColumns(block.cards.length);
            const scale = box.w / CONTENT_WIDTH;
            const labelFont = IR_RENDER_SPEC.font.statLabelPt(theme);
            // Region above the label (icon + value). Card height GROWS to fit the
            // tallest wrapped label instead of a fixed 1.3" that clipped long
            // labels and made the next block overlap the overflow.
            const LABEL_TOP = 0.92 * st.scale;
            const cardW = (cols[0]?.w ?? CONTENT_WIDTH / Math.max(1, block.cards.length)) * scale;
            const labelH = Math.max(
                0.38,
                ...block.cards.map(c => estimateTextHeight(c.label, Math.max(0.5, cardW - 0.16), labelFont)),
            );
            // Tight card: top region + label + small pad; never run past the footer band.
            const natural = Math.max(1.3 * st.scale, LABEL_TOP + labelH + 0.12);
            const h = Math.max(heightIn(natural, natural, natural * 1.9, box, st), Math.min(natural, 1.3));
            // Content keeps its own layout, centred in a taller card.
            const top = box.y + Math.max(0, h - natural) / 2;
            const statValueSize = Math.max(fontFloor(theme, 'body'), grownPt(IR_RENDER_SPEC.statValueFontPt(block.cards.length), st.scale));
            for (const c of block.cards) { needWords(st, c.label, cardW - 0.2, labelFont); needWords(st, c.value.replace(/\s/g, '_'), cardW - 0.2, statValueSize); }
            block.cards.forEach((card, i) => {
                const col = cols[i];
                const x = box.x + (col.x - MARGIN) * scale;
                const w = col.w * scale;
                s.addShape('roundRect', { x, y: box.y, w, h, rectRadius: IR_RENDER_SPEC.geometry.cardRadiusIn, fill: { color: lighten(theme.accentColor) }, line: { color: hx(theme.accentColor), width: 1 } });
                // #5 — vector icon above the value (resolved symmetrically with HTML);
                // value carries NO emoji. #6 — value font shrinks as the row crowds.
                const ic = resolvePresentationIcon(card.icon);
                let valueY = top + 0.18 * st.scale;
                if (ic.kind === 'svg') {
                    const isz = IR_RENDER_SPEC.icon.statCardSizeIn;
                    drawIcon(s, ic.name, { x: x + (w - isz) / 2, y: top + 0.1, w: isz, h: isz }, st, () => { st.notices.push({ slideIndex, blockKind: 'stat-grid', severity: 'info', description: `icon "${ic.name}" image failed; omitted.` }); });
                    valueY = top + 0.1 + isz + 0.02;
                }
                // Stat value shrinks as the row crowds — lower-bound at body floor.
                s.addText(card.value, { x, y: valueY, w, h: 0.5 * st.scale, fontFace: theme.fontFace, fontSize: statValueSize, bold: true, color: hx(theme.primaryColor), align: 'center', valign: 'middle' });
                // Label box fills the rest of the (now content-sized) card so multi-line
                // labels wrap inside it instead of being clipped at a fixed 0.38".
                s.addText(card.label, { x, y: top + LABEL_TOP, w, h: Math.max(0.3, Math.min(h, natural) - LABEL_TOP - 0.08), fontFace: theme.fontFace, fontSize: labelFont, color: hx(theme.bodyColor), align: 'center', valign: 'top' });
            });
            return h;
        }
        case 'bar-chart':
            return renderBarChart(s, block, box, slideIndex, st);
        case 'process-flow': {
            const n = block.steps.length;
            // Widened from 0.15 → 0.28 to fit a chevron in each inter-step gap.
            const gap = 0.28;
            const stepW = (box.w - gap * (n - 1)) / n;
            const stepFont = IR_RENDER_SPEC.font.processStepPt(theme);
            const iconH = block.steps.some(st2 => resolvePresentationIcon(st2.icon).kind === 'svg')
                ? IR_RENDER_SPEC.icon.processStepSizeIn + 0.12 : 0;
            // Card height grows to fit the tallest step text (title + sub) instead
            // of a fixed 1.0" that clipped long steps + overlapped the next block.
            const maxStepTextH = Math.max(
                0.5,
                ...block.steps.map(s2 => estimateTextHeight(
                    s2.title + (s2.sub ? `\n${s2.sub}` : ''), Math.max(0.5, stepW - 0.12), stepFont)),
            );
            const natural = Math.max(1.0, iconH + maxStepTextH + 0.2);
            const h = Math.max(heightIn(natural, natural, natural * 2, box, st), 1.0);
            const top = box.y + Math.max(0, h - natural) / 2;
            for (const step of block.steps) needWords(st, `${step.title} ${step.sub ?? ''}`, stepW - 0.2, stepFont);
            const chevW = 0.28;
            block.steps.forEach((step, i) => {
                const x = box.x + i * (stepW + gap);
                s.addShape('roundRect', { x, y: box.y, w: stepW, h, rectRadius: IR_RENDER_SPEC.geometry.stepRadiusIn, fill: { color: lighten(theme.accentColor) }, line: { color: hx(theme.accentColor), width: 1 } });
                // #5 — vector icon at the top of the step (resolved symmetrically with HTML).
                const ic = resolvePresentationIcon(step.icon);
                let textY = box.y; let textH = h; let textValign: 'top' | 'middle' = 'middle';
                if (ic.kind === 'svg') {
                    const isz = IR_RENDER_SPEC.icon.processStepSizeIn;
                    drawIcon(s, ic.name, { x: x + (stepW - isz) / 2, y: top + 0.08, w: isz, h: isz }, st, () => { st.notices.push({ slideIndex, blockKind: 'process-flow', severity: 'info', description: `icon "${ic.name}" image failed; omitted.` }); });
                    textY = top + 0.08 + isz; textH = Math.min(h, natural) - (0.08 + isz); textValign = 'top';
                }
                s.addText(step.title + (step.sub ? `\n${step.sub}` : ''), { x, y: textY, w: stepW, h: textH, fontFace: theme.fontFace, fontSize: stepFont, bold: true, color: hx(theme.primaryColor), align: 'center', valign: textValign });
                // Flow chevron in the gap, matching the HTML's yellow `▶` indicator.
                // Vertically centred against the step cards, accent-coloured.
                if (i < n - 1) {
                    s.addText('▶', {
                        x: x + stepW + (gap - chevW) / 2,
                        y: box.y + (h - 0.4) / 2,
                        w: chevW, h: 0.4,
                        fontFace: theme.fontFace, fontSize: IR_RENDER_SPEC.font.chevronPt, bold: true,
                        color: hx(theme.accentColor), align: 'center', valign: 'middle',
                    });
                }
            });
            return h;
        }
        case 'table':
            return renderTable(s, block, box, slideIndex, st);
        case 'waterfall':
            return renderWaterfallPptx(s, block, box, st);
        case 'line-chart':
            return renderLineChartPptx(s, block, box, slideIndex, st);
        case 'pyramid':
            return renderPyramidPptx(s, block, box, st);
        case 'image': {
            const h = heightIn(box.w * IR_RENDER_SPEC.geometry.media.imageAspect, MIN_PICTURE_IN, 0, box, st);
            s.addImage({ data: block.dataUri, x: box.x, y: box.y, w: box.w, h });
            return h;
        }
        case 'svg':
            return renderSvg(s, block, box, slideIndex, st);
        case 'two-column': {
            // The columns split THIS box (the slide's brand safe-area content rectangle), the same
            // split `exhibitWidth` decides column fit with, so nothing lands in a margin or the logo reserve.
            const { left, right } = splitColumns(box);
            await renderColumn(s, block.left, { x: left.x, y: box.y, w: left.w }, slideIndex, st);
            await renderColumn(s, block.right, { x: right.x, y: box.y, w: right.w }, slideIndex, st);
            return st.footerY - box.y;     // columns consume the remaining zone
        }
        case 'custom':
            return renderCustom(s, block, box, slideIndex, st);
    }
}

async function renderColumn(s: SlideLike, blocks: LeafBlock[], box: Box, slideIndex: number, st: RenderState): Promise<void> {
    await stackBlocks(s, blocks, box, slideIndex, st, IR_RENDER_SPEC.geometry.colSubGapIn, {
        clipped: (k) => `column block "${k}" clipped.`,
        failed: (k, e) => `column block "${k}" failed: ${e}`,
    });
}

/** Least width (inches) kept for the bars themselves. */
const MIN_TRACK_IN = 0.4;

function renderBarChart(s: SlideLike, block: Extract<Block, { kind: 'bar-chart' }>, box: Box, slideIndex: number, st: RenderState): number {
    const { theme } = st;
    const n = block.bars.length;
    const axisLabel = barAxisLabel(block);
    const captionPt = IR_RENDER_SPEC.font.captionPt(theme);
    const axisH = axisLabel ? (st.scale > 1 ? Math.max(0.3, estimateTextHeight(axisLabel, box.w, captionPt)) : 0.3) : 0;
    // In a template the lines under the chart are part of what must fit above the source band.
    const under = st.template ? axisH + (block.source ? 0.25 : 0) : 0;
    const natural = Math.max(1.5, n * 0.45) + under;
    const h = Math.max(st.template ? 0.2 : -Infinity, heightIn(natural, Math.max(1.2, n * 0.3) + under, Math.max(2.8, n * 0.9) + under, box, st) - under);
    const figures = barFigures(block);
    const labelPt = grownPt(11, st.scale);
    let drawn = false;
    if (st.barStyle === 'native') {
        try {
            // PPT bar charts (horizontal `barDir: 'bar'`) plot the first label
            // at the BOTTOM of the chart by default; HTML preview reads the
            // other way (first label on TOP). `catAxisOrderReverse` is not in
            // pptxgenjs 4.0.x's type surface and is silently ignored — so
            // instead we reverse the data arrays ourselves before passing them
            // to addChart. Provider-agnostic, version-stable.
            const orderedBars = [...block.bars].reverse();
            // About a third of a native chart's width goes to its category labels.
            const inside = !figures || figuresFitInside(figures, box.w * 0.65, labelPt);
            s.addChart('bar', [{ name: figures ? (axisLabel ?? 'Value') : 'Share', labels: orderedBars.map(b => b.label), values: figures ? [...figures.values].reverse() : orderedBars.map(b => b.pct) }], {
                x: box.x, y: box.y, w: box.w, h, barDir: 'bar', showLegend: false, showValue: true,
                // Labels INSIDE the end of the bar, matching the HTML preview's
                // `padding-left: 20px` placement. PPT default is `outEnd`.
                dataLabelPosition: inside ? 'inEnd' : 'outEnd',
                dataLabelFontSize: labelPt, dataLabelColor: inside ? 'FFFFFF' : hx(theme.bodyColor), dataLabelFontBold: true,
                ...(figures ? { dataLabelFormatCode: figures.formatCode } : {}),
                // Bars start at zero, or their lengths would not follow the figures (PowerPoint cuts the axis when they are close).
                ...(!figures || figures.values.every((v) => v >= 0) ? { valAxisMinVal: 0 } : figures.values.every((v) => v <= 0) ? { valAxisMaxVal: 0 } : {}),
                ...(st.scale > 1 ? { catAxisLabelFontSize: grownPt(12, st.scale), valAxisLabelFontSize: grownPt(12, st.scale), barGapWidthPct: 70 } : {}),
                // Per-data-point colours from the IR. With a single series + N
                // bars, pptxgenjs maps `chartColors[i]` to the i-th bar, which
                // reproduces the HTML's light→dark green progression. Reversed
                // to match the reversed labels/values above.
                chartColors: orderedBars.map(b => (b.color ? hx(b.color) : hx(theme.accentColor))),
            });
            drawn = true;
        } catch (e) {
            st.downgrades.push(`bar-chart native→bars fallback: ${msg(e)}`);
            st.notices.push({ slideIndex, blockKind: 'bar-chart', severity: 'info', description: 'native chart unavailable; rendered as shapes.' });
        }
    }
    if (!drawn) {
        // Deterministic manual bars (also the native-fallback target).
        const rowH = Math.min(st.grow > 0 ? 0.8 : 0.36, (h - 0.1) / n - (st.template ? 0.06 : 0));
        // Wider label column so long category labels ("Short-Term Memory",
        // "Transformer (Big)") don't wrap + crowd the bars. Parity with the HTML
        // renderer's 280px (≈1.9"). Radar-caught on the Chen/Maya persona decks.
        const labelW = figures ? Math.min(1.9, box.w * 0.45) : 1.9;
        const barPt = IR_RENDER_SPEC.font.barPctPt(theme);
        const inside = !figures || figuresFitInside(figures, box.w - labelW - 0.1, barPt);
        // In a narrow column a long figure wraps rather than take the room of the bars.
        const figureW = figures && !inside ? Math.min(figureWidthIn(figures.texts, barPt), box.w - labelW - 0.1 - MIN_TRACK_IN) : 0;
        block.bars.forEach((bar, i) => {
            const y = box.y + i * (rowH + 0.06);
            s.addText(bar.label, { x: box.x, y, w: labelW, h: rowH, fontFace: theme.fontFace, fontSize: IR_RENDER_SPEC.font.barLabelPt(theme), bold: true, color: hx(theme.primaryColor), align: 'right', valign: 'middle' });
            const trackX = box.x + labelW + 0.1;
            const trackW = box.w - labelW - 0.1 - figureW;
            s.addShape('rect', { x: trackX, y, w: trackW, h: rowH, fill: { color: 'EEEEEE' }, line: { width: 0 } });
            s.addShape('rect', { x: trackX, y, w: Math.max(0.02, trackW * (figures ? figures.lengths[i] : bar.pct / 100)), h: rowH, fill: { color: bar.color ? hx(bar.color) : hx(theme.accentColor) }, line: { width: 0 } });
            s.addText(figures ? figures.texts[i] : `${bar.pct}%`, { x: inside ? trackX + 0.05 : trackX + trackW, y, w: inside ? trackW : figureW, h: rowH, fontFace: theme.fontFace, fontSize: barPt, bold: true, color: inside ? 'FFFFFF' : hx(theme.bodyColor), valign: 'middle' });
        });
    }
    // #3 chart credibility: axis-label/units + source footnote below the chart.
    let extra = 0;
    if (axisLabel) {
        s.addText(axisLabel, { x: box.x, y: box.y + h + extra, w: box.w, h: axisH, fontFace: theme.fontFace, fontSize: captionPt, color: hx(theme.bodyColor), valign: 'top' });
        extra += axisH;
    }
    if (block.source) {
        s.addText(block.source, { x: box.x, y: box.y + h + extra, w: box.w, h: 0.25, fontFace: theme.fontFace, fontSize: IR_RENDER_SPEC.font.footerPt(theme), italic: true, color: hx(theme.bodyColor), valign: 'top' });
        extra += 0.25;
    }
    return h + extra;
}

// ── Pattern blocks (plan §6.1): native shapes/text/tables from the shared `patternLayout` ──

const PPTX_TONE = { pos: '2E7D32', neg: 'C62828', warn: 'B26A00', grey: '757575', rule: 'CBD5E1', neutral: 'F1F5F9' } as const;

function patternColor(role: PatternColor, theme: ExportTheme): string {
    switch (role) {
        case 'primary': return hx(theme.primaryColor);
        case 'accent': return hx(theme.accentColor);
        case 'body': return hx(theme.bodyColor);
        case 'white': return 'FFFFFF';
        case 'onAccent': return contrastTextColor(theme.accentColor);
        default: return PPTX_TONE[role];
    }
}

function patternFill(role: PatternFill, theme: ExportTheme): string | null {
    switch (role) {
        case 'tint': return lighten(theme.accentColor);
        case 'white': return 'FFFFFF';
        case 'neutral': return PPTX_TONE.neutral;
        case 'accent': return hx(theme.accentColor);
        case 'primary': return hx(theme.primaryColor);
        case 'none': return null;
    }
}

const PRESET: Record<ShapeKind, string> = {
    chevron: 'chevron', arrow: 'rightArrow', circle: 'ellipse', triangle: 'triangle', diamond: 'diamond', square: 'rect', ring: 'ellipse',
};

/**
 * A connector as native line shapes, one per segment. A line's box is the segment's bounding box;
 * `flipH`/`flipV` keep its direction (a horizontal or vertical segment has zero height or width and
 * needs no flip). Zero-length segments are skipped.
 */
function drawLine(s: SlideLike, it: LayoutLine, ox: number, oy: number, theme: ExportTheme): void {
    const color = patternColor(it.color, theme);
    for (let i = 1; i < it.points.length; i++) {
        const [x1, y1] = it.points[i - 1]; const [x2, y2] = it.points[i];
        const dx = x2 - x1; const dy = y2 - y1;
        if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) continue;
        const w = Math.abs(dx) < 1e-6 ? 0 : Math.abs(dx);
        const h = Math.abs(dy) < 1e-6 ? 0 : Math.abs(dy);
        s.addShape('line', {
            x: ox + Math.min(x1, x2), y: oy + Math.min(y1, y2), w, h,
            ...(w > 0 && dx < 0 ? { flipH: true } : {}), ...(h > 0 && dy < 0 ? { flipV: true } : {}),
            line: { color, width: it.lineW },
        });
    }
}

/** Exhibit notes become notices (never slide text); the same notes as the HTML renderer. */
function pushExhibitNotes(st: RenderState, slideIndex: number, kind: Block['kind'], notes: readonly string[]): void {
    for (const description of notes) st.notices.push({ slideIndex, blockKind: kind, severity: 'info', description });
}

/**
 * Draw an exhibit's shared geometry at its box. It is never re-decided against the space left on
 * the slide: when it runs past the footer that is a substantive finding, not a format change.
 */
function drawExhibit(s: SlideLike, kind: Block['kind'], lay: { items: LayoutItem[]; height: number }, box: Box, slideIndex: number, st: RenderState): number {
    const over = exhibitOverrunNotice(kind, lay.height, st.footerY - box.y);
    if (over) {
        st.squeezed = st.cramped = true;
        st.notices.push({ slideIndex, blockKind: kind, severity: 'substantive', description: over });
    }
    return drawPattern(s, lay, box, st);
}

/** Draw laid-out items as native, editable shapes, text boxes, lines and tables (autofit off). */
function drawPattern(s: SlideLike, lay: { items: LayoutItem[]; height: number }, box: Box, st: RenderState): number {
    const { theme } = st;
    for (const it of lay.items) {
        if (it.k === 'line') { drawLine(s, it, box.x, box.y, theme); continue; }
        const x = box.x + it.x; const y = box.y + it.y;
        switch (it.k) {
            case 'rect': {
                const fill = patternFill(it.fill, theme);
                s.addShape(it.radius > 0 ? 'roundRect' : 'rect', {
                    x, y, w: it.w, h: it.h, rectRadius: it.radius > 0 ? it.radius : undefined,
                    ...(fill ? { fill: { color: fill } } : {}),
                    line: it.line ? { color: patternColor(it.line, theme), width: it.lineW } : { width: 0 },
                });
                break;
            }
            case 'shape': {
                const c = (it.status ? statusMarkHex(it.color, theme) : undefined) ?? patternColor(it.color, theme);
                s.addShape(PRESET[it.shape], {
                    x, y, w: it.w, h: it.h,
                    ...(it.shape === 'chevron' && it.depth ? { rectRadius: it.depth } : {}),
                    ...(it.shape === 'ring' ? { fill: { type: 'none' }, line: { color: c, width: 1.5 } } : { fill: { color: c }, line: { width: 0 } }),
                });
                break;
            }
            case 'text': {
                const lines = it.bullets
                    // With `align` set on the box, pptxgenjs starts a new paragraph only when the alignment
                    // changes, so each bullet ends its own line explicitly (audit B-r1 H1).
                    ? it.lines.map((t, i, all) => ({ text: t, options: { bullet: { indent: 18 }, ...(i < all.length - 1 ? { breakLine: true } : {}) } }))
                    : it.lines.join('\n');
                s.addText(lines, {
                    x, y, w: it.w, h: it.h, margin: 0, fontFace: theme.fontFace, fontSize: it.pt, bold: Boolean(it.bold),
                    color: patternColor(it.color, theme), align: it.align, valign: it.valign,
                });
                break;
            }
            case 'table': {
                const head = it.headers.map((hh) => ({ text: hh, options: { bold: true, color: 'FFFFFF', fill: { color: hx(IR_RENDER_SPEC.tableHeaderFill(theme)) } } }));
                const body = it.rows.map((r) => r.map((c, ci) => ({ text: c, options: { color: hx(theme.bodyColor), bold: it.boldFirstCol && ci === 0 } })));
                s.addTable([head, ...body], {
                    x, y, w: it.w, colW: it.colW, rowH: it.rowH,
                    fontFace: theme.fontFace, fontSize: it.pt,
                    border: { type: 'solid', pt: 0.5, color: 'DDDDDD' }, autoPage: false, valign: 'middle',
                });
                break;
            }
        }
    }
    return lay.height;
}

/** Render a list of fallback blocks one under the other; the height they used. */
async function renderBlocksStacked(s: SlideLike, blocks: LeafBlock[], box: Box, slideIndex: number, st: RenderState): Promise<number> {
    let used = 0;
    for (const b of blocks) {
        used += await renderBlock(s, b, { ...box, y: box.y + used }, slideIndex, st) + IR_RENDER_SPEC.geometry.blockGapIn;
    }
    return Math.max(0, used - IR_RENDER_SPEC.geometry.blockGapIn);
}

/** A timeline (plan §7.3): native line, circles and text boxes from the shared `timelineLayout`, so it stays editable. */
async function renderTimelinePptx(s: SlideLike, block: Extract<Block, { kind: 'timeline' }>, box: Box, slideIndex: number, st: RenderState): Promise<number> {
    const n = normaliseTimelineBlock(block);
    if (!n.block) { pushExhibitNotes(st, slideIndex, 'timeline', n.warnings); return renderBlocksStacked(s, n.fallback, box, slideIndex, st); }
    const d = layoutTimeline(n.block, exhibitEnv(st.theme, exhibitSlot(box.w, st.contentW)));
    pushExhibitNotes(st, slideIndex, 'timeline', d.notes);
    if (d.kind === 'table') return renderBlocksStacked(s, timelineTableBlocks(n.block), box, slideIndex, st);
    return drawExhibit(s, 'timeline', d.layout, box, slideIndex, st);
}

/** A tree (plan §7.1, O1): native boxes, text boxes and line connectors from the shared `treeSvg` geometry; the indented list when it is invalid or does not fit. */
async function renderTreePptx(s: SlideLike, block: Extract<Block, { kind: 'tree' }>, box: Box, slideIndex: number, st: RenderState): Promise<number> {
    const n = normaliseTreeBlock(block);
    if (!n.tree) { pushExhibitNotes(st, slideIndex, 'tree', n.warnings); return renderBlocksStacked(s, n.fallback, box, slideIndex, st); }
    const d = layoutTree(n.tree, exhibitEnv(st.theme, exhibitSlot(box.w, st.contentW)));
    if (!d) {
        pushExhibitNotes(st, slideIndex, 'tree', [TREE_NOTES.noRoom]);
        return renderBlocksStacked(s, treeListBlocks(n.tree.nodes, n.tree.edges), box, slideIndex, st);
    }
    if (d.mode === 'numbered') pushExhibitNotes(st, slideIndex, 'tree', [TREE_NOTES.numbered]);
    return drawExhibit(s, 'tree', d, box, slideIndex, st);
}

const TABLE_ROW_H = 0.35;

/** Height of one table row whose cells wrap at their column width (reflow, plan §5.2). */
function reflowRowHeight(cells: readonly string[], colW: readonly number[], pt: number, scale = 1): number {
    // Enlarged text no longer hides in the minimum row height, so the cell's own top and bottom margins count.
    const pad = scale > 1 ? 0.05 : 0;
    // 0.1 in of cell padding each side; estimateTextHeight already adds its own leading.
    return Math.max(TABLE_ROW_H, ...cells.map((c, i) => estimateTextHeight(c ?? '', Math.max(0.3, (colW[i] ?? 1) - 0.2), pt) + pad));
}

/**
 * How many body rows fit under the header by their measured heights. At least one, so a page
 * always advances; `overfull` says that one row does not fit even alone (reported, audit C r3 H1).
 */
function reflowRowsThatFit(block: Extract<Block, { kind: 'table' }>, width: number, pt: number, available: number, scale: number): { n: number; overfull: boolean } {
    const colW = tableColumnWidths(block.headers, block.rows, width);
    let used = reflowRowHeight(block.headers, colW, pt, scale);
    let n = 0;
    for (const row of block.rows) {
        used += reflowRowHeight(row, colW, pt, scale);
        if (used > available) break;
        n++;
    }
    return { n: Math.max(1, n), overfull: n === 0 && block.rows.length > 0 };
}

function renderTable(s: SlideLike, block: Extract<Block, { kind: 'table' }>, box: Box, slideIndex: number, st: RenderState): number {
    if (block.style === 'matrix-2x2') return render2x2Pptx(s, block, box, st);
    // 'rating' renders as a normal table — the harvey glyphs are already in the
    // cells; the a11y visually-hidden text node is an HTML-only concern.
    const theme = st.theme;
    const available = st.footerY - box.y;
    // Slice rows to those that actually fit (G3) — drawing N rows into a
    // too-small height squashes them illegibly. +1 for the header row.
    const pt = st.reflow ? Math.max(IR_RENDER_SPEC.font.tablePt(theme), reflowFloorPt('secondary', theme, 'table')) : IR_RENDER_SPEC.font.tablePt(theme);
    const fit = st.reflow ? reflowRowsThatFit(block, box.w, pt, available, st.scale) : null;
    if (fit?.overfull) {
        st.squeezed = st.cramped = true;
        st.notices.push({ slideIndex, blockKind: 'table', severity: 'substantive', description: 'core-text-overfull: a table row does not fit the space left on the slide at the minimum font.' });
    }
    const shown = fit
        ? block.rows.slice(0, fit.n)
        : block.rows.slice(0, Math.max(1, Math.floor(available / TABLE_ROW_H) - 1));
    if (shown.length < block.rows.length && st.reflow) {
        // Lossless: the rest continues on its own slide with the header repeated (plan §7.3).
        st.continuation = [...(st.continuation ?? []), { ...block, rows: block.rows.slice(shown.length) }];
        st.notices.push({ slideIndex, blockKind: 'table', severity: 'info', description: `table continued on a new slide (${shown.length}/${block.rows.length} rows here).` });
    } else if (shown.length < block.rows.length) {
        st.notices.push({ slideIndex, blockKind: 'table', severity: 'substantive', description: `table truncated to ${shown.length}/${block.rows.length} rows to fit the slide.` });
    }
    // Reflow measures rows at the widths of the whole table, so it renders at those same widths.
    const colW = tableColumnWidths(block.headers, st.reflow ? block.rows : shown, box.w);
    const header = block.headers.map(hh => ({ text: hh, options: { bold: true, color: 'FFFFFF', fill: { color: hx(IR_RENDER_SPEC.tableHeaderFill(theme)) } } }));
    const body = shown.map(r => r.map(c => ({ text: c, options: { color: hx(theme.bodyColor) } })));
    // Reflow reports the measured height, so the blocks below start under the real table (audit C r2 H1).
    const h = st.reflow
        ? Math.min(available, [block.headers, ...shown].reduce((acc, r) => acc + reflowRowHeight(r, colW, pt, st.scale), 0))
        : Math.min(available, (body.length + 1) * TABLE_ROW_H);
    if (st.scale > 1) for (const row of [block.headers, ...shown]) row.forEach((c, i) => needWords(st, c, colW[i] - 0.2, pt));
    const stretch = st.reflow && st.grow > 0 ? Math.min(2, (h + st.grow) / h) : 1;
    s.addTable([header, ...body], {
        x: box.x, y: box.y, w: box.w, colW,
        ...(stretch > 1 ? { rowH: [block.headers, ...shown].map((r) => reflowRowHeight(r, colW, pt, st.scale) * stretch) } : {}),
        // Shrink-to-fit (body − 3, hard floor 9), lower-bounded at the table floor; under reflow
        // never below the secondary floor (12 pt or the brand's table minimum).
        fontFace: theme.fontFace, fontSize: pt,
        border: { type: 'solid', pt: 0.5, color: 'DDDDDD' }, autoPage: false, valign: 'middle',
    });
    return h * stretch;
}

// ── Cluster C native consultant blocks (PPTX parity with irToHtml) ───────────
const PPTX_POS = '2E7D32';
const PPTX_NEG = 'C62828';

/** 2×2 matrix from a 3×3 styled table: 4 quadrant rects + axis labels. */
function render2x2Pptx(s: SlideLike, block: Extract<Block, { kind: 'table' }>, box: Box, st: RenderState): number {
    const theme = st.theme;
    const h = heightIn(4.2, 2, 5, box, st);
    const cellPt = grownPt(11, st.scale);
    const [, xLow = '', xHigh = ''] = block.headers;
    const [yHigh = '', tl = '', tr = ''] = block.rows[0] ?? [];
    const [yLow = '', bl = '', br = ''] = block.rows[1] ?? [];
    const axisW = 0.7, axisH = 0.4;
    const gridX = box.x + axisW, gridY = box.y + axisH;
    const cellW = (box.w - axisW) / 2, cellH = (h - axisH) / 2;
    const ax = (t: string, x: number, y: number, w: number, hh: number) =>
        s.addText(t, { x, y, w, h: hh, fontFace: theme.fontFace, fontSize: cellPt, bold: true, color: hx(theme.primaryColor), align: 'center', valign: 'middle' });
    ax(xLow, gridX, box.y, cellW, axisH); ax(xHigh, gridX + cellW, box.y, cellW, axisH);
    ax(yHigh, box.x, gridY, axisW, cellH); ax(yLow, box.x, gridY + cellH, axisW, cellH);
    const quad = (t: string, x: number, y: number) => {
        s.addShape('rect', { x, y, w: cellW - 0.06, h: cellH - 0.06, fill: { color: lighten(theme.accentColor) }, line: { color: hx(theme.accentColor), width: 1 } });
        s.addText(t, { x, y, w: cellW - 0.06, h: cellH - 0.06, fontFace: theme.fontFace, fontSize: cellPt, color: hx(theme.bodyColor), align: 'center', valign: 'middle' });
        if (st.scale > 1 && estimateTextHeight(t, cellW - 0.3, cellPt) > cellH - 0.2) st.squeezed = true;
    };
    needWords(st, `${yHigh} ${yLow}`, axisW - 0.2, cellPt);
    quad(tl, gridX, gridY); quad(tr, gridX + cellW, gridY); quad(bl, gridX, gridY + cellH); quad(br, gridX + cellW, gridY + cellH);
    return h;
}

function renderWaterfallPptx(s: SlideLike, block: Extract<Block, { kind: 'waterfall' }>, box: Box, st: RenderState): number {
    const theme = st.theme;
    const h = heightIn(3.6, 1.8, 5, box, st);
    const smallPt = grownPt(10, st.scale);
    interface Step { label: string; value: number; lo: number; hi: number; isPillar: boolean; }
    const steps: Step[] = [{ label: block.base.label, value: block.base.value, lo: Math.min(0, block.base.value), hi: Math.max(0, block.base.value), isPillar: true }];
    let run = block.base.value;
    for (const d of block.deltas) { const prev = run; run += d.value; steps.push({ label: d.label, value: d.value, lo: Math.min(prev, run), hi: Math.max(prev, run), isPillar: false }); }
    if (block.total) steps.push({ label: block.total.label, value: run, lo: Math.min(0, run), hi: Math.max(0, run), isPillar: true });
    const maxV = Math.max(1, ...steps.map(x => x.hi), ...steps.map(x => Math.abs(x.lo)));
    const valueH = 0.25 * st.scale, labelH = 0.3 * st.scale, chartTop = box.y + valueH, chartH = h - valueH - labelH;
    const n = steps.length, gap = 0.12, colW = (box.w - gap * (n - 1)) / n;
    steps.forEach((x, i) => {
        const cx = box.x + i * (colW + gap);
        const barH = Math.max(0.04, ((x.hi - x.lo) / maxV) * chartH);
        const barY = chartTop + chartH - (x.hi / maxV) * chartH;
        const fill = x.isPillar ? hx(theme.primaryColor) : (x.value >= 0 ? PPTX_POS : PPTX_NEG);
        const sign = !x.isPillar && x.value >= 0 ? '+' : '';
        s.addText(`${sign}${x.value}`, { x: cx, y: box.y, w: colW, h: valueH, fontFace: theme.fontFace, fontSize: smallPt, color: hx(theme.bodyColor), align: 'center', valign: 'bottom' });
        if (st.scale > 1 && estimateTextHeight(x.label, colW - 0.2, smallPt) > labelH + 0.05) st.squeezed = true;
        needWords(st, x.label, colW - 0.2, smallPt);
        s.addShape('rect', { x: cx + colW * 0.15, y: barY, w: colW * 0.7, h: barH, fill: { color: fill }, line: { width: 0 } });
        s.addText(x.label, { x: cx, y: chartTop + chartH + 0.02, w: colW, h: labelH, fontFace: theme.fontFace, fontSize: smallPt, bold: true, color: hx(theme.primaryColor), align: 'center', valign: 'top' });
    });
    return h;
}

function renderLineChartPptx(s: SlideLike, block: Extract<Block, { kind: 'line-chart' }>, box: Box, slideIndex: number, st: RenderState): number {
    const theme = st.theme;
    const h = heightIn(3.6, 1.8, 5, box, st);
    try {
        const labels = block.series[0].points.map(p => p.x);
        const data = block.series.map(ser => ({ name: ser.label, labels, values: ser.points.map(p => p.y) }));
        s.addChart('line', data, {
            x: box.x, y: box.y, w: box.w, h, showLegend: block.series.length > 1, legendPos: 't',
            ...(st.scale > 1 ? { catAxisLabelFontSize: grownPt(12, st.scale), valAxisLabelFontSize: grownPt(12, st.scale) } : {}),
            lineDataSymbol: 'circle', chartColors: [hx(theme.accentColor), hx(theme.primaryColor), PPTX_POS, PPTX_NEG],
        });
    } catch (e) {
        st.downgrades.push(`line-chart native fallback: ${msg(e)}`);
        st.notices.push({ slideIndex, blockKind: 'line-chart', severity: 'info', description: 'native line chart unavailable; rendered as a summary.' });
        const summary = block.series.map(ser => `${ser.label}: ${ser.points.map(p => `${p.x}=${p.y}`).join(', ')}`).join('\n');
        s.addText(summary, { x: box.x, y: box.y, w: box.w, h, fontFace: theme.fontFace, fontSize: IR_RENDER_SPEC.font.tablePt(theme), color: hx(theme.bodyColor), valign: 'top' });
    }
    return h;
}

function renderPyramidPptx(s: SlideLike, block: Extract<Block, { kind: 'pyramid' }>, box: Box, st: RenderState): number {
    const theme = st.theme;
    const n = block.levels.length;
    const tall = heightIn(n * 0.78, n * 0.38, n * 1.08, box, st);
    const rowH = Math.min(st.grow > 0 ? 1 : 0.7, Math.max(0.3, tall / n - 0.08));
    const h = Math.min(st.footerY - box.y, n * (rowH + 0.08));
    const levelPt = grownPt(11, st.scale);
    block.levels.forEach((l, i) => {
        const lw = box.w * ((45 + (i / Math.max(1, n - 1)) * 55) / 100);
        const lx = box.x + (box.w - lw) / 2;
        const ly = box.y + i * (rowH + 0.08);
        s.addShape('rect', { x: lx, y: ly, w: lw, h: rowH, fill: { color: hx(theme.accentColor) }, line: { width: 0 } });
        s.addText(l.label + (l.detail ? `\n${l.detail}` : ''), { x: lx, y: ly, w: lw, h: rowH, fontFace: theme.fontFace, fontSize: levelPt, bold: true, color: 'FFFFFF', align: 'center', valign: 'middle' });
        if (st.scale > 1 && estimateTextHeight(l.label + (l.detail ? `\n${l.detail}` : ''), lw - 0.2, levelPt) > rowH) st.squeezed = true;
    });
    return h;
}

async function renderSvg(s: SlideLike, block: Extract<Block, { kind: 'svg' }>, box: Box, slideIndex: number, st: RenderState): Promise<number> {
    const h = heightIn(box.w * IR_RENDER_SPEC.geometry.media.svgAspect, MIN_PICTURE_IN, 0, box, st);
    const clean = sanitizeSvgMarkup(block.svg);
    // Proactively validate root attrs (G2) — pptxgenjs won't throw on a bad
    // base64 SVG, so we decide up-front whether to embed or fall back.
    const hasDims = /viewbox\s*=/i.test(clean) || (/\bwidth\s*=/i.test(clean) && /\bheight\s*=/i.test(clean));
    if (clean && hasDims) {
        s.addImage({ data: `data:image/svg+xml;base64,${base64(clean)}`, x: box.x, y: box.y, w: box.w, h });
        return h;
    }
    // No safe vector — rasterize the cleaned SVG if a rasterizer is injected.
    if (clean && st.rasterize) {
        const dataUri = await tryRasterize(st, { svg: clean, widthPx: box.w * RASTER_PX_PER_IN, heightPx: h * RASTER_PX_PER_IN });
        if (dataUri) { s.addImage({ data: dataUri, x: box.x, y: box.y, w: box.w, h }); return h; }
    }
    placeholder(s, block.alt ?? 'Diagram', box, h, st.theme);
    st.notices.push({ slideIndex, blockKind: 'svg', severity: 'substantive', description: clean ? 'SVG lacks viewBox/width+height; rendered as placeholder.' : 'SVG could not be sanitized.' });
    return h;
}

async function renderCustom(s: SlideLike, block: Extract<Block, { kind: 'custom' }>, box: Box, slideIndex: number, st: RenderState): Promise<number> {
    const h = heightIn(box.w * IR_RENDER_SPEC.geometry.media.svgAspect, MIN_PICTURE_IN, 0, box, st);
    // Precedence IDENTICAL to HTML (plan G3): image wins.
    if (block.image) {
        s.addImage({ data: block.image, x: box.x, y: box.y, w: box.w, h });
        return h;
    }
    // html-only: rasterize when a rasterizer is injected (Phase B), else placeholder.
    if (block.html && st.rasterize) {
        const dataUri = await tryRasterize(st, { html: block.html, widthPx: box.w * RASTER_PX_PER_IN, heightPx: h * RASTER_PX_PER_IN });
        if (dataUri) { s.addImage({ data: dataUri, x: box.x, y: box.y, w: box.w, h }); return h; }
    }
    placeholder(s, block.fallbackText ?? 'Custom block (see HTML preview)', box, h, st.theme);
    st.notices.push({ slideIndex, blockKind: 'custom', severity: 'substantive', description: 'custom block rendered as placeholder (no rasterizer).' });
    return h;
}

/** Invoke the injected rasterizer, swallowing failures so the caller can fall
 *  back to a placeholder rather than dropping the block. */
async function tryRasterize(st: RenderState, input: { html?: string; svg?: string; widthPx: number; heightPx: number }): Promise<string | null> {
    if (!st.rasterize) return null;
    try {
        const uri = await st.rasterize(input);
        return uri && uri.startsWith('data:image/') ? uri : null;
    } catch (e) {
        st.downgrades.push(`rasterize failed: ${msg(e)}`);
        return null;
    }
}

function placeholder(s: SlideLike, label: string, box: Box, h: number, theme: ExportTheme): void {
    s.addShape('roundRect', { x: box.x, y: box.y, w: box.w, h, rectRadius: IR_RENDER_SPEC.geometry.stepRadiusIn, fill: { color: 'F1F5F9' }, line: { color: hx(theme.bodyColor), width: 0.5, dashType: 'dash' } });
    s.addText(label, { x: box.x, y: box.y, w: box.w, h, fontFace: theme.fontFace, fontSize: IR_RENDER_SPEC.font.placeholderInlinePt, italic: true, color: hx(theme.bodyColor), align: 'center', valign: 'middle' });
}

function lighten(hex: string): string {
    const h = hex.replace('#', '');
    const mix = (c: number) => Math.round(c + (255 - c) * 0.85);
    const r = mix(parseInt(h.slice(0, 2), 16));
    const g = mix(parseInt(h.slice(2, 4), 16));
    const b = mix(parseInt(h.slice(4, 6), 16));
    return [r, g, b].map(c => c.toString(16).padStart(2, '0')).join('');
}

