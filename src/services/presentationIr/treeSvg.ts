/**
 * Tree drawing (plan §7.1, owner decision O1): a deterministic layered SVG of a validated
 * `TreeBlock`, root on the left, one column per level, parents centred on their children, elbow
 * connectors. A picture first: the HTML preview embeds the SVG, the PPTX export places it as an
 * image labelled "(not editable)". The layout sits behind the node+edge vocabulary of
 * `treeBlocks.ts`, so a Mermaid, elkjs or native-shape engine can replace it later.
 *
 * Why not Mermaid now: Mermaid renders asynchronously and needs a DOM, while both IR renderers are
 * synchronous string/shape builders; a self-contained layered layout keeps them pure and the output
 * byte-stable. Everything drawn comes from the tree's own labels (escaped); no script, no href.
 *
 * Dense labels: when a node's label cannot sit in its box at the role font in at most three lines,
 * the nodes become numbered discs and the labels are listed in a column beside the tree.
 * When even that does not fit the rectangle the caller shows the indented list (lossless).
 *
 * Pure module: no Obsidian, no DOM.
 */

import { treeChildren, type TreeBlock } from './treeBlocks';

export const TREE_WORDS = {
    notEditable: 'not editable',
    picture: 'Tree diagram',
} as const;

export interface TreeColors {
    primary: string;   // '#RRGGBB'
    accent: string;
    body: string;
    line: string;
    white: string;
}

export interface TreeSvgEnv {
    /** Width and maximum height of the rectangle (inches). */
    w: number;
    maxH: number;
    /** Node text size (pt), already clamped to the brand floor. */
    pt: number;
    /** CSS font stack, already sanitised and single-quoted (`'Inter', sans-serif`). */
    fontFamily: string;
    colors: TreeColors;
}

export interface TreeDrawing {
    svg: string;
    /** Size in inches. */
    w: number;
    h: number;
    numbered: boolean;
    /** Text alternative: the outline, in reading order. */
    alt: string;
}

const U = 144;                  // SVG units per inch (the HTML canvas density)
const COL_GAP = 0.45;
const V_GAP = 0.14;
const PAD = 0.1;
/** The least horizontal space between two levels that still leaves a visible connector. */
const MIN_LEVEL_GAP = 0.12;
const MAX_NODE_W = 2.8;
const MAX_LINES = 3;
const CHAR_EM = 0.55;
const LINE_H = 1.25;

const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const r2 = (n: number): string => (Math.round(n * 100) / 100).toString();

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

interface Placed { id: string; label: string; depth: number; leafSlot: number; y: number; n: number }

/** Outline text in reading order: the text alternative of the picture. */
export function treeAlt(tree: TreeBlock): string {
    const { root, kids } = treeChildren(tree);
    const byId = new Map(tree.nodes.map((n) => [n.id, n]));
    const parts: string[] = [];
    const visit = (id: string, depth: number): void => {
        parts.push(`${depth === 0 ? '' : `${'>'.repeat(depth)} `}${(byId.get(id) as { label: string }).label}`);
        for (const k of kids.get(id) ?? []) visit(k, depth + 1);
    };
    visit(root, 0);
    return `${TREE_WORDS.picture}: ${parts.join('; ')}`;
}

/** The tree as an SVG picture, or null when it does not fit the rectangle at the role font. */
export function drawTree(tree: TreeBlock, env: TreeSvgEnv): TreeDrawing | null {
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
    const lineH = (env.pt * LINE_H) / 72;

    // Try labelled nodes first; numbered nodes with a label column when a label is too dense.
    const labelled = layout(false);
    return labelled ?? layout(true);

    function layout(numbered: boolean): TreeDrawing | null {
        const colW = numbered ? Math.max(1.6, env.w * 0.36) : 0;
        const treeW = env.w - (numbered ? colW + COL_GAP : 0);
        const disc = Math.max(0.34, lineH * 1.2);
        const nodeW = numbered ? disc : Math.min(MAX_NODE_W, (treeW - (levels - 1) * COL_GAP) / levels);
        if (nodeW < (numbered ? disc : 1.0)) return null;
        // Horizontal fit (both modes): every level's column plus the gaps between them must sit inside the tree area.
        if (treeW - 2 * PAD - levels * nodeW < (levels - 1) * MIN_LEVEL_GAP - 1e-9) return null;
        let nodeLines = 1;
        const wrapped = new Map<string, string[]>();
        if (!numbered) {
            for (const p of placed.values()) {
                const ls = wrapLabel(p.label, nodeW - 0.2, env.pt);
                if (ls.length > MAX_LINES) return null;     // dense: caller retries numbered
                wrapped.set(p.id, ls);
                nodeLines = Math.max(nodeLines, ls.length);
            }
        }
        const nodeH = numbered ? disc : nodeLines * lineH + 0.2;
        const leaves = slot;
        const bodyH = leaves * nodeH + (leaves - 1) * V_GAP + 2 * PAD;
        // Label column rows (numbered mode).
        const rows = numbered ? [...placed.values()].map((p) => ({ p, lines: wrapLabel(`${p.n}. ${p.label}`, colW - 0.1, env.pt) })) : [];
        const colH = rows.reduce((a, r) => a + r.lines.length * lineH + 0.08, 0) + 2 * PAD;
        const height = Math.max(bodyH, colH);
        if (height > env.maxH + 1e-6) return null;

        // Positions: leaves on the slot grid, parents at the centre of their first and last child.
        const slotY = (s: number): number => PAD + (height - bodyH) / 2 + s * (nodeH + V_GAP);
        const centre = (id: string): number => {
            const p = placed.get(id) as Placed;
            const ks = kids.get(id) ?? [];
            if (ks.length === 0) p.y = slotY(p.leafSlot);
            else {
                // Every child subtree is positioned (not only the first and last), then the parent sits between the first and last.
                const tops = ks.map((k) => centre(k));
                p.y = (tops[0] + tops[tops.length - 1]) / 2;
            }
            return p.y;
        };
        // `centre` returns the node's top y; parents sit midway between first and last child tops.
        centre(root);
        const x = (depth: number): number => PAD + depth * (nodeW + (treeW - 2 * PAD - levels * nodeW) / Math.max(1, levels - 1));
        const fam = xml(env.fontFamily);
        const c = env.colors;
        const parts: string[] = [];
        // Connectors first, under the nodes.
        for (const p of placed.values()) {
            for (const k of kids.get(p.id) ?? []) {
                const ch = placed.get(k) as Placed;
                const x1 = (x(p.depth) + nodeW) * U; const y1 = (p.y + nodeH / 2) * U;
                const x2 = x(ch.depth) * U; const y2 = (ch.y + nodeH / 2) * U;
                const xm = (x1 + x2) / 2;
                parts.push(`<path d="M${r2(x1)} ${r2(y1)} L${r2(xm)} ${r2(y1)} L${r2(xm)} ${r2(y2)} L${r2(x2)} ${r2(y2)}" fill="none" stroke="${c.line}" stroke-width="3"></path>`);
            }
        }
        const fs = r2(env.pt * 2);
        for (const p of placed.values()) {
            const role = p.depth === 0 ? 'root' : (kids.get(p.id)?.length ?? 0) > 0 ? 'branch' : 'leaf';
            const fill = role === 'root' ? c.primary : c.white;
            const stroke = role === 'leaf' ? c.line : c.primary;
            const ink = role === 'root' ? c.white : c.body;
            const px = x(p.depth) * U; const py = p.y * U; const pw = nodeW * U; const ph = nodeH * U;
            if (numbered) {
                parts.push(`<circle cx="${r2(px + pw / 2)}" cy="${r2(py + ph / 2)}" r="${r2(pw / 2)}" fill="${fill}" stroke="${stroke}" stroke-width="3"></circle>`);
                parts.push(`<text x="${r2(px + pw / 2)}" y="${r2(py + ph / 2)}" text-anchor="middle" dominant-baseline="central" font-size="${fs}" font-weight="700" font-family="${fam}" fill="${ink}">${p.n}</text>`);
            } else {
                parts.push(`<rect x="${r2(px)}" y="${r2(py)}" width="${r2(pw)}" height="${r2(ph)}" rx="12" ry="12" fill="${fill}" stroke="${stroke}" stroke-width="3"></rect>`);
                const ls = wrapped.get(p.id) as string[];
                const top = py + ph / 2 - (ls.length * lineH * U) / 2;
                const tspans = ls.map((l, i) => `<tspan x="${r2(px + pw / 2)}" y="${r2(top + (i + 0.5) * lineH * U)}">${xml(l)}</tspan>`).join('');
                parts.push(`<text text-anchor="middle" dominant-baseline="central" font-size="${fs}" font-weight="${role === 'leaf' ? 400 : 700}" font-family="${fam}" fill="${ink}">${tspans}</text>`);
            }
        }
        if (numbered) {
            let y = PAD + (height - colH) / 2 + PAD;
            const cx = (treeW + COL_GAP) * U;
            for (const r of rows) {
                const tspans = r.lines.map((l, i) => `<tspan x="${r2(cx)}" y="${r2((y + (i + 0.5) * lineH) * U)}">${xml(l)}</tspan>`).join('');
                parts.push(`<text text-anchor="start" dominant-baseline="central" font-size="${fs}" font-family="${fam}" fill="${c.body}">${tspans}</text>`);
                y += r.lines.length * lineH + 0.08;
            }
        }
        const W = Math.round(env.w * U); const H = Math.round(height * U);
        const alt = treeAlt(tree);
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><title>${xml(alt)}</title>${parts.join('')}</svg>`;
        return { svg, w: env.w, h: height, numbered, alt };
    }
}

/** The tree palette from an export theme (hex without `#` in, `#RRGGBB` out): one home for both renderers. */
export function treeColors(theme: { primaryColor: string; accentColor: string; bodyColor: string }): TreeColors {
    const h = (x: string): string => `#${x.replace('#', '')}`;
    return { primary: h(theme.primaryColor), accent: h(theme.accentColor), body: h(theme.bodyColor), line: '#8A94A6', white: '#FFFFFF' };
}
