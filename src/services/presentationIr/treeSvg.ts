/**
 * Tree layout (plan §7.1, owner decision O1): ONE pure geometry module both renderers draw from.
 * A validated `TreeBlock` becomes a flat list of drawing items in the `patternLayout` vocabulary
 * (rectangles, text boxes, preset shapes, and `line` connectors), in INCHES relative to the block's
 * own origin: root on the left, one column per level, parents centred on their children, orthogonal
 * elbow connectors. `irToHtml` paints the items as absolutely positioned elements (connectors as an
 * inline SVG polyline), `irToPptx` as NATIVE, editable PowerPoint shapes, text boxes and line
 * shapes. There is no picture and no second layout: the preview and the export show the same tree.
 *
 * (The file keeps its historical name, `treeSvg`, because the designer imports `treeFits` from it;
 * it no longer draws an SVG string.)
 *
 * Modes, in order, never a silent loss:
 *   1. labelled: every label in its own box, at most three lines at the role font;
 *   2. numbered: when a label is too dense, the nodes become numbered discs and the labels are
 *      listed in a column beside the tree (a notice says so);
 *   3. null: the caller shows the indented list of every node (lossless), with a notice.
 *
 * Pure module: no Obsidian, no DOM.
 */

import { treeChildren, type TreeBlock } from './treeBlocks';
import { resolveTheme } from '../export/exportTheme';
import { type LayoutItem, type LayoutLine, type PatternEnv } from './patternLayout';
import { exhibitEnv } from './exhibitEnv';
import { assertDisplayItems, registerInternalText } from './displayText';

/** Fixed English notes about how a tree was drawn: notices for the deck's checks, never slide text. */
export const TREE_NOTES = {
    numbered: 'Tree labels are too long for their boxes: the nodes are numbered and the labels listed beside them.',
    noRoom: 'Tree shown as an indented list: it does not fit the slide even with numbered nodes.',
} as const;
registerInternalText('tree', Object.values(TREE_NOTES));

export interface TreeLayout {
    mode: 'labelled' | 'numbered';
    w: number;
    height: number;
    items: LayoutItem[];
}

const LEVEL_GAP = 0.45;
const V_GAP = 0.14;
const PAD = 0.1;
/** The least horizontal space between two levels that still leaves a visible connector. */
const MIN_LEVEL_GAP = 0.12;
const MAX_NODE_W = 2.8;
const MAX_LINES = 3;
const CHAR_EM = 0.55;
const LINE_H = 1.25;
const RADIUS = 12 / 144;
const STROKE_PT = 1.5;

/** Greedy word wrap by an average character width; a word longer than a line is split. */
export function wrapLabel(label: string, widthIn: number, pt: number): string[] {
    const per = Math.max(4, Math.floor(widthIn / ((pt * CHAR_EM) / 72)));
    const lines: string[] = [];
    let cur = '';
    for (const word of label.split(/\s+/).filter(Boolean)) {
        let w = word;
        while (w.length > per) {
            if (cur) { lines.push(cur); cur = ''; }
            lines.push(w.slice(0, per));
            w = w.slice(per);
        }
        if (!cur) cur = w;
        else if (cur.length + 1 + w.length <= per) cur += ` ${w}`;
        else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    return lines.length > 0 ? lines : [''];
}

/** An orthogonal polyline without repeated or collinear interior points (a straight edge is one segment). */
export function simplifyPolyline(points: ReadonlyArray<[number, number]>): Array<[number, number]> {
    const eq = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;
    const out: Array<[number, number]> = [];
    for (const p of points) {
        const last = out[out.length - 1];
        if (last && eq(last[0], p[0]) && eq(last[1], p[1])) continue;
        if (out.length >= 2) {
            const a = out[out.length - 2]; const b = out[out.length - 1];
            if ((eq(a[0], b[0]) && eq(b[0], p[0])) || (eq(a[1], b[1]) && eq(b[1], p[1]))) { out[out.length - 1] = [p[0], p[1]]; continue; }
        }
        out.push([p[0], p[1]]);
    }
    return out;
}

interface Placed { id: string; label: string; depth: number; leafSlot: number; y: number; n: number }

/** The tree's drawing items, or null when it does not fit the rectangle even with numbered nodes. */
export function layoutTree(tree: TreeBlock, env: PatternEnv): TreeLayout | null {
    const lay = layoutTreeItems(tree, env);
    if (lay) assertDisplayItems(lay.items);
    return lay;
}

function layoutTreeItems(tree: TreeBlock, env: PatternEnv): TreeLayout | null {
    const { root, kids } = treeChildren(tree);
    const byId = new Map(tree.nodes.map((n) => [n.id, n]));
    const placed = new Map<string, Placed>();
    let slot = 0;
    let n = 0;
    const walk = (id: string, depth: number): void => {
        const p: Placed = { id, label: (byId.get(id) as { label: string }).label, depth, leafSlot: -1, y: 0, n: ++n };
        placed.set(id, p);
        const ks = kids.get(id) ?? [];
        if (ks.length === 0) { p.leafSlot = slot++; return; }
        for (const k of ks) walk(k, depth + 1);
    };
    walk(root, 0);
    const levels = Math.max(...[...placed.values()].map((p) => p.depth)) + 1;
    const pt = env.fonts.small;
    const lineH = (pt * LINE_H) / 72;

    // Labelled nodes first; numbered nodes with a label column when a label is too dense.
    return layout(false) ?? layout(true);

    function layout(numbered: boolean): TreeLayout | null {
        const colW = numbered ? Math.max(1.6, env.w * 0.36) : 0;
        const treeW = env.w - (numbered ? colW + LEVEL_GAP : 0);
        const disc = Math.max(0.34, lineH * 1.2);
        const nodeW = numbered ? disc : Math.min(MAX_NODE_W, (treeW - (levels - 1) * LEVEL_GAP) / levels);
        if (nodeW < (numbered ? disc : 1.0)) return null;
        // Horizontal fit (both modes): every level's column plus the gaps between them must sit inside the tree area.
        if (treeW - 2 * PAD - levels * nodeW < (levels - 1) * MIN_LEVEL_GAP - 1e-9) return null;
        let nodeLines = 1;
        const wrapped = new Map<string, string[]>();
        if (!numbered) {
            for (const p of placed.values()) {
                const ls = wrapLabel(p.label, nodeW - 0.2, pt);
                if (ls.length > MAX_LINES) return null;     // dense: retry numbered
                wrapped.set(p.id, ls);
                nodeLines = Math.max(nodeLines, ls.length);
            }
        }
        const nodeH = numbered ? disc : nodeLines * lineH + 0.2;
        const leaves = slot;
        const bodyH = leaves * nodeH + (leaves - 1) * V_GAP + 2 * PAD;
        // Label column rows (numbered mode).
        const rows = numbered ? [...placed.values()].map((p) => ({ p, lines: wrapLabel(`${p.n}. ${p.label}`, colW - 0.1, pt) })) : [];
        const rowH = (r: { lines: string[] }): number => r.lines.length * lineH + 0.08;
        const colH = rows.reduce((a, r) => a + rowH(r), 0) + 2 * PAD;
        const height = Math.max(bodyH, colH);
        if (height > env.maxH + 1e-6) return null;

        // Positions: leaves on the slot grid, parents midway between their first and last child.
        const slotY = (s: number): number => PAD + (height - bodyH) / 2 + s * (nodeH + V_GAP);
        const centre = (id: string): number => {
            const p = placed.get(id) as Placed;
            const ks = kids.get(id) ?? [];
            if (ks.length === 0) p.y = slotY(p.leafSlot);
            else {
                const tops = ks.map((k) => centre(k));
                p.y = (tops[0] + tops[tops.length - 1]) / 2;
            }
            return p.y;
        };
        centre(root);
        const x = (depth: number): number => PAD + depth * (nodeW + (treeW - 2 * PAD - levels * nodeW) / Math.max(1, levels - 1));
        const items: LayoutItem[] = [];
        // Connectors first, under the nodes.
        for (const p of placed.values()) {
            for (const k of kids.get(p.id) ?? []) {
                const ch = placed.get(k) as Placed;
                const x1 = x(p.depth) + nodeW; const y1 = p.y + nodeH / 2;
                const x2 = x(ch.depth); const y2 = ch.y + nodeH / 2;
                const xm = (x1 + x2) / 2;
                const line: LayoutLine = { k: 'line', points: simplifyPolyline([[x1, y1], [xm, y1], [xm, y2], [x2, y2]]), color: 'body', lineW: STROKE_PT };
                items.push(line);
            }
        }
        for (const p of placed.values()) {
            const role = p.depth === 0 ? 'root' : (kids.get(p.id)?.length ?? 0) > 0 ? 'branch' : 'leaf';
            const px = x(p.depth); const py = p.y;
            const ink = role === 'root' ? 'white' : 'body';
            if (numbered) {
                items.push({ k: 'shape', shape: role === 'root' ? 'circle' : 'ring', x: px, y: py, w: nodeW, h: nodeH, color: role === 'leaf' ? 'body' : 'primary' });
                items.push({ k: 'text', x: px, y: py, w: nodeW, h: nodeH, lines: [String(p.n)], pt, bold: true, color: ink, align: 'center', valign: 'middle' });
            } else {
                items.push({ k: 'rect', x: px, y: py, w: nodeW, h: nodeH, fill: role === 'root' ? 'primary' : 'white', line: role === 'leaf' ? 'body' : 'primary', lineW: STROKE_PT, radius: RADIUS });
                items.push({ k: 'text', x: px + 0.05, y: py, w: nodeW - 0.1, h: nodeH, lines: wrapped.get(p.id) as string[], pt, bold: role !== 'leaf', color: ink, align: 'center', valign: 'middle' });
            }
        }
        if (numbered) {
            let y = (height - colH) / 2 + PAD;
            for (const r of rows) {
                items.push({ k: 'text', x: treeW + LEVEL_GAP, y, w: colW, h: rowH(r) - 0.04, lines: r.lines, pt, color: 'body', align: 'left', valign: 'top' });
                y += rowH(r);
            }
        }
        return { mode: numbered ? 'numbered' : 'labelled', w: env.w, height, items };
    }
}

/** The reference environment a designed tree must fit: the full-width exhibit rectangle of the default theme. */
const FIT_ENV: PatternEnv = exhibitEnv(resolveTheme('navy-gold', '', '', 'Calibri', 16), 'full');

/**
 * True when the tree draws whole with every label in its own box (no numbered discs, no list) at the
 * reference size, the same rectangle both renderers lay a full-width tree out in. The designer offers
 * a tree only when this holds; it never shrinks one to fit.
 */
export function treeFits(tree: TreeBlock): boolean {
    const d = layoutTree(tree, FIT_ENV);
    return d !== null && d.mode === 'labelled';
}
