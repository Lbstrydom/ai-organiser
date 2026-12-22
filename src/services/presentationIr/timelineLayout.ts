/**
 * Timeline layout (plan §7.3): ONE pure geometry module both renderers draw from, so the HTML
 * preview and the PPTX export agree on what a timeline looks like. No Obsidian, no pptxgenjs,
 * no DOM. It emits the same flat drawing items as `patternLayout` (rectangles, text boxes, preset
 * shapes), in INCHES relative to the block's own origin, so `irToHtml` places absolutely positioned
 * elements and `irToPptx` native, editable shapes and text boxes (a line, circles, text).
 *
 * Decision order for a timeline that does not fit (audit r3 M1), never a silent loss:
 *   1. axis mode: markers on one true time scale (phases: evenly spaced), labels in up to three
 *      staggered lanes above and three below, each joined to its marker by a leader line;
 *   2. label column: markers are numbered on the axis and the labels listed in a column beside it,
 *      in the same order, each with its date;
 *   3. the table of every milestone (`timelineTableBlocks`).
 *
 * The number of legal lanes comes from the rectangle (`maxH`) and the measured label height at the
 * role font. A label box is centred on its marker then clamped inside the rectangle (the marker
 * never moves); a placement is accepted only when the box and its leader collide with nothing.
 *
 * Display text is only the deck's own words (labels, dates, phases) and fixed legend words. Status
 * is a typed field drawn deliberately: the marker shape (axis mode, explained by a legend) or a
 * status word in its own text box (label column). Provenance, the unverified reason, the spacing
 * note and any degrade note are `notes` for the renderer's notices, never slide text; an unverified
 * milestone keeps a visual mark (a small diamond), not words. Every text item passes the shared
 * display-text guard (`displayText.ts`), which rejects a registered annotation.
 */

import { estimateTextHeight } from './irLayout';
import { PATTERN_MAX_H, type LayoutItem, type LayoutRect, type LayoutShape, type LayoutText, type PatternFonts } from './patternLayout';
import { timelineStatusWord, datePosition, unverifiedNote, TIMELINE_NOTES, type TimelineBlock, type TimelineMilestone, type TimelineStatus } from './timelineBlocks';
import { assertDisplayItems, registerInternalText } from './displayText';

export { PATTERN_MAX_H as TIMELINE_MAX_H };

/** Fixed English notes about a timeline: notices for the deck's checks, never drawn on the slide. */
export const TIMELINE_LAYOUT_WORDS = {
    evenlySpaced: 'Phases are evenly spaced; there is no time scale.',
    proposed: 'proposed',
    unverified: 'unverified',
} as const;
/** The proposed-milestones notice opens with this phrase. */
const PROPOSED_NOTE = 'Proposed, with no source in the input:';
registerInternalText('timeline', [
    TIMELINE_LAYOUT_WORDS.evenlySpaced, PROPOSED_NOTE,
    `(${TIMELINE_LAYOUT_WORDS.proposed})`, `— ${TIMELINE_LAYOUT_WORDS.unverified}:`,
]);

export interface TimelineEnv {
    /** Width and maximum height of the rectangle the timeline may use (inches). */
    w: number;
    maxH: number;
    fonts: PatternFonts;
}

export interface TimelineLayout {
    mode: 'axis' | 'column';
    w: number;
    height: number;
    items: LayoutItem[];
}

/** `notes`: the timeline's internal annotations, for the renderer to add as notices (same in both renderers). */
export type TimelineDrawing =
    | { kind: 'drawn'; layout: TimelineLayout; notes: string[] }
    | { kind: 'table'; notes: string[] };

const MAX_LANES = 3;
const R = 0.09;                 // marker radius
const LANE_GAP = 0.08;
const EDGE = 0.08;              // axis-to-label clearance
const BOX_PAD = 0.06;           // minimum air between boxes and leaders
const MIN_LABEL_W = 1.3;
const MAX_LABEL_W = 2.4;
const LEADER_W = 0.015;
const AXIS_H = 0.035;
const LINE_H = 1.25;

const lineH = (pt: number): number => (pt * LINE_H) / 72;
/** Height of a (bold) date or phase heading wrapped in `w`: a long phase name takes several lines (audit r1 H2/M12). */
const headingH = (s: string, w: number, pt: number): number => {
    const perLine = Math.max(4, Math.floor((w * 0.9) / ((pt * 0.58) / 72)));
    return Math.max(1, Math.ceil(s.length / perLine)) * lineH(pt) + 0.04;
};
const textH = (s: string, w: number, pt: number): number => estimateTextHeight(s, Math.max(0.5, w * 0.9), pt);

interface Group {
    /** Left-to-right order, 1-based: the number printed in label-column mode. */
    n: number;
    when: string;
    x: number;
    ms: TimelineMilestone[];
}

function groupMilestones(b: TimelineBlock, usable: number, pad: number): Group[] {
    const whenOf = (m: TimelineMilestone): string => (b.scale === 'dates' ? m.date : m.phase) ?? m.date ?? m.phase ?? '';
    const groups: Group[] = [];
    if (b.scale === 'dates') {
        const seen = new Map<string, Group>();
        for (const m of b.milestones) {
            const w = whenOf(m);
            const g = seen.get(w);
            if (g) { g.ms.push(m); continue; }
            const ng: Group = { n: 0, when: w, x: 0, ms: [m] };
            seen.set(w, ng);
            groups.push(ng);
        }
        const ts = groups.map((g) => datePosition(g.when)?.t ?? 0);
        const lo = Math.min(...ts); const hi = Math.max(...ts);
        groups.forEach((g, i) => { g.x = hi === lo ? pad + usable / 2 : pad + ((ts[i] - lo) / (hi - lo)) * usable; });
    } else {
        b.milestones.forEach((m, i) => groups.push({ n: 0, when: whenOf(m), x: pad + (b.milestones.length === 1 ? usable / 2 : (i / (b.milestones.length - 1)) * usable), ms: [m] }));
    }
    groups.forEach((g, i) => { g.n = i + 1; });
    return groups;
}

function statusMarker(s: TimelineStatus | undefined): { shape: LayoutShape['shape']; color: LayoutShape['color']; r: number } {
    if (s === 'planned') return { shape: 'ring', color: 'primary', r: R };
    if (s === 'current') return { shape: 'circle', color: 'accent', r: R * 1.4 };
    return { shape: 'circle', color: 'primary', r: R };
}
const markerOf = (g: Group): { shape: LayoutShape['shape']; color: LayoutShape['color']; r: number } => statusMarker(g.ms[0].status);
const UNVERIFIED_R = R * 0.75;
/** The unverified mark: a small diamond on the marker's upper right (a mark, never words). */
const unverifiedMark = (cx: number, cy: number, r: number): LayoutShape =>
    ({ k: 'shape', shape: 'diamond', x: cx + r * 0.7 - UNVERIFIED_R, y: cy - r * 0.7 - UNVERIFIED_R * 1.2, w: UNVERIFIED_R * 2, h: UNVERIFIED_R * 2, color: 'neg', status: true });

const rect = (x: number, y: number, w: number, h: number, fill: LayoutRect['fill']): LayoutRect => ({ k: 'rect', x, y, w, h, fill, line: null, lineW: 1, radius: 0 });
const textItem = (x: number, y: number, w: number, h: number, lines: string[], pt: number, o: Partial<LayoutText> = {}): LayoutText =>
    ({ k: 'text', x, y, w, h, lines, pt, color: 'body', align: 'center', valign: 'top', ...o });

/**
 * The timeline's internal annotations, in a fixed order: its own note (a degrade such as "dates not
 * parsed"), the phases spacing note, the proposed milestones of a mixed timeline, and each
 * unverified milestone with its reason. Notices, never slide text.
 */
export function timelineNotes(b: TimelineBlock): string[] {
    const out: string[] = [];
    if (b.note) out.push(b.note);
    if (b.scale === 'phases') out.push(TIMELINE_LAYOUT_WORDS.evenlySpaced);
    const mixed = b.milestones.some((m) => m.provenance.kind === 'sourced') && b.milestones.some((m) => m.provenance.kind === 'planned');
    if (mixed) out.push(`${PROPOSED_NOTE} ${b.milestones.filter((m) => m.provenance.kind === 'planned').map((m) => `"${m.label}"`).join(', ')}.`);
    for (const m of b.milestones) if (m.invalid) out.push(unverifiedNote(m));
    return out;
}

/** The timeline's drawing, or `{ kind: 'table' }` when neither lanes nor a label column fit. */
export function layoutTimeline(b: TimelineBlock, env: TimelineEnv): TimelineDrawing {
    const notes = timelineNotes(b);
    const layout = layoutAxis(b, env) ?? layoutColumn(b, env);
    if (!layout) return { kind: 'table', notes: [...notes, TIMELINE_NOTES.noRoom] };
    assertDisplayItems(layout.items);
    return { kind: 'drawn', layout, notes };
}

// ── Status: a typed field, drawn as a marker shape (+ legend) or as its own word ──

const STATUS_ORDER: readonly TimelineStatus[] = ['done', 'current', 'planned'];

/** The statuses a timeline uses, in legend order. */
function statusesOf(b: TimelineBlock): TimelineStatus[] {
    return STATUS_ORDER.filter((s) => b.milestones.some((m) => m.status === s));
}

/**
 * Axis mode explains status by marker shape alone, so every group must carry one status and either
 * every milestone has a status or none has (a marker cannot say "no status"). Otherwise the label
 * column, which prints each milestone's status word, is used.
 */
function statusDrawableOnAxis(b: TimelineBlock, groups: readonly Group[]): boolean {
    const withStatus = b.milestones.filter((m) => m.status).length;
    if (withStatus !== 0 && withStatus !== b.milestones.length) return false;
    return groups.every((g) => g.ms.every((m) => m.status === g.ms[0].status));
}

// ── 1. Axis mode: labels in staggered lanes ──────────────────────────────────

interface Placed { g: Group; side: 'above' | 'below'; lane: number; x0: number; boxes: Interval }
type Interval = [number, number];
const overlaps = (a: Interval, b: Interval): boolean => a[0] < b[1] && b[0] < a[1];

function layoutAxis(b: TimelineBlock, env: TimelineEnv): TimelineLayout | null {
    const pt = env.fonts.small;
    const n = b.milestones.length;
    const labelW = Math.min(MAX_LABEL_W, Math.max(MIN_LABEL_W, env.w / Math.min(n, 5)));
    if (labelW > env.w) return null;
    const pad = Math.min(0.25, env.w / 10);
    const groups = groupMilestones(b, Math.max(0, env.w - 2 * pad), pad);
    if (!statusDrawableOnAxis(b, groups)) return null;

    // Markers must stay distinguishable on the true scale: overlapping ones fall to the next mode (audit r2 M2/M15).
    const byX = [...groups].sort((a, c) => a.x - c.x);
    for (let i = 1; i < byX.length; i++) {
        if (byX[i].x - byX[i - 1].x < markerOf(byX[i]).r + markerOf(byX[i - 1]).r + 0.02) return null;
    }

    const dateHs = groups.map((g) => headingH(g.when, labelW, pt));
    const heights = groups.map((g, i) => dateHs[i] + g.ms.reduce((acc, m) => acc + textH(m.label, labelW, pt), 0));
    const slot = Math.max(...heights);
    // The legend is measured in BOTH dimensions before the fit decision (audit M17): it wraps
    // to further rows inside env.w, and a legend entry wider than the rectangle falls to the label column.
    const legend = layoutLegend(statusesOf(b), env.w, pt);
    if (!legend) return null;
    const legendH = legend.height;
    const half = (env.maxH - legendH) / 2 - R * 1.4 - EDGE;
    const lanes = Math.min(MAX_LANES, Math.floor((half + LANE_GAP) / (slot + LANE_GAP)));
    if (lanes < 1) return null;

    const boxes: Record<'above' | 'below', Interval[][]> = { above: [], below: [] };
    const leaders: Record<'above' | 'below', Array<{ x: number; lane: number }>> = { above: [], below: [] };
    for (let k = 0; k < lanes; k++) { boxes.above.push([]); boxes.below.push([]); }
    const placed: Placed[] = [];

    groups.forEach((g, i) => {
        const x0 = Math.min(Math.max(g.x - labelW / 2, 0), env.w - labelW);
        const box: Interval = [x0 - BOX_PAD, x0 + labelW + BOX_PAD];
        const prefer: Array<'above' | 'below'> = i % 2 === 0 ? ['below', 'above'] : ['above', 'below'];
        for (let lane = 1; lane <= lanes; lane++) {
            for (const side of prefer) {
                if (boxes[side][lane - 1].some((iv) => overlaps(iv, box))) continue;
                // A leader already passing through this lane must not cross this box.
                if (leaders[side].some((l) => l.lane > lane && l.x > box[0] && l.x < box[1])) continue;
                // This leader must not cross a box in a nearer lane.
                let clear = true;
                for (let near = 1; near < lane; near++) {
                    if (boxes[side][near - 1].some((iv) => g.x > iv[0] - BOX_PAD / 2 && g.x < iv[1] + BOX_PAD / 2)) { clear = false; break; }
                }
                if (!clear) continue;
                boxes[side][lane - 1].push(box);
                leaders[side].push({ x: g.x, lane });
                placed.push({ g, side, lane, x0, boxes: box });
                return;
            }
        }
    });
    if (placed.length < groups.length) return null;

    const aboveLanes = Math.max(0, ...placed.filter((p) => p.side === 'above').map((p) => p.lane));
    const belowLanes = Math.max(0, ...placed.filter((p) => p.side === 'below').map((p) => p.lane));
    const aboveH = aboveLanes > 0 ? EDGE + aboveLanes * (slot + LANE_GAP) : 0;
    const belowH = belowLanes > 0 ? EDGE + belowLanes * (slot + LANE_GAP) : 0;
    const rMax = R * 1.4;
    const axisY = aboveH + rMax + 0.05;
    const bodyH = axisY + rMax + belowH + 0.05;
    const height = bodyH + legendH;
    if (height > env.maxH + 1e-6) return null;

    const items: LayoutItem[] = [rect(0.04, axisY - AXIS_H / 2, env.w - 0.08, AXIS_H, 'primary')];
    // Leaders first, then labels, then markers on top of the line.
    for (const p of placed) {
        const gh = heights[p.g.n - 1];
        if (p.side === 'above') {
            const slotBottom = axisY - rMax - EDGE - (p.lane - 1) * (slot + LANE_GAP);
            items.push(rect(p.g.x - LEADER_W / 2, slotBottom, LEADER_W, axisY - slotBottom, 'primary'));
            drawLabel(items, p, slotBottom - gh, labelW, pt, dateHs[p.g.n - 1], gh);
        } else {
            const slotTop = axisY + rMax + EDGE + (p.lane - 1) * (slot + LANE_GAP);
            items.push(rect(p.g.x - LEADER_W / 2, axisY, LEADER_W, slotTop - axisY, 'primary'));
            drawLabel(items, p, slotTop, labelW, pt, dateHs[p.g.n - 1], gh);
        }
    }
    for (const g of groups) {
        const mk = markerOf(g);
        items.push({ k: 'shape', shape: mk.shape, x: g.x - mk.r, y: axisY - mk.r, w: mk.r * 2, h: mk.r * 2, color: mk.color });
        if (g.ms.some((m) => m.invalid)) items.push(unverifiedMark(g.x, axisY, mk.r));
    }
    if (legendH > 0) drawLegend(items, legend, bodyH + 0.1, pt);
    return { mode: 'axis', w: env.w, height, items };
}

function drawLabel(items: LayoutItem[], p: Placed, y: number, labelW: number, pt: number, dateH: number, gh: number): void {
    items.push(textItem(p.x0, y, labelW, dateH, [p.g.when], pt, { bold: true, color: 'primary' }));
    items.push(textItem(p.x0, y + dateH, labelW, Math.max(0.05, gh - dateH), p.g.ms.map((m) => m.label), pt));
}

const LEGEND_X0 = 0.04;
const LEGEND_MARK_W = R * 2.8 + 0.06;   // the marker and the air before its word
const LEGEND_ENTRY_GAP = 0.25;
const LEGEND_ROW_GAP = 0.06;

interface LegendEntry { status: TimelineStatus; word: string; x: number; row: number; wordW: number }
interface LegendLayout { entries: LegendEntry[]; rows: number; height: number }

/**
 * The legend's geometry inside width `w`: entries left to right, wrapping to a new row when the
 * next one would pass `w`. `height` includes the gap above it (0 with no statuses). Null when one
 * entry alone is wider than the rectangle, so the caller never draws outside it (audit M17).
 * A legend that fits on one row has exactly the old geometry.
 */
function layoutLegend(statuses: readonly TimelineStatus[], w: number, pt: number): LegendLayout | null {
    if (statuses.length === 0) return { entries: [], rows: 0, height: 0 };
    const entries: LegendEntry[] = [];
    let x = LEGEND_X0;
    let row = 0;
    for (const s of statuses) {
        const word = timelineStatusWord(s);
        const wordW = word.length * (pt * 0.62) / 72 + 0.1;
        const extent = LEGEND_MARK_W + wordW;
        if (LEGEND_X0 + extent > w + 1e-6) return null;
        if (x > LEGEND_X0 && x + extent > w + 1e-6) { row++; x = LEGEND_X0; }
        entries.push({ status: s, word, x, row, wordW });
        x += extent + LEGEND_ENTRY_GAP;
    }
    const rows = row + 1;
    return { entries, rows, height: rows * lineH(pt) + (rows - 1) * LEGEND_ROW_GAP + 0.15 };
}

/** The legend under the axis: each status's marker followed by its fixed word, in the rows `layoutLegend` measured. */
function drawLegend(items: LayoutItem[], legend: LegendLayout, y0: number, pt: number): void {
    const h = lineH(pt);
    for (const e of legend.entries) {
        const y = y0 + e.row * (h + LEGEND_ROW_GAP);
        const mk = statusMarker(e.status);
        items.push({ k: 'shape', shape: mk.shape, x: e.x + R * 1.4 - mk.r, y: y + h / 2 - mk.r, w: mk.r * 2, h: mk.r * 2, color: mk.color });
        items.push(textItem(e.x + LEGEND_MARK_W, y, e.wordW, h, [e.word], pt, { align: 'left', valign: 'middle' }));
    }
}

// ── 2. Label column: numbered markers, labels listed beside the axis ─────────

function layoutColumn(b: TimelineBlock, env: TimelineEnv): TimelineLayout | null {
    const pt = env.fonts.small;
    const dia = Math.max(0.3, lineH(pt) * 1.15);
    const axisW = Math.max(2.0, env.w * 0.45);
    const gap = 0.3;
    const colW = env.w - axisW - gap;
    if (colW < 1.4) return null;
    const groups = groupMilestones(b, axisW - dia, dia / 2);
    // Numbered markers must not overlap each other on the (true) scale.
    for (let i = 1; i < groups.length; i++) if (groups[i].x - groups[i - 1].x < dia + 0.04) return null;

    // Status is its own word in its own box at the row's right; the label never carries it.
    const anyStatus = b.milestones.some((m) => m.status);
    const statusW = anyStatus ? Math.max(...STATUS_ORDER.map((st) => timelineStatusWord(st).length)) * (pt * 0.62) / 72 + 0.1 : 0;
    const labelW = colW - (anyStatus ? statusW + 0.1 : 0);
    // The labels need a real column of their own beside the status words; otherwise this mode does not fit.
    if (labelW < 1.0) return null;
    const rows: Array<{ n: number; text: string; status?: TimelineStatus }> = [];
    for (const g of groups) for (const m of g.ms) rows.push({ n: g.n, text: `${g.n}. ${g.when} — ${m.label}`, ...(m.status ? { status: m.status } : {}) });
    const rowHs = rows.map((r) => textH(r.text, labelW, pt) + 0.06);
    const colH = rowHs.reduce((a, c) => a + c, 0);
    const bodyH = Math.max(colH, dia + 0.2);
    const height = bodyH;
    if (height > env.maxH + 1e-6) return null;

    const axisY = bodyH / 2;
    const items: LayoutItem[] = [rect(0.04, axisY - AXIS_H / 2, axisW - 0.08, AXIS_H, 'primary')];
    for (const g of groups) {
        const mk = markerOf(g);
        // A numbered disc (white digits need a filled disc); an unverified group keeps its small diamond mark.
        items.push({ k: 'shape', shape: 'circle', x: g.x - dia / 2, y: axisY - dia / 2, w: dia, h: dia, color: mk.color });
        items.push(textItem(g.x - dia / 2, axisY - dia / 2, dia, dia, [String(g.n)], pt, { bold: true, color: 'white', valign: 'middle' }));
        if (g.ms.some((m) => m.invalid)) items.push(unverifiedMark(g.x, axisY, dia / 2));
    }
    let y = (bodyH - colH) / 2;
    rows.forEach((r, i) => {
        items.push(textItem(axisW + gap, y, labelW, rowHs[i], [r.text], pt, { align: 'left' }));
        if (r.status) items.push(textItem(env.w - statusW, y, statusW, rowHs[i], [timelineStatusWord(r.status)], pt, { align: 'left', bold: true, color: 'primary' }));
        y += rowHs[i];
    });
    return { mode: 'column', w: env.w, height, items };
}
