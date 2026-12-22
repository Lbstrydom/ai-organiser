import { describe, it, expect } from 'vitest';
import { normaliseTreeBlock, treeListBlocks, treeTexts, indentedLine, MAX_TREE_NODES, type TreeBlock } from '../src/services/presentationIr/treeBlocks';
import { layoutTree, simplifyPolyline, treeFits, wrapLabel, TREE_NOTES } from '../src/services/presentationIr/treeSvg';
import type { LayoutItem, PatternEnv } from '../src/services/presentationIr/patternLayout';
import { DisplayTextLeak } from '../src/services/presentationIr/displayText';
import { validateDeckIr, type SlideDeckIr } from '../src/services/presentationIr/slideIr';

const n = (id: string, label = `Node ${id}`, role = 'leaf') => ({ id, label, role });
const e = (from: string, to: string, kind = 'decomposes') => ({ from, to, kind });
const tree = (nodes: unknown[], edges: unknown[], type = 'issue') => ({ kind: 'tree', type, nodes, edges });
const deckOf = (block: unknown): unknown => ({ schemaVersion: 2, slides: [{ id: 's1', type: 'content', title: 'T', blocks: [block] }] });

const GOOD = tree(
    [n('r', 'Margin gap', 'root'), n('a', 'Price'), n('b', 'Volume'), n('c', 'Mix'), n('a1', 'List price'), n('a2', 'Discounts')],
    [e('r', 'a'), e('r', 'b'), e('r', 'c'), e('a', 'a1'), e('a', 'a2')],
);

function listText(blocks: Array<Record<string, unknown>>): string[] {
    return blocks.flatMap((b) => (b.kind === 'bullets' ? (b.items as string[]) : (b.rows as string[][]).map((r) => r[0])));
}

describe('tree validation (degrade to an indented list, losslessly)', () => {
    it('a valid tree is kept; roles are recomputed from the structure', () => {
        const r = normaliseTreeBlock(GOOD);
        expect(r.tree).not.toBeNull();
        expect(r.tree?.nodes.map((x) => x.role)).toEqual(['root', 'branch', 'leaf', 'leaf', 'leaf', 'leaf']);
        expect(treeTexts(r.tree as TreeBlock)).toContain('Discounts');
    });

    it('an org tree reads reports-to from the report up to the manager', () => {
        const org = tree([n('ceo', 'Chief'), n('vp', 'VP Ops'), n('mgr', 'Manager')], [e('vp', 'ceo', 'reports-to'), e('mgr', 'vp', 'reports-to')], 'org');
        const r = normaliseTreeBlock(org);
        expect(r.tree?.nodes.find((x) => x.id === 'ceo')?.role).toBe('root');
        expect(r.tree?.nodes.find((x) => x.id === 'mgr')?.role).toBe('leaf');
    });

    it('a missing edge kind takes the default of the tree type', () => {
        const r = normaliseTreeBlock(tree([n('r'), n('a')], [{ from: 'r', to: 'a' }], 'workstream'));
        expect(r.tree?.edges[0].kind).toBe('contains');
    });

    const cases: Array<[string, unknown, RegExp]> = [
        ['a cycle', tree([n('r'), n('a'), n('b')], [e('r', 'a'), e('a', 'b'), e('b', 'a')]), /two parents|cycle|detached/],
        ['a pure cycle (no root)', tree([n('a'), n('b'), n('c')], [e('a', 'b'), e('b', 'c'), e('c', 'a')]), /no root/],
        ['a self loop', tree([n('a'), n('b')], [e('a', 'a'), e('a', 'b')]), /own parent/],
        ['two roots', tree([n('a'), n('b'), n('c')], [e('a', 'b')]), /more than one root/],
        ['depth 4', tree([n('a'), n('b'), n('c'), n('d'), n('e')], [e('a', 'b'), e('b', 'c'), e('c', 'd'), e('d', 'e')]), /deeper/],
        ['two parents', tree([n('a'), n('b'), n('c')], [e('a', 'c'), e('b', 'c')]), /two parents/],
        ['an edge to an unknown node', tree([n('a'), n('b')], [e('a', 'b'), e('a', 'ghost')]), /unknown node/],
        ['a duplicate id', tree([n('a'), n('a'), n('b')], [e('a', 'b')]), /duplicate/],
        ['a single node', tree([n('a')], []), /at least two/],
    ];
    for (const [name, raw, why] of cases) {
        it(`${name}: shown as an indented list holding every node, never rejected`, () => {
            const r = normaliseTreeBlock(raw);
            expect(r.tree).toBeNull();
            expect(r.warnings.join()).toMatch(why);
            const labels = ((raw as { nodes: Array<{ label: string }> }).nodes).map((x) => x.label);
            const shown = listText(r.fallback as unknown as Array<Record<string, unknown>>).map((l) => l.replace(/^[\u00A0↳ ]+/, ''));
            for (const l of labels) expect(shown, l).toContain(l);
            expect(shown).toHaveLength(labels.length);
        });
    }

    it('16 nodes (over capacity) fall back to the list, all 16 shown, in a one-column table past 12 lines', () => {
        const nodes = [n('r', 'Root'), ...Array.from({ length: 15 }, (_, i) => n(`k${i}`, `Leaf ${i + 1}`))];
        const raw = tree(nodes, nodes.slice(1).map((x) => e('r', x.id)));
        const r = normaliseTreeBlock(raw);
        expect(r.tree).toBeNull();
        expect(r.warnings.join()).toMatch(/more than 15/);
        const blocks = r.fallback as unknown as Array<Record<string, unknown>>;
        expect(blocks[0].kind).toBe('table');
        expect(listText(blocks)).toHaveLength(16);
        expect(MAX_TREE_NODES).toBe(15);
    });

    it('exactly 15 nodes in 3 levels is accepted', () => {
        const nodes = [n('r', 'Root'), ...Array.from({ length: 14 }, (_, i) => n(`k${i}`, `K${i}`))];
        const edges = nodes.slice(1).map((x, i) => e(i < 4 ? 'r' : `k${i % 4}`, x.id));
        expect(normaliseTreeBlock(tree(nodes, edges)).tree).not.toBeNull();
    });

    it('the list indents by depth with non-breaking spaces and keeps the hierarchy order', () => {
        const lines = listText(treeListBlocks(GOOD.nodes as Array<{ id: string; label: string }>, GOOD.edges as never) as unknown as Array<Record<string, unknown>>);
        expect(lines[0]).toBe('Margin gap');
        expect(lines[1]).toBe(indentedLine('Price', 1));
        expect(lines[2]).toBe(indentedLine('List price', 2));
        expect(lines[1].startsWith('\u00A0')).toBe(true);
    });

    it('garbage never throws', () => {
        for (const raw of [null, 1, 'x', {}, { kind: 'tree', nodes: 'no', edges: 7 }, tree([n('a', ''), n('b')], [])]) expect(() => normaliseTreeBlock(raw)).not.toThrow();
    });
});

describe('tree through validateDeckIr (policy gate)', () => {
    it('member on: a valid tree is kept as a tree; an invalid one degrades; neither rejects the deck', () => {
        const ok = validateDeckIr(deckOf(GOOD), { policy: { timeline: false, tree: true } });
        expect(ok.ok && (ok.value.slides[0].blocks[0] as { kind: string }).kind).toBe('tree');
        const bad = validateDeckIr(deckOf(tree([n('a'), n('b'), n('c')], [e('a', 'b'), e('b', 'c'), e('c', 'a')])), { policy: { timeline: false, tree: true } });
        expect(bad.ok && (bad.value.slides[0].blocks[0] as { kind: string }).kind).toBe('bullets');
    });
    it('member off, or a null policy: the same tree is an indented list of every node', () => {
        for (const opts of [{ policy: null }, { policy: { timeline: true, tree: false } }]) {
            const r = validateDeckIr(deckOf(GOOD), opts) as { ok: true; value: SlideDeckIr };
            const b = r.value.slides[0].blocks[0] as unknown as { kind: string; items: string[] };
            expect(b.kind).toBe('bullets');
            expect(b.items).toHaveLength(6);
        }
    });
    it('a tree inside a two-column block is handled too', () => {
        const d = { schemaVersion: 2, slides: [{ id: 's', type: 'content', blocks: [{ kind: 'two-column', left: [GOOD], right: [{ kind: 'paragraph', text: 'x' }] }] }] };
        const r = validateDeckIr(d, { policy: { timeline: false, tree: true } });
        expect(r.ok).toBe(true);
        const left = r.ok ? (r.value.slides[0].blocks[0] as unknown as { left: Array<{ kind: string }> }).left : [];
        expect(left[0].kind).toBe('tree');
    });
});

// Changed with the structural fix: the tree is no longer an SVG picture but flat layout items
// (boxes, text, line connectors) both renderers paint, so these tests read the items, not an SVG string.
describe('tree layout (shared items, node+edge vocabulary behind it)', () => {
    const env = (o: Partial<PatternEnv> = {}): PatternEnv => ({ w: 11.8, maxH: 5.2, fonts: { body: 14, sub: 16, small: 11, table: 12 }, ...o });
    const T = normaliseTreeBlock(GOOD).tree as TreeBlock;
    const texts = (items: LayoutItem[]): string[] => items.flatMap((i) => (i.k === 'text' ? i.lines : []));
    const inside = (it: LayoutItem, w: number, h: number): boolean => {
        if (it.k === 'line') return it.points.every(([x, y]) => x >= -1e-9 && x <= w + 1e-9 && y >= -1e-9 && y <= h + 1e-9);
        if (it.k === 'table') return true;
        return it.x >= -1e-9 && it.x + it.w <= w + 1e-9 && it.y >= -1e-9 && it.y + it.h <= h + 1e-9;
    };

    it('lays out every label in its own box, one orthogonal connector per edge, inside the rectangle', () => {
        const d = layoutTree(T, env());
        expect(d?.mode).toBe('labelled');
        const items = (d as { items: LayoutItem[] }).items;
        for (const node of T.nodes) expect(texts(items).join(' ')).toContain(node.label);
        const lines = items.filter((i) => i.k === 'line');
        expect(lines).toHaveLength(T.edges.length);
        for (const l of lines) if (l.k === 'line') for (let i = 1; i < l.points.length; i++) {
            const [a, b] = [l.points[i - 1], l.points[i]];
            expect(a[0] === b[0] || a[1] === b[1]).toBe(true);
        }
        expect(items.filter((i) => i.k === 'rect')).toHaveLength(T.nodes.length);
        expect((d as { height: number }).height).toBeLessThanOrEqual(5.2);
        for (const it of items) expect(inside(it, 11.8, (d as { height: number }).height), JSON.stringify(it)).toBe(true);
    });

    it('is deterministic', () => {
        expect(JSON.stringify(layoutTree(T, env()))).toBe(JSON.stringify(layoutTree(T, env())));
    });

    it('keeps label text as data (escaping is the painter\'s job)', () => {
        const t = normaliseTreeBlock(tree([n('r', 'R&D <b>"x"'), n('a', "A'B")], [e('r', 'a')])).tree as TreeBlock;
        expect(texts(layoutTree(t, env())?.items ?? [])).toContain('R&D <b>"x"');
    });

    it('dense labels become numbered nodes with a label column beside the tree', () => {
        const long = 'A very long node label that cannot fit a box of three lines at the node font size at all really';
        const t = normaliseTreeBlock(tree([n('r', long), n('a', long + ' two'), n('b', long + ' three')], [e('r', 'a'), e('r', 'b')])).tree as TreeBlock;
        const d = layoutTree(t, env({ w: 8 }));
        expect(d?.mode).toBe('numbered');
        const all = texts(d?.items ?? []).join(' ');
        expect(all).toContain('1. ');
        expect(all).toContain('three');
        expect(treeFits(t)).toBe(false);
    });

    it('does not fit the rectangle -> null (the caller shows the indented list)', () => {
        const nodes = [n('r', 'Root'), ...Array.from({ length: 12 }, (_, i) => n(`k${i}`, `Leaf ${i}`))];
        const t = normaliseTreeBlock(tree(nodes, nodes.slice(1).map((x) => e('r', x.id)))).tree as TreeBlock;
        expect(layoutTree(t, env({ maxH: 1.5 }))).toBeNull();
    });

    it('treeFits: true iff the tree lays out labelled at the reference rectangle', () => {
        expect(treeFits(T)).toBe(true);
    });

    it('simplifyPolyline drops repeated and collinear points (a level edge is one segment)', () => {
        expect(simplifyPolyline([[0, 1], [0.5, 1], [0.5, 1], [1, 1]])).toEqual([[0, 1], [1, 1]]);
        expect(simplifyPolyline([[0, 0], [1, 0], [1, 2], [2, 2]])).toEqual([[0, 0], [1, 0], [1, 2], [2, 2]]);
    });

    it('a forced leak of an internal note into a label is rejected by the display-text guard', () => {
        const t = normaliseTreeBlock(tree([n('r', 'Root'), n('a', `Costs. ${TREE_NOTES.noRoom}`)], [e('r', 'a')])).tree as TreeBlock;
        expect(() => layoutTree(t, env())).toThrow(DisplayTextLeak);
    });

    it('wrapLabel splits words and over-long words', () => {
        expect(wrapLabel('aa bb cc', 0.5, 11).length).toBeGreaterThan(1);
        expect(wrapLabel('x'.repeat(100), 1, 11).length).toBeGreaterThan(2);
        expect(wrapLabel('', 1, 11)).toEqual(['']);
    });
});
