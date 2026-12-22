/**
 * Cluster D audit r1 regressions (timeline, tree, evidence, export theme).
 * Finding ids are in each title. Fixture names are invented.
 */
import { describe, it, expect } from 'vitest';
import {
    normaliseTimelineBlock, coerceTemporalRefs, coerceTextRefs, timelineTableBlocks,
} from '../src/services/presentationIr/timelineBlocks';
import {
    parseTemporalToken, checkTemporalRef, checkMilestone, verifyTemporalRefs, type TemporalRef,
} from '../src/services/presentationIr/evidenceGrounding';
import { layoutTimeline, type TimelineLayout } from '../src/services/presentationIr/timelineLayout';
import { patternFonts, PATTERN_MAX_H, type LayoutText } from '../src/services/presentationIr/patternLayout';
import { normaliseTreeBlock, treeListBlocks, type TreeBlock } from '../src/services/presentationIr/treeBlocks';
import { layoutTree } from '../src/services/presentationIr/treeSvg';
import type { PatternEnv, LayoutItem } from '../src/services/presentationIr/patternLayout';
import { groundQuoteBlock, patternFallback, type PatternBlock } from '../src/services/presentationIr/patternBlocks';
import { validateDeckIr } from '../src/services/presentationIr/slideIr';
import { resolveTheme } from '../src/services/export/exportTheme';
import type { EvidenceSpan } from '../src/services/presentationIr/consultantStoryboard';

const SRC = 'The Harbor Lights pilot opens on 12 March 2025 in the north yard.';
const LOC = { start: SRC.indexOf('12 March 2025'), end: SRC.indexOf('12 March 2025') + 13 };
const catalog: EvidenceSpan[] = [{ id: 'e1', source_ref: 'n.md', text: SRC }];
const deckOf = (block: unknown, extra: Record<string, unknown> = {}): unknown => ({
    schemaVersion: 2, slides: [{ id: 's1', type: 'content', title: 'T', blocks: [block] }], ...extra,
});

describe('H1: a single milestone keeps its evidence check, status and provenance', () => {
    const one = (extra: Record<string, unknown> = {}) => ({
        kind: 'timeline', scale: 'dates',
        milestones: [{ label: 'Pilot opens', date: '2025-03-12', status: 'done', provenance: { kind: 'sourced', temporalRefId: 'missing' }, ...extra }],
    });
    // Changed with the display-text fix: a single milestone that carries a status or a provenance
    // becomes a one-row table whose Status and Provenance are typed columns; the reviewer's reason is a
    // warning (a notice), never words appended to the label.
    const row = (n: { fallback: unknown[] }) => (n.fallback[0] as { kind: string; rows: string[][] });
    // Changed in remediation audit round 3: provenance and verification are reviewer notes (warnings), never a
    // column on the slide; status is the one typed annotation column.
    it('missing evidence: the status is a column, the unverified reason is a warning and never on the slide', () => {
        const n = normaliseTimelineBlock(one(), { temporalRefs: {}, textRefs: {} });
        expect(row(n).kind).toBe('table');
        expect(row(n).rows[0]).toEqual(['Pilot opens', '2025-03-12', 'Done']);
        expect(JSON.stringify(n.fallback)).not.toContain('unverified');
        expect(n.warnings).toContain('Milestone "Pilot opens" is unverified: temporal reference missing not found');
    });
    it('mismatching evidence is reported, a matching one is not', () => {
        const ref: TemporalRef = { spanId: 'e1', token: '12 March 2025', locator: LOC, precision: 'day', iso: '2025-03-12', state: 'verified' };
        const good = normaliseTimelineBlock(one({ provenance: { kind: 'sourced', temporalRefId: 'd1' } }), { temporalRefs: { d1: ref } });
        expect(JSON.stringify(good.fallback)).not.toContain('unverified');
        const bad = normaliseTimelineBlock(one({ date: '2025-03-13', provenance: { kind: 'sourced', temporalRefId: 'd1' } }), { temporalRefs: { d1: ref } });
        expect(bad.warnings.join(' ')).toContain('unverified');
        expect(good.warnings.join(' ')).not.toContain('unverified');
    });
    it('through validateDeckIr the feature on and off give the same lossless one-row table', () => {
        for (const policy of [{ timeline: true, tree: false }, { timeline: false, tree: false }]) {
            const r = validateDeckIr(deckOf(one()), { policy });
            expect(r.ok).toBe(true);
            if (!r.ok) continue;
            const b = r.value.slides[0].blocks[0] as unknown as { kind: string; rows: string[][] };
            expect(b.kind).toBe('table');
            expect(b.rows[0].slice(2)).toEqual(['Done']);
        }
    });
    it('a plain planned milestone stays byte-identical', () => {
        const n = normaliseTimelineBlock({ kind: 'timeline', scale: 'dates', milestones: [{ label: 'Only', date: '2025', provenance: { kind: 'planned' } }] });
        expect(n.fallback).toEqual([{ kind: 'paragraph', text: '2025: Only' }]);
    });
});

describe('H2/M12: a wrapped date or phase heading is measured', () => {
    const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);
    const fonts = patternFonts(theme);
    it('the description starts below the measured heading and the boxes do not overlap', () => {
        const phases = ['Implementation readiness assessment', 'Procurement and contracting window', 'Pilot rollout and field validation', 'Regional deployment programme', 'Closure and benefits review'];
        const n = normaliseTimelineBlock({ kind: 'timeline', scale: 'phases', milestones: phases.map((p, i) => ({ label: `Step ${i + 1}`, phase: p, provenance: { kind: 'planned' } })) });
        expect(n.block).not.toBeNull();
        const d = layoutTimeline(n.block as never, { w: 5, maxH: PATTERN_MAX_H, fonts });
        if (d.kind !== 'drawn') return;   // a table fallback is also acceptable; the overlap is what must not happen
        const l: TimelineLayout = d.layout;
        const texts = l.items.filter((i): i is LayoutText => i.k === 'text');
        const headings = texts.filter((t) => phases.includes(t.lines[0]));
        expect(headings).toHaveLength(5);
        const oneLine = (fonts.small * 1.25) / 72 + 0.04;
        for (const h of headings) {
            expect(h.h).toBeGreaterThan(oneLine + 1e-6);   // wrapped: more than one line reserved
            const desc = texts.find((t) => Math.abs(t.x - h.x) < 1e-6 && t.y > h.y - 1e-6 && t !== h && t.lines[0].startsWith('Step'));
            expect(desc).toBeDefined();
            expect((desc as LayoutText).y).toBeGreaterThanOrEqual(h.y + h.h - 1e-6);
        }
    });
});

// Updated with the structural fix: the tree is layout items (inches), not an SVG string.
const treeEnv = (o: { w?: number; maxH?: number; pt?: number } = {}): PatternEnv => ({ w: o.w ?? 11.8, maxH: o.maxH ?? 5.2, fonts: { body: 14, sub: 16, small: o.pt ?? 11, table: 12 } });
const rectsOf = (items: LayoutItem[]) => items.flatMap((i) => (i.k === 'rect' || i.k === 'shape' ? [{ x: i.x, y: i.y, w: i.w, h: i.h }] : []));

describe('H3/M13: every child of a tree is positioned', () => {
    it('three branches with a middle branch holding descendants: all placed, none overlapping', () => {
        const nodes = ['r:Margin gap', 'a:Alpha', 'b:Bravo', 'c:Charlie', 'b1:Bravo one', 'b2:Bravo two', 'b3:Bravo three'].map((s) => { const [id, label] = s.split(':'); return { id, label, role: 'leaf' }; });
        const e = (from: string, to: string) => ({ from, to, kind: 'decomposes' });
        const t = normaliseTreeBlock({ kind: 'tree', type: 'issue', nodes, edges: [e('r', 'a'), e('r', 'b'), e('r', 'c'), e('b', 'b1'), e('b', 'b2'), e('b', 'b3')] }).tree as TreeBlock;
        const d = layoutTree(t, treeEnv());
        expect(d).not.toBeNull();
        const rs = rectsOf((d as { items: LayoutItem[] }).items);
        expect(rs).toHaveLength(7);
        // No node is left stacked at the top edge: every node has its own vertical slot within its column.
        const byX = new Map<number, Array<{ y: number; h: number }>>();
        for (const r of rs) byX.set(r.x, [...(byX.get(r.x) ?? []), r]);
        for (const col of byX.values()) {
            col.sort((p, q) => p.y - q.y);
            for (let i = 1; i < col.length; i++) expect(col[i].y).toBeGreaterThanOrEqual(col[i - 1].y + col[i - 1].h - 1e-6);
        }
        const bravo = rs.filter((r) => r.y > 0);
        expect(bravo).toHaveLength(7);
    });
});

describe('H6/M21: numbered tree mode checks horizontal fit', () => {
    const env = (o: { w?: number; maxH?: number }): PatternEnv => treeEnv({ maxH: 5, pt: 14, ...o });
    const two = normaliseTreeBlock({ kind: 'tree', type: 'issue', nodes: [{ id: 'r', label: 'Root', role: 'root' }, { id: 'a', label: 'Child', role: 'leaf' }], edges: [{ from: 'r', to: 'a', kind: 'decomposes' }] }).tree as TreeBlock;
    it('a narrow slot declines (lossless list) instead of drawing at a negative x', () => {
        expect(layoutTree(two, env({ w: 1.8 }))).toBeNull();
        const long = 'A very long node label that cannot fit a box of three lines at the node font size at all really';
        const dense = normaliseTreeBlock({ kind: 'tree', type: 'issue', nodes: [{ id: 'r', label: long, role: 'root' }, { id: 'a', label: `${long} two`, role: 'leaf' }], edges: [{ from: 'r', to: 'a', kind: 'decomposes' }] }).tree as TreeBlock;
        expect(layoutTree(dense, env({ w: 2.5, maxH: 9 }))).toBeNull();
    });
    it('whatever is drawn stays inside its rectangle', () => {
        for (const w of [3, 4, 5, 6, 8]) {
            const d = layoutTree(two, env({ w }));
            if (!d) continue;
            const rs = rectsOf(d.items);
            expect(Math.min(...rs.map((r) => r.x))).toBeGreaterThanOrEqual(0);
            expect(Math.max(...rs.map((r) => r.x + r.w))).toBeLessThanOrEqual(w + 1e-6);
        }
    });
});

describe('H4/M6/M23: the tree list fallback is iterative, linear and capped', () => {
    it('a 20,000-node chain completes fast, with a visible "more not shown" note and bounded indentation', () => {
        const nodes = Array.from({ length: 20_000 }, (_, i) => ({ id: `n${i}`, label: `Step ${i}`, role: 'leaf' }));
        const edges = nodes.slice(1).map((n, i) => ({ from: `n${i}`, to: n.id, kind: 'decomposes' }));
        const t0 = Date.now();
        const r = normaliseTreeBlock({ kind: 'tree', type: 'issue', nodes, edges });
        expect(Date.now() - t0).toBeLessThan(3000);
        expect(r.tree).toBeNull();
        const rows = (r.fallback as unknown as Array<{ rows: string[][] }>).flatMap((b) => b.rows.map((x) => x[0]));
        expect(rows[rows.length - 1]).toBe('15000 more not shown');
        expect(Math.max(...rows.map((x) => x.length))).toBeLessThan(200);
        expect(r.warnings.join()).toMatch(/not shown/);
    });
    it('a 10,000-child star and 10,000 identical ids complete fast and keep every label (under the cap)', () => {
        const star = [{ id: 'r', label: 'Root' }, ...Array.from({ length: 10_000 }, (_, i) => ({ id: `k${i}`, label: `Leaf ${i}` }))];
        const t0 = Date.now();
        const r = normaliseTreeBlock({ kind: 'tree', type: 'issue', nodes: star, edges: star.slice(1).map((n) => ({ from: 'r', to: n.id, kind: 'decomposes' })) });
        const same = normaliseTreeBlock({ kind: 'tree', type: 'issue', nodes: Array.from({ length: 4_000 }, (_, i) => ({ id: 'dup', label: `Same ${i}` })), edges: [] });
        expect(Date.now() - t0).toBeLessThan(3000);
        const rows = (r.fallback as unknown as Array<{ rows: string[][] }>).flatMap((b) => b.rows.map((x) => x[0]));
        expect(rows.filter((x) => x.includes('Leaf '))).toHaveLength(4_999);
        const sameRows = (same.fallback as unknown as Array<{ rows: string[][] }>).flatMap((b) => b.rows.map((x) => x[0]));
        expect(sameRows).toHaveLength(4_000);
    });
    it('treeListBlocks of a small tree is unchanged', () => {
        const b = treeListBlocks([{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], [{ from: 'a', to: 'b', kind: 'decomposes' }]);
        expect(b).toEqual([{ kind: 'bullets', items: ['A', '\u00A0\u00A0\u00A0\u00A0↳ B'] }]);
    });
});

describe('M3: English month/year tokens get the ISO calendar rules', () => {
    it('year zero and impossible dates are rejected in every representation', () => {
        expect(parseTemporalToken('March 0000')).toBeNull();
        expect(parseTemporalToken('0000-03')).toBeNull();
        expect(parseTemporalToken('12 March 0000')).toBeNull();
        expect(parseTemporalToken('30 February 2025')).toBeNull();
        expect(parseTemporalToken('March 2025')).toEqual({ iso: '2025-03', precision: 'month' });
        const ref: TemporalRef = { spanId: 'e1', token: 'March 0000', locator: { start: 0, end: 10 }, precision: 'month', iso: '0000-03', state: 'verified' };
        expect(checkTemporalRef(ref, [{ id: 'e1', source_ref: 'n', text: 'March 0000 was long ago' }]).state).toBe('invalid');
    });
});

describe('M4/M18: quote grounding keeps document order', () => {
    const q = (text: string, attribution?: string) => ({ text: { text }, ...(attribution ? { attribution } : {}) });
    const block = (...quotes: ReturnType<typeof q>[]) => ({ kind: 'pattern', pattern: 'quote', quotes }) as unknown as Extract<PatternBlock, { pattern: 'quote' }>;
    const sources = ['the yard will open in spring and then we proceed to phase two'];
    const texts = (out: unknown[]): string[] => out.flatMap((b) => {
        const x = b as { kind: string; text?: string; quotes?: Array<{ text: { text: string } }> };
        return x.kind === 'pattern' ? (x.quotes ?? []).map((y) => y.text.text) : [x.text as string];
    });
    it('rejected then accepted', () => {
        const out = groundQuoteBlock(block(q('an invented opening line', 'Ada'), q('the yard will open in spring', 'Ben')), sources);
        expect(texts(out)).toEqual(['an invented opening line', 'the yard will open in spring']);
        expect((out[0] as { kind: string }).kind).toBe('paragraph');
        expect((out[1] as { quotes: Array<{ attribution?: string }> }).quotes[0].attribution).toBe('Ben');
    });
    it('accepted then rejected', () => {
        const out = groundQuoteBlock(block(q('then we proceed to phase two', 'Ben'), q('an invented closing line', 'Ada')), sources);
        expect(texts(out)).toEqual(['then we proceed to phase two', 'an invented closing line']);
        expect((out[1] as { kind: string }).kind).toBe('paragraph');
    });
    it('all accepted stays one quote block', () => {
        const out = groundQuoteBlock(block(q('the yard will open in spring'), q('then we proceed to phase two')), sources);
        expect(out).toHaveLength(1);
        expect(texts(out)).toEqual(['the yard will open in spring', 'then we proceed to phase two']);
    });
});

describe('M5: malformed entries do not push valid references out of the cap', () => {
    it('200 incomplete entries followed by a valid one: the valid one is kept', () => {
        const refs: Record<string, unknown> = {};
        for (let i = 0; i < 200; i++) refs[`bad${i}`] = { spanId: 'e1' };
        refs.d201 = { spanId: 'e1', token: '2025', locator: { start: 0, end: 4 }, precision: 'year', iso: '2025', state: 'verified' };
        expect(Object.keys(coerceTemporalRefs(refs) ?? {})).toEqual(['d201']);
    });
    it('201 valid entries: the cap keeps 200 (logged, not silent)', () => {
        const refs: Record<string, unknown> = {};
        for (let i = 0; i < 201; i++) refs[`t${i}`] = { spanId: 'e1', text: 'x', locator: { start: 0, end: 1 }, state: 'verified' };
        expect(Object.keys(coerceTextRefs(refs) ?? {})).toHaveLength(200);
    });
});

describe('M9: a malformed reference entry never throws the table verifier', () => {
    it('null, primitive and incomplete entries are invalid beside a valid sibling', () => {
        const good: TemporalRef = { spanId: 'e1', token: '12 March 2025', locator: LOC, precision: 'day', iso: '2025-03-12', state: 'invalid' };
        const out = verifyTemporalRefs({ r1: null, r2: 7, r3: { spanId: 'e1' }, ok: good } as never, catalog) as Record<string, { state: string }>;
        expect(out.r1.state).toBe('invalid');
        expect(out.r2.state).toBe('invalid');
        expect(out.r3.state).toBe('invalid');
        expect(out.ok.state).toBe('verified');
    });
});

describe('M10: the agenda fallback keeps the current marker', () => {
    it('shows (current) in the list item', () => {
        const blocks = patternFallback({ kind: 'pattern', pattern: 'agenda', sections: [{ title: { text: 'Context' } }, { title: { text: 'Options' }, current: true }, { title: { text: 'Decision' } }] } as never);
        expect(blocks).toEqual([{ kind: 'bullets', items: ['Context', 'Options (current)', 'Decision'], ordered: true }]);
    });
});

describe('M17: only planned is exempt from evidence', () => {
    it('an unknown provenance kind is invalid; planned and sourced behave as before', () => {
        expect(checkMilestone({ date: '2025', provenance: { kind: 'planned' } }, undefined, undefined).state).toBe('verified');
        expect(checkMilestone({ date: '2025', provenance: { kind: 'verified' as never } }, undefined, undefined).state).toBe('invalid');
        expect(checkMilestone({ date: '2025', provenance: { kind: 'sourced' } }, undefined, undefined).state).toBe('invalid');
    });
    it('normalisation turns an unknown kind into an unverified (sourced, unreferenced) milestone', () => {
        const n = normaliseTimelineBlock({ kind: 'timeline', scale: 'dates', milestones: [
            { label: 'A', date: '2025', provenance: { kind: 'weird' } }, { label: 'B', date: '2026', provenance: { kind: 'planned' } },
        ] }, { temporalRefs: {} });
        expect(n.block?.milestones[0].invalid).toMatch(/needs a temporal reference/);
        expect(n.block?.milestones[1].invalid).toBeUndefined();
    });
});

describe('M19: a stored verified state is not proof', () => {
    const ms = { kind: 'timeline', scale: 'dates', milestones: [
        { label: 'Pilot opens', date: '2025-03-12', provenance: { kind: 'sourced', temporalRefId: 'd1' } },
        { label: 'Review', date: '2027', provenance: { kind: 'planned' } },
    ] };
    const forged = { d1: { spanId: 'e1', token: '12 March 2025', locator: { start: 3, end: 16 }, precision: 'day', iso: '2025-03-12', state: 'verified' } };
    const real = { d1: { ...forged.d1, locator: LOC } };
    const tl = (r: ReturnType<typeof validateDeckIr>) => (r.ok ? (r.value.slides[0].blocks[0] as unknown as { milestones: Array<{ invalid?: string }> }) : { milestones: [] }).milestones;
    const gate = { timeline: true, tree: false };
    it('a forged locator marked verified is unverified once the catalog is given', () => {
        expect(tl(validateDeckIr(deckOf(ms, { temporalRefs: forged }), { policy: gate, evidence: catalog }))[0].invalid).toMatch(/not at its locator/);
    });
    it('a genuine reference verifies against the catalog', () => {
        expect(tl(validateDeckIr(deckOf(ms, { temporalRefs: real }), { policy: gate, evidence: catalog }))[0].invalid).toBeUndefined();
    });
    it('without a catalog nothing can be verified: the claim is preserved but the milestone is unverified', () => {
        const r = validateDeckIr(deckOf(ms, { temporalRefs: real }), { policy: gate });
        expect(tl(r)[0].invalid).toMatch(/not available/);
        expect(r.ok && r.value.temporalRefs?.d1.token).toBe('12 March 2025');
    });
});

describe('H5/H7: resolveTheme', () => {
    const REQUIRED = ['primaryColor', 'accentColor', 'sectionBg', 'bodyColor'] as const;
    it('Object.prototype names fall back to navy-gold', () => {
        const navy = resolveTheme('navy-gold', '', '', 'Inter', 14);
        for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'nope']) {
            const t = resolveTheme(name, '', '', 'Inter', 14);
            for (const k of REQUIRED) expect(t[k], `${name}.${k}`).toBe(navy[k]);
        }
    });
    it('invalid custom hex degrades to the default palette; valid, prefixed and padded values are kept', () => {
        const bad = resolveTheme('custom', 'not-a-hex', 'also-invalid', 'Inter', 14);
        expect(bad.primaryColor).toBe('1A3A5C');
        expect(bad.accentColor).toBe('F5C842');
        for (const k of REQUIRED) expect(bad[k]).toMatch(/^[0-9A-Fa-f]{6}$/);
        expect(resolveTheme('custom', '   ', '', 'Inter', 14).primaryColor).toBe('1A3A5C');
        const ok = resolveTheme('custom', ' #AB12CD ', 'ff8800', 'Inter', 14);
        expect(ok.primaryColor).toBe('AB12CD');
        expect(ok.accentColor).toBe('FF8800');
    });
});

describe('table fallback is unchanged for a plain timeline', () => {
    it('timelineTableBlocks still paginates and captions', () => {
        const n = normaliseTimelineBlock({ kind: 'timeline', scale: 'dates', milestones: [{ label: 'A', date: '2025' }, { label: 'B', date: '2026' }] });
        expect(timelineTableBlocks(n.block as never)[0]).toMatchObject({ kind: 'table' });
    });
});
