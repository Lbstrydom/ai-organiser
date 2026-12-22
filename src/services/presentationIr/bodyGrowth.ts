/**
 * Using the room of a template slide: how much larger the text of a slide with little content is drawn.
 *
 * The rule: a slide whose content leaves room is drawn at the largest step at which every block still has its natural
 * height, nothing changes format and nothing moves to another slide. Otherwise it is drawn as designed. The renderer
 * itself is the measure (a trial draw), so what fits in the trial fits on the slide.
 *
 * Pure module: no Obsidian imports.
 */
import type { ExportTheme } from '../export/exportTheme';
import { IR_RENDER_SPEC } from './irRenderSpec';
import { reflowFloorPt } from './typeScale';

/** A few coarse steps, largest first, so the slides of one deck do not each get their own size. */
const STEPS: readonly number[] = [1.5, 1.35, 1.2, 1.1];
/** Body text is never enlarged past this: larger competes with the slide title. */
const MAX_BODY_PT = 20;
/** Room (inches) an enlarged slide keeps free, because text heights are estimates. */
const RESERVE_IN = 0.15;

/** Less room than this under the content is a full slide, drawn as designed. */
export const MIN_SPARE_IN = 0.4;

/** A size at a scale, in half points; untouched at scale 1. */
export const grownPt = (pt: number, scale: number): number => (scale === 1 ? pt : Math.round(pt * scale * 2) / 2);

/** The theme with every text role enlarged; the same object at scale 1. */
export function grownTheme(theme: ExportTheme, scale: number): ExportTheme {
    if (scale === 1) return theme;
    const font = IR_RENDER_SPEC.font;
    return {
        ...theme,
        fontSize: grownPt(theme.fontSize, scale),
        minFont: {
            body: grownPt(theme.minFont?.body ?? 0, scale),
            caption: grownPt(font.statLabelPt(theme), scale),
            table: grownPt(Math.max(font.tablePt(theme), reflowFloorPt('secondary', theme, 'table')), scale),
            footer: grownPt(font.footerPt(theme), scale),
        },
    };
}

/** Whether the longest word of a text fits a line of width `w` (inches). */
export function wordsFit(text: string, w: number, pt: number): boolean {
    const longest = Math.max(0, ...text.split(/[\s/-]+/).map((x) => x.length));
    return (longest * pt * 0.58) / 72 <= w;
}

export interface GrowthTrial { clean: boolean; bottom: number; notes: string[] }

/** The scale to draw a slide's body at; 1 when the slide is full or no larger step fits. */
export async function bodyGrowth(bodyPt: number, attempt: (scale: number) => Promise<GrowthTrial>, limit: number): Promise<number> {
    const base = await attempt(1);
    if (!base.clean || limit - base.bottom < MIN_SPARE_IN) return 1;
    for (const k of STEPS) {
        if (grownPt(bodyPt, k) > MAX_BODY_PT) continue;
        const t = await attempt(k);
        // A new notice means a block changed its form (a diagram shown as a list): the size it was designed for wins.
        if (t.clean && t.bottom <= limit - RESERVE_IN && t.notes.every((n) => base.notes.includes(n))) return k;
    }
    return 1;
}
