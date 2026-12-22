/**
 * Pattern layout (plan §6.1): ONE pure geometry module both renderers draw from, so the
 * HTML preview and the PPTX export agree on what a pattern looks like. No Obsidian, no
 * pptxgenjs, no DOM.
 *
 * `layoutPattern(block, env)` turns a strict `PatternBlock` into a flat list of drawing
 * items (rectangles, text boxes, preset shapes, tables) in INCHES relative to the block's
 * own origin. `irToHtml` places them as absolutely positioned elements, `irToPptx` as native
 * shapes and text boxes.
 *
 * SPLIT, NEVER SHRINK: type sizes come from the existing role floors (`IR_RENDER_SPEC.font`,
 * which clamps to the brand minimum). If the content does not fit its slots at those sizes,
 * `layoutPattern` returns `null` and the caller renders `patternFallback(block)` at normal
 * size. Display figures (key figure, KPI value) step down through a short list of sizes that
 * all stay above the body floor; text never goes below its role floor.
 */

import type { ExportTheme } from '../export/exportTheme';
import { directionGlyph, statusLabel, riskLevelLabel, RISK_LEVELS, type PatternBlock, type StatusWord, type Direction } from './patternBlocks';
import { IR_RENDER_SPEC } from './irRenderSpec';
import { estimateTextHeight } from './irLayout';
import { assertDisplayItems, registerInternalText } from './displayText';

// ── Shared vocabulary ────────────────────────────────────────────────────────

/** Colour roles; each renderer resolves them against the (sanitised) export theme. */
export type PatternColor = 'primary' | 'accent' | 'body' | 'white' | 'onAccent' | 'pos' | 'neg' | 'warn' | 'grey' | 'rule';
/** Fill roles. `tint` is the light accent wash used by the other card blocks. */
export type PatternFill = 'tint' | 'white' | 'neutral' | 'accent' | 'primary' | 'none';
export type ShapeKind = 'chevron' | 'arrow' | 'circle' | 'triangle' | 'diamond' | 'square' | 'ring';

export interface LayoutRect { k: 'rect'; x: number; y: number; w: number; h: number; fill: PatternFill; line: PatternColor | null; lineW: number; radius: number }
export interface LayoutText {
    k: 'text'; x: number; y: number; w: number; h: number;
    /** Plain text, or the bullet lines when `bullets` is set. */
    lines: string[]; bullets?: boolean;
    pt: number; bold?: boolean; align: 'left' | 'center'; valign: 'top' | 'middle';
    color: PatternColor; /** Tabular figures where the renderer supports them. */ numeric?: boolean;
}
export interface LayoutShape { k: 'shape'; shape: ShapeKind; x: number; y: number; w: number; h: number; color: PatternColor; /** Chevron point depth / nothing else. */ depth?: number; /** A status mark (the only shape a brand's status colours may recolour). */ status?: true }
export interface LayoutTable {
    k: 'table'; x: number; y: number; w: number; colW: number[]; rowH: number[];
    headers: string[]; rows: string[][]; pt: number; boldFirstCol: boolean;
}
/**
 * A connector: an open polyline (an orthogonal elbow for a tree), inches relative to the block.
 * HTML paints it as an inline SVG polyline, PPTX as one native line shape per segment.
 */
export interface LayoutLine { k: 'line'; points: Array<[number, number]>; color: PatternColor; /** Stroke width (pt). */ lineW: number }
export type LayoutItem = LayoutRect | LayoutText | LayoutShape | LayoutTable | LayoutLine;

export interface PatternLayout { pattern: PatternBlock['pattern']; w: number; height: number; items: LayoutItem[] }

export interface PatternFonts { body: number; sub: number; small: number; table: number }

export interface PatternEnv { w: number; maxH: number; fonts: PatternFonts }

/** Vertical budget (inches) for a pattern, timeline or tree on a content slide. Both renderers decide
 *  with it through `exhibitEnv`, so the fit decision is the same in preview and export; content above
 *  the exhibit never changes the decision (an exhibit that then runs past the footer is a finding). */
export const PATTERN_MAX_H = 5.2;

/** Fonts for a pattern, all read from the shared spec so brand minimum fonts apply identically. */
export function patternFonts(theme: ExportTheme): PatternFonts {
    return {
        body: IR_RENDER_SPEC.font.paragraphPt(theme),
        sub: IR_RENDER_SPEC.font.subheadPt(theme),
        small: IR_RENDER_SPEC.font.statLabelPt(theme),
        table: IR_RENDER_SPEC.font.tablePt(theme),
    };
}

/** Why a pattern was shown as its plain fallback blocks: a notice in both renderers, never slide text. */
const PATTERN_FALLBACK_PHRASE = 'shown as plain blocks: its content does not fit at the minimum type size';
export const patternFallbackNote = (pattern: string): string => `Pattern "${pattern}" ${PATTERN_FALLBACK_PHRASE}.`;
registerInternalText('pattern', [PATTERN_FALLBACK_PHRASE]);

/** Fixed English words printed by a pattern (the review bot's sentence case; not model text). */
export const PATTERN_WORDS = {
    recommended: 'Recommended', pros: 'Pros', cons: 'Cons',
    action: 'Action', owner: 'Owner', date: 'Date', none: '—',
    up: 'Up', down: 'Down', flat: 'Flat',
    before: 'Before', after: 'After', current: 'Current', likelihood: 'Likelihood', impact: 'Impact',
} as const;
const DIRECTION_WORD: Record<Direction, string> = { up: PATTERN_WORDS.up, down: PATTERN_WORDS.down, flat: PATTERN_WORDS.flat };

/** The status mark: a distinct SHAPE per status (colour is never the only signal) and a tone. */
export function statusMark(s: StatusWord): { shape: ShapeKind; color: PatternColor } {
    switch (s) {
        case 'on-track': return { shape: 'circle', color: 'pos' };
        case 'at-risk': return { shape: 'triangle', color: 'warn' };
        case 'off-track': return { shape: 'diamond', color: 'neg' };
        case 'done': return { shape: 'square', color: 'pos' };
        case 'not-started': return { shape: 'ring', color: 'grey' };
    }
}

/** The line under a KPI value: glyph + word + delta text; direction is never colour alone. */
export function deltaLine(direction: Direction | undefined, delta: string | undefined): string {
    const head = direction ? `${directionGlyph(direction)} ${DIRECTION_WORD[direction]}` : '';
    return [head, delta ?? ''].filter((p) => p.length > 0).join(' ');
}

// ── Geometry helpers ─────────────────────────────────────────────────────────

const GAP = 0.2;
const PAD = 0.16;
const RADIUS = IR_RENDER_SPEC.geometry.cardRadiusIn;
const LINE_H = 1.25;
const DISPLAY_CHAR_EM = 0.58;   // bold digits/letters, deliberately generous

/** Wrapped text height (inches); width is shaved 10 % so a wide font never under-measures. */
function textH(text: string, w: number, pt: number): number {
    return estimateTextHeight(text, Math.max(0.5, w * 0.9), pt);
}
const lineH = (pt: number): number => (pt * LINE_H) / 72;

/** The largest display size (descending list) whose one-line text fits `w`, or null. */
/** The largest display size the text fits at, never below the body size (a brand's floor, audit B-r1 M1). */
function fitDisplay(text: string, w: number, sizes: readonly number[], floor: number): number | null {
    for (const sz of sizes) if (sz >= floor && text.length * (sz * DISPLAY_CHAR_EM) / 72 <= w) return sz;
    return null;
}

const rect = (x: number, y: number, w: number, h: number, fill: PatternFill, line: PatternColor | null, lineW = 1, radius = 0): LayoutRect =>
    ({ k: 'rect', x, y, w, h, fill, line, lineW, radius });
const text = (x: number, y: number, w: number, h: number, lines: string[], pt: number, color: PatternColor, o: Partial<LayoutText> = {}): LayoutText =>
    ({ k: 'text', x, y, w, h, lines, pt, color, align: 'left', valign: 'top', ...o });

function done(pattern: PatternBlock['pattern'], env: PatternEnv, items: LayoutItem[], height: number): PatternLayout | null {
    if (height > env.maxH + 1e-6) return null;
    return { pattern, w: env.w, height, items };
}

// ── Public entry ─────────────────────────────────────────────────────────────

/** The pattern's drawing items, or null when it does not fit at the role-floor type sizes. */
export function layoutPattern(block: PatternBlock, env: PatternEnv): PatternLayout | null {
    const lay = layoutPatternItems(block, env);
    if (lay) assertDisplayItems(lay.items);
    return lay;
}

function layoutPatternItems(block: PatternBlock, env: PatternEnv): PatternLayout | null {
    switch (block.pattern) {
        case 'key-figure': return keyFigure(block, env);
        case 'kpi-row': return kpiRow(block, env);
        case 'chevron-process': return chevronProcess(block, env);
        case 'from-to': return fromTo(block, env);
        case 'status-cards': return statusCards(block, env);
        case 'comparison-columns': return comparisonColumns(block, env);
        case 'options-recommendation': return optionsRecommendation(block, env);
        case 'pros-cons': return prosCons(block, env);
        case 'next-steps': return nextSteps(block, env);
        case 'before-after': return beforeAfter(block, env);
        case 'agenda': return agenda(block, env);
        case 'quote': return quotePattern(block, env);
        case 'risk-matrix': return riskMatrix(block, env);
    }
}

type Of<P extends PatternBlock['pattern']> = Extract<PatternBlock, { pattern: P }>;

function keyFigure(b: Of<'key-figure'>, env: PatternEnv): PatternLayout | null {
    const { w, fonts } = env;
    const barW = 0.1; const x0 = barW + 0.25; const tw = w - x0;
    const value = b.figure.value.text; const label = b.figure.label.text;
    const sz = fitDisplay(value, tw, [66, 54, 44, 36], fonts.body);
    if (sz === null) return null;
    const vh = lineH(sz);
    const lh = textH(label, tw, fonts.sub);
    const items: LayoutItem[] = [];
    let y = 0;
    items.push(text(x0, y, tw, vh, [value], sz, 'primary', { bold: true, numeric: true, valign: 'middle' }));
    y += vh + 0.08;
    items.push(text(x0, y, tw, lh, [label], fonts.sub, 'body', { bold: true }));
    y += lh;
    if (b.lines.length > 0) {
        y += 0.2;
        for (const l of b.lines) {
            const h = textH(l.text, tw, fonts.body);
            items.push(text(x0, y, tw, h, [l.text], fonts.body, 'body'));
            y += h + 0.06;
        }
        y -= 0.06;
    }
    items.unshift(rect(0, 0, barW, y, 'accent', null, 0, 0));
    return done('key-figure', env, items, y);
}

function kpiRow(b: Of<'kpi-row'>, env: PatternEnv): PatternLayout | null {
    const { w, fonts } = env;
    const n = b.tiles.length;
    const tw = (w - GAP * (n - 1)) / n; const inner = tw - 2 * PAD;
    // One value size for the whole row, the largest every tile's value fits at.
    const sizes = b.tiles.map((t) => fitDisplay(t.value.text, inner, [36, 30, 26, 22], fonts.body));
    if (sizes.some((s) => s === null)) return null;
    const sz = Math.min(...(sizes as number[]));
    const vH = lineH(sz);
    const deltas = b.tiles.map((t) => deltaLine(t.direction, t.delta?.text));
    const lH = Math.max(...b.tiles.map((t) => textH(t.label.text, inner, fonts.small)));
    const dH = Math.max(0, ...deltas.map((d) => (d ? textH(d, inner, fonts.small) : 0)));
    const h = PAD + vH + 0.06 + lH + (dH > 0 ? 0.06 + dH : 0) + PAD;
    const items: LayoutItem[] = [];
    b.tiles.forEach((t, i) => {
        const x = i * (tw + GAP);
        items.push(rect(x, 0, tw, h, 'tint', 'accent', 1, RADIUS));
        let y = PAD;
        items.push(text(x + PAD, y, inner, vH, [t.value.text], sz, 'primary', { bold: true, numeric: true, align: 'center', valign: 'middle' }));
        y += vH + 0.06;
        items.push(text(x + PAD, y, inner, lH, [t.label.text], fonts.small, 'body', { align: 'center' }));
        y += lH + 0.06;
        if (deltas[i]) items.push(text(x + PAD, y, inner, dH, [deltas[i]], fonts.small, 'body', { bold: true, numeric: true, align: 'center' }));
    });
    return done('kpi-row', env, items, h);
}

function chevronProcess(b: Of<'chevron-process'>, env: PatternEnv): PatternLayout | null {
    const { w, fonts } = env;
    const n = b.steps.length;
    const chevH = 0.8; const d = 0.32; const nest = 0.06;
    const cw = (w + (n - 1) * (d - nest)) / n;
    const pitch = cw - d + nest;
    const labelW = cw - 2 * d;
    // Two lines of bold body text must sit inside the chevron.
    if (labelW < 0.5) return null;
    for (const s of b.steps) if (textH(s.label.text, labelW, fonts.body) > chevH - 0.1) return null;
    const detailW = cw - d;
    const dH = Math.max(0, ...b.steps.map((s) => (s.detail ? textH(s.detail.text, detailW, fonts.small) : 0)));
    const items: LayoutItem[] = [];
    b.steps.forEach((s, i) => {
        const x = i * pitch;
        items.push({ k: 'shape', shape: 'chevron', x, y: 0, w: cw, h: chevH, color: 'primary', depth: d });
        items.push(text(x + d, 0, labelW, chevH, [s.label.text], fonts.body, 'white', { bold: true, align: 'center', valign: 'middle' }));
        if (s.detail) items.push(text(x + 0.04, chevH + 0.1, detailW, dH, [s.detail.text], fonts.small, 'body'));
    });
    return done('chevron-process', env, items, chevH + (dH > 0 ? 0.1 + dH : 0));
}

function fromTo(b: Of<'from-to'>, env: PatternEnv): PatternLayout | null {
    const { w, fonts } = env;
    const arrowW = 0.6; const side = 0.15;
    const cw = (w - arrowW - 2 * side) / 2; const inner = cw - 2 * PAD;
    const items: LayoutItem[] = [];
    const toX = cw + arrowW + 2 * side;
    let y = 0;
    if (b.header) {
        const h = Math.max(textH(b.header.from.text, cw, fonts.body), textH(b.header.to.text, cw, fonts.body));
        items.push(text(0, y, cw, h, [b.header.from.text], fonts.body, 'primary', { bold: true }));
        items.push(text(toX, y, cw, h, [b.header.to.text], fonts.body, 'primary', { bold: true }));
        y += h + 0.1;
    }
    b.rows.forEach((r, i) => {
        const h = Math.max(textH(r.from.text, inner, fonts.body), textH(r.to.text, inner, fonts.body)) + 0.2;
        items.push(rect(0, y, cw, h, 'neutral', null, 0, RADIUS));
        items.push(text(PAD, y, inner, h, [r.from.text], fonts.body, 'body', { valign: 'middle' }));
        items.push({ k: 'shape', shape: 'arrow', x: cw + side + (arrowW - 0.45) / 2, y: y + (h - 0.28) / 2, w: 0.45, h: 0.28, color: 'accent' });
        items.push(rect(toX, y, cw, h, 'tint', 'accent', 1, RADIUS));
        items.push(text(toX + PAD, y, inner, h, [r.to.text], fonts.body, 'primary', { bold: true, valign: 'middle' }));
        y += h + (i < b.rows.length - 1 ? 0.12 : 0);
    });
    return done('from-to', env, items, y);
}

function statusCards(b: Of<'status-cards'>, env: PatternEnv): PatternLayout | null {
    const { w, fonts } = env;
    const n = b.cards.length;
    const cols = n <= 3 ? n : n === 4 ? 2 : 3;
    const rows = Math.ceil(n / cols);
    const cw = (w - GAP * (cols - 1)) / cols; const inner = cw - 2 * PAD;
    // The status line is measured like any text, so a large brand size never overflows it (audit B-r2 H2).
    const statusH = (c: typeof b.cards[number]): number => (c.status ? Math.max(0.26, textH(statusLabel(c.status), inner - 0.3, fonts.small)) + 0.04 : 0);
    const heights = b.cards.map((c) =>
        PAD + statusH(c) + textH(c.title.text, inner, fonts.body) + (c.note ? 0.06 + textH(c.note.text, inner, fonts.small) : 0) + PAD);
    const ch = Math.max(...heights);
    const items: LayoutItem[] = [];
    b.cards.forEach((c, i) => {
        const x = (i % cols) * (cw + GAP); const y = Math.floor(i / cols) * (ch + GAP);
        items.push(rect(x, y, cw, ch, 'neutral', 'rule', 1, RADIUS));
        let cy = y + PAD;
        if (c.status) {
            const m = statusMark(c.status);
            items.push({ k: 'shape', shape: m.shape, x: x + PAD, y: cy + 0.03, w: 0.2, h: 0.2, color: m.color, status: true });
            const sh = statusH(c) - 0.04;
            items.push(text(x + PAD + 0.3, cy, inner - 0.3, sh, [statusLabel(c.status)], fonts.small, 'body', { bold: true, valign: 'middle' }));
            cy += sh + 0.04;
        }
        const th = textH(c.title.text, inner, fonts.body);
        items.push(text(x + PAD, cy, inner, th, [c.title.text], fonts.body, 'primary', { bold: true }));
        cy += th + 0.06;
        if (c.note) items.push(text(x + PAD, cy, inner, textH(c.note.text, inner, fonts.small), [c.note.text], fonts.small, 'body'));
    });
    return done('status-cards', env, items, rows * ch + (rows - 1) * GAP);
}

/** Row heights for a native table: tallest wrapped cell plus cell padding. */
function tableRowHeights(headers: string[], rows: string[][], colW: number[], pt: number): number[] {
    const rowH = (cells: string[]): number => Math.max(0.35, ...cells.map((c, i) => textH(c, colW[i] - 0.24, pt) + 0.16));
    return [rowH(headers), ...rows.map(rowH)];
}

function tableLayout(pattern: PatternBlock['pattern'], env: PatternEnv, headers: string[], rows: string[][], colW: number[], boldFirstCol: boolean): PatternLayout | null {
    const rowH = tableRowHeights(headers, rows, colW, env.fonts.table);
    const h = rowH.reduce((a, c) => a + c, 0);
    return done(pattern, env, [{ k: 'table', x: 0, y: 0, w: env.w, colW, rowH, headers, rows, pt: env.fonts.table, boldFirstCol }], h);
}

function comparisonColumns(b: Of<'comparison-columns'>, env: PatternEnv): PatternLayout | null {
    // A row with more cells than options would lose text in a table; leave that to the fallback.
    if (b.attributes.some((a) => a.cells.length > b.options.length)) return null;
    const firstW = env.w * 0.24;
    const optW = (env.w - firstW) / b.options.length;
    const colW = [firstW, ...b.options.map(() => optW)];
    const headers = ['', ...b.options.map((o) => o.text)];
    const rows = b.attributes.map((a) => [a.label.text, ...b.options.map((_, i) => a.cells[i]?.text ?? PATTERN_WORDS.none)]);
    return tableLayout('comparison-columns', env, headers, rows, colW, true);
}

function optionsRecommendation(b: Of<'options-recommendation'>, env: PatternEnv): PatternLayout | null {
    const { w, fonts } = env;
    const n = b.options.length;
    const cw = (w - GAP * (n - 1)) / n; const inner = cw - 2 * PAD; const bulletW = inner - 0.25;
    const anyRec = b.options.some((o) => o.recommended);
    // The badge is measured at its own width and size (audit B-r2 H2).
    const badgeW = Math.min(inner, 1.55);
    const badgeH = Math.max(0.26, textH(PATTERN_WORDS.recommended, badgeW - 0.1, fonts.small) + 0.06);
    const labelH = anyRec ? badgeH + 0.08 : 0;
    const heights = b.options.map((o) =>
        PAD + labelH + textH(o.name.text, inner, fonts.sub) + 0.08
        + o.points.reduce((a, p) => a + textH(p.text, bulletW, fonts.body) + 0.04, 0) + PAD);
    const ch = Math.max(...heights);
    const items: LayoutItem[] = [];
    b.options.forEach((o, i) => {
        const x = i * (cw + GAP);
        items.push(rect(x, 0, cw, ch, 'white', o.recommended ? 'accent' : 'rule', o.recommended ? 3 : 1, RADIUS));
        let y = PAD;
        if (o.recommended) {
            items.push(rect(x + PAD, y, badgeW, badgeH, 'accent', null, 0, 0.04));
            items.push(text(x + PAD, y, badgeW, badgeH, [PATTERN_WORDS.recommended], fonts.small, 'onAccent', { bold: true, align: 'center', valign: 'middle' }));
        }
        y += labelH;
        const nh = textH(o.name.text, inner, fonts.sub);
        items.push(text(x + PAD, y, inner, nh, [o.name.text], fonts.sub, 'primary', { bold: true }));
        y += nh + 0.08;
        const ph = o.points.reduce((a, p) => a + textH(p.text, bulletW, fonts.body) + 0.04, 0);
        items.push(text(x + PAD, y, inner, ph, o.points.map((p) => p.text), fonts.body, 'body', { bullets: true }));
    });
    let height = ch;
    if (b.rationale) {
        const rh = textH(b.rationale.text, w - 0.5, fonts.body) + 0.3;
        items.push(rect(0, ch + GAP, w, rh, 'tint', 'accent', 1, RADIUS));
        items.push(text(0.25, ch + GAP, w - 0.5, rh, [b.rationale.text], fonts.body, 'body', { valign: 'middle' }));
        height = ch + GAP + rh;
    }
    return done('options-recommendation', env, items, height);
}

function prosCons(b: Of<'pros-cons'>, env: PatternEnv): PatternLayout | null {
    const { w, fonts } = env;
    const cw = (w - GAP) / 2; const glyphW = 0.32; const tw = cw - glyphW;
    const items: LayoutItem[] = [];
    let top = 0;
    if (b.subject) {
        const h = textH(b.subject.text, w, fonts.sub);
        items.push(text(0, 0, w, h, [b.subject.text], fonts.sub, 'primary', { bold: true }));
        top = h + 0.12;
    }
    const column = (x: number, head: string, pts: string[], glyph: string, tone: PatternColor): number => {
        const hh = lineH(fonts.body) + 0.08;
        items.push(text(x, top, cw, hh, [head], fonts.body, tone, { bold: true, valign: 'middle' }));
        items.push(rect(x, top + hh, cw, 0.03, 'primary', null, 0, 0));
        let y = top + hh + 0.12;
        for (const p of pts) {
            const h = textH(p, tw, fonts.body);
            items.push(text(x, y, glyphW, lineH(fonts.body), [glyph], fonts.body, tone, { bold: true }));
            items.push(text(x + glyphW, y, tw, h, [p], fonts.body, 'body'));
            y += h + 0.08;
        }
        return y - 0.08;
    };
    const left = column(0, PATTERN_WORDS.pros, b.pros.map((p) => p.text), '+', 'pos');
    const right = column(cw + GAP, PATTERN_WORDS.cons, b.cons.map((p) => p.text), '−', 'neg');
    return done('pros-cons', env, items, Math.max(left, right));
}

function nextSteps(b: Of<'next-steps'>, env: PatternEnv): PatternLayout | null {
    const hasOwner = b.steps.some((s) => s.owner);
    const hasDate = b.steps.some((s) => s.date);
    const weights = [0.6, ...(hasOwner ? [0.22] : []), ...(hasDate ? [0.18] : [])];
    const total = weights.reduce((a, c) => a + c, 0);
    const colW = weights.map((x) => (x / total) * env.w);
    const headers = [PATTERN_WORDS.action, ...(hasOwner ? [PATTERN_WORDS.owner] : []), ...(hasDate ? [PATTERN_WORDS.date] : [])];
    const rows = b.steps.map((s) => [s.action.text, ...(hasOwner ? [s.owner?.text ?? PATTERN_WORDS.none] : []), ...(hasDate ? [s.date?.text ?? PATTERN_WORDS.none] : [])]);
    return tableLayout('next-steps', env, headers, rows, colW, false);
}

function beforeAfter(b: Of<'before-after'>, env: PatternEnv): PatternLayout | null {
    const { w, fonts } = env;
    const arrowW = 0.6; const side = 0.15;
    const cw = (w - arrowW - 2 * side) / 2; const inner = cw - 2 * PAD; const bulletW = inner - 0.25;
    const toX = cw + arrowW + 2 * side;
    // The fixed "Before" / "After" words are always printed; a stated header names the state beside them.
    const tagH = Math.max(0.26, textH(PATTERN_WORDS.after, inner, fonts.small) + 0.04);
    const headH = b.header ? Math.max(textH(b.header.before.text, inner, fonts.sub), textH(b.header.after.text, inner, fonts.sub)) + 0.06 : 0;
    const pointsH = (pts: readonly { text: string }[]): number => pts.reduce((a, p) => a + textH(p.text, bulletW, fonts.body) + 0.04, 0);
    const bodyH = Math.max(pointsH(b.before), pointsH(b.after));
    const h = PAD + tagH + headH + bodyH + PAD;
    const items: LayoutItem[] = [];
    const panel = (x: number, tag: string, head: string | undefined, pts: readonly { text: string }[], fill: PatternFill, line: PatternColor | null, tone: PatternColor): void => {
        items.push(rect(x, 0, cw, h, fill, line, line ? 1 : 0, RADIUS));
        let y = PAD;
        items.push(text(x + PAD, y, inner, tagH, [tag], fonts.small, tone, { bold: true, valign: 'middle' }));
        y += tagH;
        if (head) {
            items.push(text(x + PAD, y, inner, headH - 0.06, [head], fonts.sub, 'primary', { bold: true }));
            y += headH;
        }
        items.push(text(x + PAD, y, inner, pointsH(pts), pts.map((p) => p.text), fonts.body, 'body', { bullets: true }));
    };
    panel(0, PATTERN_WORDS.before, b.header?.before.text, b.before, 'neutral', null, 'body');
    panel(toX, PATTERN_WORDS.after, b.header?.after.text, b.after, 'tint', 'accent', 'primary');
    items.push({ k: 'shape', shape: 'arrow', x: cw + side + (arrowW - 0.45) / 2, y: (h - 0.28) / 2, w: 0.45, h: 0.28, color: 'accent' });
    return done('before-after', env, items, h);
}

function agenda(b: Of<'agenda'>, env: PatternEnv): PatternLayout | null {
    const { w, fonts } = env;
    const n = b.sections.length;
    const cols = n > 5 ? 2 : 1;
    const perCol = Math.ceil(n / cols);
    const cw = (w - GAP * (cols - 1)) / cols;
    const d = Math.max(0.38, lineH(fonts.small) + 0.1);
    const tagW = 1.0;
    const rowGap = 0.1;
    const rowH = (s: typeof b.sections[number]): number => {
        const titleW = cw - 3 * PAD - d - (s.current ? tagW : 0);
        return Math.max(0.55, textH(s.title.text, titleW, fonts.body) + 0.16, s.current ? textH(PATTERN_WORDS.current, tagW, fonts.small) + 0.1 : 0);
    };
    const items: LayoutItem[] = [];
    const colHeights: number[] = [];
    for (let c = 0; c < cols; c++) {
        let y = 0;
        b.sections.slice(c * perCol, (c + 1) * perCol).forEach((s, k) => {
            const i = c * perCol + k;
            const h = rowH(s);
            const x = c * (cw + GAP);
            const titleW = cw - 3 * PAD - d - (s.current ? tagW : 0);
            if (s.current) items.push(rect(x, y, cw, h, 'tint', 'accent', 2, RADIUS));
            items.push({ k: 'shape', shape: 'circle', x: x + PAD, y: y + (h - d) / 2, w: d, h: d, color: s.current ? 'accent' : 'primary' });
            items.push(text(x + PAD, y + (h - d) / 2, d, d, [String(i + 1)], fonts.small, s.current ? 'onAccent' : 'white', { bold: true, align: 'center', valign: 'middle', numeric: true }));
            items.push(text(x + 2 * PAD + d, y, titleW, h, [s.title.text], fonts.body, s.current ? 'primary' : 'body', { bold: !!s.current, valign: 'middle' }));
            if (s.current) items.push(text(x + cw - PAD - tagW, y, tagW, h, [PATTERN_WORDS.current], fonts.small, 'primary', { bold: true, valign: 'middle' }));
            y += h + rowGap;
        });
        colHeights.push(y - rowGap);
    }
    return done('agenda', env, items, Math.max(...colHeights));
}

/** Quote type sizes, largest first; every one stays above the body floor (a brand's floor lifts the list). */
const QUOTE_SIZES = [28, 24, 20] as const;

function quotePattern(b: Of<'quote'>, env: PatternEnv): PatternLayout | null {
    const { w, fonts } = env;
    const gutter = 0.85; const tw = w - gutter;
    const GLYPH_PT = 54;
    for (const sz of QUOTE_SIZES) {
        if (sz < fonts.body) continue;
        const items: LayoutItem[] = [];
        let y = 0;
        b.quotes.forEach((q, i) => {
            const qh = textH(q.text.text, tw, sz);
            const attr = q.attribution ? `\u2014 ${q.attribution.text}` : '';
            const ah = attr ? textH(attr, tw, fonts.body) : 0;
            const blockH = Math.max(0.8, qh + (attr ? 0.1 + ah : 0));
            items.push(text(0, y, gutter - 0.1, 0.8, ['\u201C'], GLYPH_PT, 'accent', { bold: true }));
            items.push(text(gutter, y, tw, qh, [q.text.text], sz, 'primary', { bold: true }));
            if (attr) items.push(text(gutter, y + qh + 0.1, tw, ah, [attr], fonts.body, 'body'));
            y += blockH + (i < b.quotes.length - 1 ? 0.35 : 0);
        });
        if (y <= env.maxH + 1e-6) return done('quote', env, items, y);
    }
    return null;
}

function riskMatrix(b: Of<'risk-matrix'>, env: PatternEnv): PatternLayout | null {
    const { w, fonts } = env;
    const gridW = Math.min(w * 0.5, 5.6); const headW = 1.15; const cg = 0.06;
    const cwid = (gridW - headW - 2 * cg) / 3;
    const legendW = w - gridW - GAP;
    if (legendW < 2.5) return null;
    const d = Math.max(0.34, lineH(fonts.small) + 0.1);
    const perRow = Math.floor((cwid - 0.08) / (d + 0.06));
    if (perRow < 1) return null;
    const level = (l: typeof RISK_LEVELS[number]): number => RISK_LEVELS.indexOf(l);
    // Row 0 is the highest likelihood; column 0 the lowest impact.
    const cell = (r: number, c: number): number[] => b.risks.flatMap((x, i) => (level(x.likelihood) === 2 - r && level(x.impact) === c ? [i] : []));
    const words = RISK_LEVELS.map((l) => riskLevelLabel(l));
    if (words.some((x) => textH(x, headW, fonts.small) > lineH(fonts.small) + 0.1)) return null;
    const titleH = textH(PATTERN_WORDS.likelihood, gridW, fonts.small) + 0.04;
    const rowHs = [0, 1, 2].map((r) => Math.max(0.9, ...[0, 1, 2].map((c) => Math.ceil(cell(r, c).length / perRow) * (d + 0.06) + 0.1)));
    const hdrH = lineH(fonts.small) + 0.1;
    const impH = textH(PATTERN_WORDS.impact, gridW, fonts.small) + 0.04;
    const items: LayoutItem[] = [];
    items.push(text(0, 0, gridW, titleH, [PATTERN_WORDS.likelihood], fonts.small, 'body', { bold: true }));
    let y = titleH;
    for (let r = 0; r < 3; r++) {
        items.push(text(0, y, headW - 0.08, rowHs[r], [words[2 - r]], fonts.small, 'body', { valign: 'middle' }));
        for (let c = 0; c < 3; c++) {
            const x = headW + c * (cwid + cg);
            const score = (2 - r) + c;
            items.push(rect(x, y, cwid, rowHs[r], score >= 3 ? 'tint' : score === 2 ? 'neutral' : 'white', score === 4 ? 'accent' : 'rule', score === 4 ? 3 : 1, 0.04));
            cell(r, c).forEach((idx, k) => {
                const cx = x + 0.04 + (k % perRow) * (d + 0.06); const cy = y + 0.05 + Math.floor(k / perRow) * (d + 0.06);
                items.push({ k: 'shape', shape: 'circle', x: cx, y: cy, w: d, h: d, color: 'primary' });
                items.push(text(cx, cy, d, d, [String(idx + 1)], fonts.small, 'white', { bold: true, align: 'center', valign: 'middle', numeric: true }));
            });
        }
        y += rowHs[r] + cg;
    }
    for (let c = 0; c < 3; c++) {
        items.push(text(headW + c * (cwid + cg), y, cwid, hdrH, [words[c]], fonts.small, 'body', { align: 'center', valign: 'middle' }));
    }
    y += hdrH;
    items.push(text(headW, y, 3 * cwid + 2 * cg, impH, [PATTERN_WORDS.impact], fonts.small, 'body', { bold: true, align: 'center' }));
    y += impH;
    // The legend: number, label, and the rating in words, so the grid cell is never the only signal.
    // Beyond five risks it runs in two columns, so eight still fit above the floor.
    const lcols = b.risks.length > 5 ? 2 : 1;
    const lcw = (legendW - (lcols - 1) * GAP) / lcols; const lw = lcw - d - 0.12;
    const perLcol = Math.ceil(b.risks.length / lcols);
    let legendH = 0;
    for (let c = 0; c < lcols; c++) {
        const lx = gridW + GAP + c * (lcw + GAP);
        let ly = 0;
        b.risks.slice(c * perLcol, (c + 1) * perLcol).forEach((x, k) => {
            const i = c * perLcol + k;
            const rating = `${PATTERN_WORDS.likelihood} ${riskLevelLabel(x.likelihood)} \u00B7 ${PATTERN_WORDS.impact} ${riskLevelLabel(x.impact)}`;
            const lh = textH(x.label.text, lw, fonts.body); const rh = textH(rating, lw, fonts.small);
            const eh = Math.max(d, lh + rh);
            items.push({ k: 'shape', shape: 'circle', x: lx, y: ly + 0.02, w: d, h: d, color: 'primary' });
            items.push(text(lx, ly + 0.02, d, d, [String(i + 1)], fonts.small, 'white', { bold: true, align: 'center', valign: 'middle', numeric: true }));
            items.push(text(lx + d + 0.12, ly, lw, lh, [x.label.text], fonts.body, 'primary', { bold: true }));
            items.push(text(lx + d + 0.12, ly + lh, lw, rh, [rating], fonts.small, 'body'));
            ly += eh + 0.1;
        });
        legendH = Math.max(legendH, ly - 0.1);
    }
    return done('risk-matrix', env, items, Math.max(y, legendH));
}
