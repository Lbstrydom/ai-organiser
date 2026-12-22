import { describe, it, expect } from 'vitest';
import { normaliseTreeBlock, treeListBlocks, treeTexts, indentedLine, MAX_TREE_NODES, type TreeBlock } from '../src/services/presentationIr/treeBlocks';
import { drawTree, treeAlt, treeColors, wrapLabel, type TreeSvgEnv } from '../src/services/presentationIr/treeSvg';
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

describe('tree drawing (SVG picture, node+edge vocabulary behind it)', () => {
    const env = (o: Partial<TreeSvgEnv> = {}): TreeSvgEnv => ({
        w: 11.8, maxH: 5.2, pt: 11, fontFamily: "'Inter', sans-serif",
        colors: treeColors({ primaryColor: '1B2A4A', accentColor: 'C9A227', bodyColor: '333333' }), ...o,
    });
    const T = normaliseTreeBlock(GOOD).tree as TreeBlock;

    it('draws every label, one connector per edge, inside the rectangle; no script or link', () => {
        const d = drawTree(T, env());
        expect(d).not.toBeNull();
        const svg = (d as { svg: string }).svg;
        for (const node of T.nodes) expect(svg).toContain(node.label);
        expect((svg.match(/<path /g) ?? []).length).toBe(T.edges.length);
        expect(svg).not.toMatch(/<script|href|onload|foreignObject/i);
        expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ')).toBe(true);
        expect((d as { h: number }).h).toBeLessThanOrEqual(5.2);
        expect((d as { numbered: boolean }).numbered).toBe(false);
    });

    it('is deterministic', () => {
        expect(drawTree(T, env())?.svg).toBe(drawTree(T, env())?.svg);
    });

    it('escapes label text', () => {
        const t = normaliseTreeBlock(tree([n('r', 'R&D <b>"x"'), n('a', "A'B")], [e('r', 'a')])).tree as TreeBlock;
        const svg = drawTree(t, env())?.svg ?? '';
        expect(svg).toContain('R&amp;D &lt;b&gt;&quot;x&quot;');
        expect(svg).not.toContain('<b>');
    });

    it('dense labels become numbered nodes with a label column beside the tree', () => {
        const long = 'A very long node label that cannot fit a box of three lines at the node font size at all really';
        const t = normaliseTreeBlock(tree([n('r', long), n('a', long + ' two'), n('b', long + ' three')], [e('r', 'a'), e('r', 'b')])).tree as TreeBlock;
        const d = drawTree(t, env({ w: 8 }));
        expect(d?.numbered).toBe(true);
        expect(d?.svg).toContain('1. ');
        expect(d?.svg).toContain('three');
    });

    it('does not fit the rectangle -> null (the caller shows the indented list)', () => {
        const nodes = [n('r', 'Root'), ...Array.from({ length: 12 }, (_, i) => n(`k${i}`, `Leaf ${i}`))];
        const t = normaliseTreeBlock(tree(nodes, nodes.slice(1).map((x) => e('r', x.id)))).tree as TreeBlock;
        expect(drawTree(t, env({ maxH: 1.5 }))).toBeNull();
    });

    it('the text alternative is the outline in reading order', () => {
        expect(treeAlt(T)).toBe('Tree diagram: Margin gap; > Price; >> List price; >> Discounts; > Volume; > Mix');
    });

    it('wrapLabel splits words and over-long words', () => {
        expect(wrapLabel('aa bb cc', 0.5, 11).length).toBeGreaterThan(1);
        expect(wrapLabel('x'.repeat(100), 1, 11).length).toBeGreaterThan(2);
        expect(wrapLabel('', 1, 11)).toEqual(['']);
    });
});
