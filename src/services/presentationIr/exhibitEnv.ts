/**
 * The ONE rectangle an exhibit (pattern, timeline, tree) is laid out in, shared by both renderers.
 *
 * The preview (`irToHtml`) and the export (`irToPptx`) used to decide fit at different sizes: the
 * preview at its own content width and the full pattern height, PowerPoint at its wider box and
 * only the height left under the blocks above. The same exhibit could then be drawn in the preview
 * and silently become a table or a list in PowerPoint. Now both ask `exhibitEnv` and lay out the
 * same geometry: the width BOTH can honour for the slot (the narrower of the two), the full
 * `PATTERN_MAX_H`, and the theme's role fonts. Each renderer then only paints those items at its
 * box. Content above the exhibit never changes the decision; an exhibit that then runs past the
 * PowerPoint footer is reported as a finding (`exhibitOverrunNotice`), never a format change.
 *
 * Pure module: no Obsidian, no DOM, no pptxgenjs.
 */

import type { ExportTheme } from '../export/exportTheme';
import { PX_PER_IN } from './irRenderSpec';
import { SLIDE_W, splitColumns, safeContentWidth } from './irLayout';
import { PATTERN_MAX_H, patternFonts, type PatternEnv } from './patternLayout';

/** Side padding of a content slide in the preview (px on the 1920 canvas); `irToHtml` uses the same value. */
export const HTML_SIDE_PAD_PX = 110;
/** Content width (inches) of a content slide in the preview: the canvas minus its side padding. */
export const HTML_CONTENT_W_IN = (SLIDE_W - 2 * HTML_SIDE_PAD_PX) / PX_PER_IN;
/** Column width (inches) of a two-column slide in the preview: the same split as PowerPoint's. */
export const HTML_COLUMN_W_IN = splitColumns({ x: 0, w: HTML_CONTENT_W_IN }).left.w;

export type ExhibitSlot = 'full' | 'column';

/** The slot a renderer's box belongs to: narrower than its full content width means a column. */
export function exhibitSlot(boxW: number, fullW: number): ExhibitSlot {
    return boxW < fullW - 1e-6 ? 'column' : 'full';
}

/**
 * The width both renderers can honour for a slot (inches). PowerPoint's full width is a content
 * slide's brand safe-area box, and a column is `splitColumns` of THAT box, the same split the PPTX
 * renderer positions the columns with, so full and column decisions share one safe rectangle.
 */
export function exhibitWidth(theme: Pick<ExportTheme, 'safeArea'>, slot: ExhibitSlot): number {
    const html = slot === 'full' ? HTML_CONTENT_W_IN : HTML_COLUMN_W_IN;
    const pptxFull = safeContentWidth(theme.safeArea, true);
    const pptx = slot === 'full' ? pptxFull : splitColumns({ x: 0, w: pptxFull }).left.w;
    return Math.min(html, pptx);
}

/** The layout environment of an exhibit in a slot: the same width, height and fonts in both renderers. */
export function exhibitEnv(theme: ExportTheme, slot: ExhibitSlot): PatternEnv {
    return { w: exhibitWidth(theme, slot), maxH: PATTERN_MAX_H, fonts: patternFonts(theme) };
}

/** The finding for an exhibit whose (shared) geometry runs past the PowerPoint footer, or null. */
export function exhibitOverrunNotice(kind: string, height: number, room: number): string | null {
    if (height <= room + 1e-6) return null;
    const over = Math.round((height - room) * 100) / 100;
    return `${kind} runs ${over} in past the footer in PowerPoint: the content above it leaves too little room. Move text to another slide.`;
}
