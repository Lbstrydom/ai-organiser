/**
 * Tree block (plan §7.1, owner decision O1): one IR leaf block
 * `{ kind: 'tree', type, nodes, edges }` in the node+edge vocabulary shared with the storyline
 * product's queued diagram plan. The IR accepts it loosely (every field `unknown`); this module
 * owns the strict shape, the validation (one root, depth at most 3, at most 15 nodes, no cycles)
 * and the lossless fallback: an indented list of every node. A tree that fails validation or is
 * over capacity is never rejected and never loses a node.
 *
 * The drawing (`treeSvg.ts`) is one shared layout of native items (boxes, text, line connectors)
 * that both renderers paint, behind this vocabulary so the layout engine can be swapped without
 * touching the schema.
 */

import { z } from 'zod';
import type { LeafBlock } from './slideIr';

export const TREE_TYPES = ['issue', 'org', 'workstream'] as const;
export type TreeType = typeof TREE_TYPES[number];
export const TREE_ROLES = ['root', 'branch', 'leaf'] as const;
export type TreeRole = typeof TREE_ROLES[number];
export const TREE_EDGE_KINDS = ['decomposes', 'reports-to', 'contains'] as const;
export type TreeEdgeKind = typeof TREE_EDGE_KINDS[number];

export const MAX_TREE_NODES = 15;
export const MAX_TREE_DEPTH = 3;
const MAX_TEXT = 2_048;
const MAX_ID = 64;
const MAX_BULLETS = 12;
const MAX_ROWS = 200;
/** Hard cap on nodes (and, scaled, edges) processed: more is reported in a visible note, never a stack or time blow-up. */
export const MAX_PROCESSED_NODES = 5_000;
const MAX_PROCESSED_EDGES = 4 * MAX_PROCESSED_NODES;
/** Visual indentation stops growing here; a deeper node says its level in words. */
const MAX_INDENT_LEVELS = 8;

/** The default edge kind of each tree type, used when an edge's own kind is missing or unknown. */
const DEFAULT_EDGE: Record<TreeType, TreeEdgeKind> = { issue: 'decomposes', org: 'reports-to', workstream: 'contains' };

export interface TreeNode { id: string; label: string; role: TreeRole; itemId?: string }
export interface TreeEdge { from: string; to: string; kind: TreeEdgeKind }
export interface TreeBlock { kind: 'tree'; type: TreeType; nodes: TreeNode[]; edges: TreeEdge[] }

/** The loose IR member: the strict shape is applied by `normaliseTreeBlock`. */
export const LooseTreeBlockSchema = z.object({
    kind: z.literal('tree'),
    type: z.unknown().optional(),
    nodes: z.unknown().optional(),
    edges: z.unknown().optional(),
}).strict();

export interface NormalisedTree {
    /** The validated tree (roles recomputed from structure), or null when it degraded to `fallback`. */
    tree: TreeBlock | null;
    fallback: LeafBlock[];
    warnings: string[];
}

const clip = (s: string): string => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT - 1).trimEnd()}…` : s);

interface Raw { nodes: Array<{ id: string; label: string; itemId?: string }>; edges: TreeEdge[]; type: TreeType; dangling: boolean; duplicate: boolean; omitted: number }

function parseRaw(block: unknown): Raw {
    const o = block && typeof block === 'object' && !Array.isArray(block) ? block as Record<string, unknown> : {};
    const type: TreeType = (TREE_TYPES as readonly unknown[]).includes(o.type) ? o.type as TreeType : 'issue';
    const nodes: Raw['nodes'] = [];
    const ids = new Set<string>();
    const nextSuffix = new Map<string, number>();
    let duplicate = false;
    // The caps count INSPECTED entries (valid or not), so a million null entries cost the cap, not the length (audit r2 M3).
    const rawNodes: unknown[] = Array.isArray(o.nodes) ? o.nodes : [];
    const omitted = Math.max(0, rawNodes.length - MAX_PROCESSED_NODES);
    for (let ni = 0, nEnd = Math.min(rawNodes.length, MAX_PROCESSED_NODES); ni < nEnd; ni++) {
        const r = rawNodes[ni];
        if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
        const n = r as Record<string, unknown>;
        const label = typeof n.label === 'string' ? n.label.trim() : '';
        if (!label) continue;
        let id = typeof n.id === 'string' && n.id.length > 0 && n.id.length <= MAX_ID ? n.id : `n${nodes.length + 1}`;
        if (ids.has(id)) {
            // A repeated id is not a tree; the later node gets its own id so the list keeps every node.
            duplicate = true;
            // The next free suffix per base id only moves forward, so many repeats stay linear.
            let k = nextSuffix.get(id) ?? 2;
            while (ids.has(`${id}~${k}`)) k++;
            nextSuffix.set(id, k + 1);
            id = `${id}~${k}`;
        }
        ids.add(id);
        nodes.push({ id, label: clip(label), ...(typeof n.itemId === 'string' && n.itemId.length > 0 && n.itemId.length <= 80 ? { itemId: n.itemId } : {}) });
    }
    const edges: TreeEdge[] = [];
    let dangling = false;
    const rawEdges: unknown[] = Array.isArray(o.edges) ? o.edges : [];
    if (rawEdges.length > MAX_PROCESSED_EDGES) dangling = true;
    for (let ei = 0, eEnd = Math.min(rawEdges.length, MAX_PROCESSED_EDGES); ei < eEnd; ei++) {
        const r = rawEdges[ei];
        if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
        const e = r as Record<string, unknown>;
        if (typeof e.from !== 'string' || typeof e.to !== 'string') { dangling = true; continue; }
        if (!ids.has(e.from) || !ids.has(e.to)) dangling = true;
        const kind = (TREE_EDGE_KINDS as readonly unknown[]).includes(e.kind) ? e.kind as TreeEdgeKind : DEFAULT_EDGE[type];
        edges.push({ from: e.from, to: e.to, kind });
    }
    return { nodes, edges, type, dangling, duplicate, omitted };
}

/** parent id by child id; `reports-to` runs child → parent, the other kinds parent → child. */
function parentMap(edges: readonly TreeEdge[]): { parent: Map<string, string>; multi: boolean } {
    const parent = new Map<string, string>();
    let multi = false;
    for (const e of edges) {
        const [p, c] = e.kind === 'reports-to' ? [e.to, e.from] : [e.from, e.to];
        if (parent.has(c)) { multi = true; continue; }
        parent.set(c, p);
    }
    return { parent, multi };
}

/** Children by parent, each list built once in node order (linear). */
function childLists(nodes: ReadonlyArray<{ id: string }>, parent: ReadonlyMap<string, string>): Map<string, string[]> {
    const kids = new Map<string, string[]>();
    for (const n of nodes) {
        const p = parent.get(n.id);
        if (p === undefined) continue;
        const list = kids.get(p);
        if (list) list.push(n.id); else kids.set(p, [n.id]);
    }
    return kids;
}

/**
 * The order-preserving list of nodes with their depth, from whatever structure there is (never
 * loses a node). Iterative and linear: a very deep or very wide input cannot overflow the stack.
 */
export function treeOutline(nodes: ReadonlyArray<{ id: string; label: string }>, edges: readonly TreeEdge[]): Array<{ label: string; depth: number }> {
    const ids = new Set(nodes.map((n) => n.id));
    const { parent } = parentMap(edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to));
    const kids = childLists(nodes, parent);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const seen = new Set<string>();
    const out: Array<{ label: string; depth: number }> = [];
    const walk = (start: string): void => {
        const stack: Array<[string, number]> = [[start, 0]];
        while (stack.length > 0) {
            const [id, depth] = stack.pop() as [string, number];
            if (seen.has(id)) continue;
            seen.add(id);
            out.push({ label: (byId.get(id) as { label: string }).label, depth });
            const ks = kids.get(id);
            if (ks) for (let i = ks.length - 1; i >= 0; i--) stack.push([ks[i], depth + 1]);
        }
    };
    for (const n of nodes) if (!parent.has(n.id)) walk(n.id);
    for (const n of nodes) walk(n.id);   // members of a cycle: shown unlinked, never dropped
    return out;
}

const NBSP = '\u00A0';
/** One line of the indented list; the indent is non-breaking spaces so HTML does not collapse it. */
export function indentedLine(label: string, depth: number): string {
    if (depth === 0) return label;
    // Indentation is bounded; a deeper node keeps its level as text instead of ever-growing whitespace.
    if (depth > MAX_INDENT_LEVELS) return `${NBSP.repeat(4 * MAX_INDENT_LEVELS)}↳ (level ${depth}) ${label}`;
    return `${NBSP.repeat(4 * depth)}↳ ${label}`;
}

/** The indented list of every node: bullets up to 12 lines, else a one-column table (200 rows a page). */
export function treeListBlocks(nodes: ReadonlyArray<{ id: string; label: string }>, edges: readonly TreeEdge[], omitted = 0): LeafBlock[] {
    const lines = treeOutline(nodes, edges).map((o) => indentedLine(o.label, o.depth));
    if (omitted > 0) lines.push(`${omitted} more not shown`);
    if (lines.length === 0) return [];
    if (lines.length <= MAX_BULLETS) return [{ kind: 'bullets', items: lines }];
    const out: LeafBlock[] = [];
    for (let i = 0; i < lines.length; i += MAX_ROWS) out.push({ kind: 'table', headers: ['Structure'], rows: lines.slice(i, i + MAX_ROWS).map((l) => [l]) });
    return out;
}

/** Every text a tree carries, in reading order. */
export function treeTexts(t: TreeBlock): string[] {
    return t.nodes.map((n) => n.label);
}

/**
 * The validated tree, or its lossless indented-list fallback. Validation: unique ids, every edge
 * between known nodes, every node with at most one parent, exactly one root from which every node
 * is reachable (so no cycle), depth at most 3, 2 to 15 nodes. Roles are recomputed from structure.
 */
export function normaliseTreeBlock(block: unknown): NormalisedTree {
    const raw = parseRaw(block);
    const warnings: string[] = [];
    const fallback = (why: string): NormalisedTree => {
        warnings.push(`${why}: shown as an indented list`);
        if (raw.omitted > 0) warnings.push(`${raw.omitted} nodes beyond ${MAX_PROCESSED_NODES} were not shown`);
        return { tree: null, fallback: treeListBlocks(raw.nodes, raw.edges, raw.omitted), warnings };
    };
    // Entries past the read cap were never inspected, so a drawn tree would silently miss them (audit r3 H2).
    if (raw.omitted > 0) return fallback(`more than ${MAX_PROCESSED_NODES} node entries`);
    if (raw.nodes.length < 2) return fallback('a tree needs at least two nodes');
    if (raw.nodes.length > MAX_TREE_NODES) return fallback(`more than ${MAX_TREE_NODES} nodes`);
    if (raw.duplicate) return fallback('duplicate node ids');
    if (raw.dangling) return fallback('an edge names an unknown node');
    if (raw.edges.some((e) => e.from === e.to)) return fallback('a node is its own parent (cycle)');

    const { parent, multi } = parentMap(raw.edges);
    if (multi) return fallback('a node has two parents');
    const roots = raw.nodes.filter((n) => !parent.has(n.id));
    if (roots.length !== 1) return fallback(roots.length === 0 ? 'no root (cycle)' : 'more than one root');

    const kids = childLists(raw.nodes, parent);
    const depth = new Map<string, number>();
    const stack: string[] = [roots[0].id];
    depth.set(roots[0].id, 0);
    while (stack.length > 0) {
        const id = stack.pop() as string;
        for (const k of kids.get(id) ?? []) { depth.set(k, (depth.get(id) as number) + 1); stack.push(k); }
    }
    if (depth.size !== raw.nodes.length) return fallback('a cycle or a detached node');
    if (Math.max(...depth.values()) > MAX_TREE_DEPTH) return fallback(`deeper than ${MAX_TREE_DEPTH} levels`);

    const nodes: TreeNode[] = raw.nodes.map((n) => ({
        id: n.id, label: n.label,
        role: n.id === roots[0].id ? 'root' : (kids.get(n.id)?.length ?? 0) > 0 ? 'branch' : 'leaf',
        ...(n.itemId ? { itemId: n.itemId } : {}),
    }));
    const tree: TreeBlock = { kind: 'tree', type: raw.type, nodes, edges: raw.edges };
    return { tree, fallback: treeListBlocks(nodes, raw.edges), warnings };
}

/** The tree's structure as parent/child lists in node order (the shared input of the drawing). */
export function treeChildren(t: TreeBlock): { root: string; kids: Map<string, string[]> } {
    const { parent } = parentMap(t.edges);
    const kids = childLists(t.nodes, parent);
    return { root: (t.nodes.find((n) => n.role === 'root') as TreeNode).id, kids };
}
