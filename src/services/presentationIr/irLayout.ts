/**
 * Pure layout math for the IR→PPTX renderer — the single source of truth for
 * slide geometry (inches, 16:9 LAYOUT_WIDE canvas 13.33 × 7.5). No Obsidian,
 * no pptxgenjs — fully unit-testable (plan M1).
 */

export const CANVAS = { w: 13.33, h: 7.5 } as const;
/** Pixel canvas for the HTML renderer — the SAME 16:9 surface as CANVAS, at the
 *  144 px/in density (1920/13.33 ≡ 1080/7.5). Single source so irToHtml doesn't
 *  re-hardcode the dimensions (debt D6). */
export const SLIDE_W = 1920;
export const SLIDE_H = 1080;
export const MARGIN = 0.5;
export const CONTENT_TOP = 1.3;     // below the title/branded zone
export const FOOTER_Y = 7.1;        // reserved footer band start
export const COL_GAP = 0.3;
/** Section tracker band (plan §7.2 R14): a strip in the top margin, above the title, so no block runs under it. */
export const TRACKER_Y = 0.08;
export const TRACKER_H = 0.24;
export const TRACKER_BOTTOM = TRACKER_Y + TRACKER_H + 0.04;

export const CONTENT_WIDTH = CANVAS.w - 2 * MARGIN;          // 12.33
export const CONTENT_HEIGHT = FOOTER_Y - CONTENT_TOP;        // 5.8

export interface Box { x: number; y: number; w: number; h: number }

/**
 * Content width (inches) of a PPTX slide under a brand safe area: the canvas less both side margins,
 * and the logo reserve when the slide carries the master logo. No safe area: `CONTENT_WIDTH`.
 */
export function safeContentWidth(sa: { sideMarginIn: number; logoReserveIn: number } | undefined, carriesLogo: boolean): number {
    if (!sa) return CONTENT_WIDTH;
    return Math.max(0.5, CANVAS.w - 2 * sa.sideMarginIn - (carriesLogo ? sa.logoReserveIn : 0));
}

/** The unbranded content rectangle of a slide (x and width, inches). */
export const DEFAULT_CONTENT_AREA: { readonly x: number; readonly w: number } = { x: MARGIN, w: CONTENT_WIDTH };

/**
 * Left/right column boxes of a two-column slide, split from the content rectangle `area` (default:
 * the unbranded zone). The ONE column split: the PPTX renderer passes the slide's (brand safe-area)
 * content box, the preview its own content width, and the exhibit fit decision (`exhibitWidth`) the
 * safe content width, so a side margin or logo reserve narrows and shifts the columns exactly as it
 * does a full-width block (audit M5/M8/M13).
 */
export function splitColumns(area: { x: number; w: number } = DEFAULT_CONTENT_AREA): { left: { x: number; w: number }; right: { x: number; w: number } } {
    const w = Math.max(0, (area.w - COL_GAP) / 2);
    return {
        left: { x: area.x, w },
        right: { x: area.x + w + COL_GAP, w },
    };
}

/** Evenly-spaced column slots across the content width (e.g. stat cards).
 *  Width is clamped to ≥ 0 so a pathological count never yields negative
 *  geometry (audit M2). */
export function gridColumns(n: number): { x: number; w: number }[] {
    if (n <= 0) return [];
    const w = Math.max(0, (CONTENT_WIDTH - COL_GAP * (n - 1)) / n);
    return Array.from({ length: n }, (_, i) => ({ x: MARGIN + i * (w + COL_GAP), w }));
}

/**
 * Estimate rendered text height (inches) for a given box width + font size.
 * Heuristic — deliberately conservative so blocks don't silently overlap.
 */
export function estimateTextHeight(textContent: string, widthIn: number, fontSizePt: number): number {
    const avgCharWidthIn = (fontSizePt * 0.5) / 72;          // ~0.5em per char at the given pt
    const safeWidth = Math.max(0.5, widthIn);
    const charsPerLine = Math.max(8, Math.floor(safeWidth / avgCharWidthIn));
    // Count wrapped lines per explicit newline so multi-line text isn't
    // under-measured (audit M4).
    const lines = textContent.split('\n').reduce(
        (acc, ln) => acc + Math.max(1, Math.ceil(ln.length / charsPerLine)), 0);
    const lineHeightIn = (fontSizePt * 1.35) / 72;
    return Math.max(1, lines) * lineHeightIn + 0.05;
}

/**
 * Proportional column widths for a table, normalized so their sum is EXACTLY
 * `contentWidth` (plan H4 — fixes the off-slide overflow). Weights derive from
 * each column's longest cell; there is NO per-column minimum (a hard min would
 * contradict the sum constraint when minWidth·cols > contentWidth — cells wrap
 * instead).
 */
export function tableColumnWidths(headers: string[], rows: string[][], contentWidth: number): number[] {
    const n = headers.length;
    if (n === 0) return [];
    if (contentWidth <= 0) return headers.map(() => 0);     // degenerate guard (M2)
    const weights = headers.map((h, c) => {
        let maxLen = h.length;
        for (const row of rows) {
            const cell = row[c] ?? '';
            if (cell.length > maxLen) maxLen = cell.length;
        }
        return Math.max(1, maxLen);
    });
    const total = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map(w => (w / total) * contentWidth);
    // Absorb floating-point drift into the last column so the sum is exact.
    const sumExceptLast = widths.slice(0, -1).reduce((a, b) => a + b, 0);
    widths[n - 1] = contentWidth - sumExceptLast;
    return widths;
}

