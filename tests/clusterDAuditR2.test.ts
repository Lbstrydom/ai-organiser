// @vitest-environment happy-dom
/**
 * Cluster D audit r2 regressions. Finding ids are in each title. Fixture names are invented.
 */
import { describe, it, expect, vi } from 'vitest';
import { refineDeckIrSelective } from '../src/services/chat/refineDeckIrSelective';
import type { LLMFacadeContext } from '../src/services/llmFacade';
import { validateDeckIr, type SlideDeckIr } from '../src/services/presentationIr/slideIr';
import { normaliseTimelineBlock, resolveDeckRefs } from '../src/services/presentationIr/timelineBlocks';
import { verifyTemporalRefs, verifyTextRefs } from '../src/services/presentationIr/evidenceGrounding';
import { normaliseTreeBlock } from '../src/services/presentationIr/treeBlocks';
import { groundQuoteBlock, type PatternBlock } from '../src/services/presentationIr/patternBlocks';
import { layoutTimeline } from '../src/services/presentationIr/timelineLayout';
import { patternFonts, PATTERN_MAX_H } from '../src/services/presentationIr/patternLayout';
import { renderDeckToPptx } from '../src/services/presentationIr/irToPptx';
import { renderDeckToHtml } from '../src/services/presentationIr/irToHtml';
import { resolveTheme } from '../src/services/export/exportTheme';
import type { EvidenceSpan } from '../src/services/presentationIr/consultantStoryboard';

const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);
const SRC = 'The Harbor Lights pilot opens on 12 March 2025 in the north yard.';
const at = (t: string) => ({ start: SRC.indexOf(t), end: SRC.indexOf(t) + t.length });
const catalog: EvidenceSpan[] = [{ id: 'e1', source_ref: 'n.md', text: SRC }];
const gate = { timeline: true, tree: false };

describe('H1/M14: selective refine keeps unselected slides byte-identical', () => {
    it('an unselected sourced timeline survives a refine of another slide, timeline policy on', async () => {
        const raw = {
            schemaVersion: 2,
            temporalRefs: { d1: { spanId: 'e1', token: '12 March 2025', locator: at('12 March 2025'), precision: 'day', iso: '2025-03-12', state: 'verified' } },
            slides: [
                { id: 's1', type: 'content', title: 'Plan', blocks: [{ kind: 'timeline', scale: 'dates', milestones: [
                    { label: 'Pilot opens', date: '2025-03-12', provenance: { kind: 'sourced', temporalRefId: 'd1' } },
                    { label: 'Review', date: '2027', provenance: { kind: 'planned' } },
                ] }] },
                { id: 's2', type: 'content', title: 'Plain', blocks: [{ kind: 'paragraph', text: 'before' }] },
            ],
        };
        const cur = validateDeckIr(raw, { policy: gate, evidence: catalog });
        expect(cur.ok).toBe(true);
        const deck = (cur as { ok: true; value: SlideDeckIr }).value;
        const before = JSON.stringify(deck);
        const fn = vi.fn(async () => ({ success: true, content: JSON.stringify({ slices: [{ slideIndex: 1, slides: [{ id: 'x', type: 'content', title: 'Plain', blocks: [{ kind: 'paragraph', text: 'after' }] }] }] }) }));
        const ctx: LLMFacadeContext = { llmService: { summarizeText: fn } as never, settings: { serviceType: 'cloud', cloudServiceType: 'claude' } };
        const res = await refineDeckIrSelective(ctx, { currentDeck: deck, selections: [{ slideIndex: 1, instruction: 'tighten' }], policy: gate });
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(JSON.stringify(res.value.slides[0])).toBe(JSON.stringify(deck.slides[0]));
        expect(JSON.stringify(res.value.temporalRefs)).toBe(JSON.stringify(deck.temporalRefs));
        expect(JSON.stringify(deck)).toBe(before);
        expect((res.value.slides[1].blocks[0] as { text: string }).text).toBe('after');
    });
});

describe('H2: a long single-milestone label keeps status and provenance', () => {
    // Changed with the display-text fix: status and provenance are typed table columns, so a long
    // label can no longer squeeze them out; the reviewer's reason is a warning.
    it('status and provenance survive as their own columns, whatever the label length', () => {
        const n = normaliseTimelineBlock({ kind: 'timeline', scale: 'dates', milestones: [
            { label: 'L'.repeat(2048), date: '2025', status: 'done', provenance: { kind: 'sourced', temporalRefId: 'missing' } },
        ] }, { temporalRefs: {}, textRefs: {} });
        const row = (n.fallback[0] as { rows: string[][] }).rows[0];
        expect(row[0].length).toBeLessThanOrEqual(2048);
        expect(row.slice(2)).toEqual(['Done', 'Sourced, unverified']);
        expect(n.warnings.join(' ')).toContain('unverified: temporal reference missing not found');
    });
});

describe('M8: text references have their own verifier', () => {
    const loc = at('north yard');
    it('a genuine text ref verifies, a forged one does not, with temporal refs alongside', () => {
        const raw = {
            temporalRefs: { d1: { spanId: 'e1', token: '12 March 2025', locator: at('12 March 2025'), precision: 'day', iso: '2025-03-12', state: 'verified' } },
            textRefs: {
                ok: { spanId: 'e1', text: 'north yard', locator: loc, state: 'invalid' },
                bad: { spanId: 'e1', text: 'south yard', locator: loc, state: 'verified' },
                junk: null,
            },
        };
        const r = resolveDeckRefs(raw, catalog);
        expect(r.temporalRefs?.d1.state).toBe('verified');
        expect(r.textRefs?.ok.state).toBe('verified');
        expect(r.textRefs?.bad.state).toBe('invalid');
    });
});

describe('M6: reference tables keep prototype-named ids', () => {
    it('__proto__, constructor and toString survive verification as own entries', () => {
        const t = { spanId: 'e1', token: '12 March 2025', locator: at('12 March 2025'), precision: 'day', iso: '2025-03-12', state: 'invalid' };
        const refs = JSON.parse(`{"__proto__":${JSON.stringify(t)},"constructor":${JSON.stringify(t)},"toString":${JSON.stringify(t)}}`);
        const out = verifyTemporalRefs(refs, catalog)!;
        expect(Object.keys(out).sort()).toEqual(['__proto__', 'constructor', 'toString']);
        for (const id of Object.keys(out)) expect(out[id].state).toBe('verified');
        const x = JSON.parse(`{"__proto__":{"spanId":"e1","text":"north yard","locator":${JSON.stringify(at('north yard'))},"state":"invalid"}}`);
        expect(Object.keys(verifyTextRefs(x, catalog)!)).toEqual(['__proto__']);
    });
});

describe('M3: the tree caps count inspected entries', () => {
    it('a million null nodes or edges finish fast and say how many were not read', () => {
        const nulls = new Array(1_000_000).fill(null);
        const t0 = Date.now();
        const a = normaliseTreeBlock({ kind: 'tree', type: 'issue', nodes: nulls, edges: [] });
        const b = normaliseTreeBlock({ kind: 'tree', type: 'issue', nodes: [{ id: 'a', label: 'A', role: 'root' }], edges: nulls });
        expect(Date.now() - t0).toBeLessThan(500);
        // Inspected entries are bounded by the cap, however long the input (counted, not timed).
        let reads = 0;
        const counted = new Proxy(nulls, { get: (t, k, r) => { if (typeof k === 'string' && /^\d+$/.test(k)) reads++; return Reflect.get(t, k, r); } });
        normaliseTreeBlock({ kind: 'tree', type: 'issue', nodes: counted, edges: [] });
        expect(reads).toBeLessThanOrEqual(5_000);
        reads = 0;
        normaliseTreeBlock({ kind: 'tree', type: 'issue', nodes: [{ id: 'a', label: 'A', role: 'root' }], edges: counted });
        expect(reads).toBeLessThanOrEqual(20_000);
        expect(a.tree).toBeNull();
        expect(b.tree === null || b.tree.nodes.length === 1).toBe(true);
    });
});

describe('M5: the PPTX tracker never shrinks to fit under reflow', () => {
    const deck = {
        schemaVersion: 2, slides: [
            { id: 'a', type: 'section', title: `A rather long section name that cannot fit its cell at all ${'and on '.repeat(14)}`, blocks: [] },
            { id: 'b', type: 'content', title: 'T', blocks: [{ kind: 'paragraph', text: 'x' }] },
            { id: 'c', type: 'section', title: `Another equally long section name for the tracker strip ${'and on '.repeat(14)}`, blocks: [] },
            { id: 'd', type: 'content', title: 'U', blocks: [{ kind: 'paragraph', text: 'y' }] },
        ],
    } as unknown as SlideDeckIr;
    async function trackerCalls(overflowPolicy: 'legacy' | 'reflow'): Promise<Array<{ text: string; opts: Record<string, unknown> }>> {
        const calls: Array<{ text: string; opts: Record<string, unknown> }> = [];
        class Slide { addText(t: string, o: Record<string, unknown>) { calls.push({ text: t, opts: o }); } addShape() { /* */ } addTable() { /* */ } addChart() { /* */ } addImage() { /* */ } addNotes() { /* */ } }
        class Pptx { layout = ''; addSlide() { return new Slide(); } async write() { return new ArrayBuffer(8); } }
        await renderDeckToPptx(deck, theme, { pptxModule: Pptx as never, tracker: 'on', overflowPolicy });
        return calls.filter((c) => /section name/.test(c.text) && c.opts.valign === 'middle' && c.opts.margin === 0 && c.opts.h !== undefined && (c.opts.h as number) < 0.6);
    }
    it('reflow: no fit option, text clipped by code', async () => {
        const c = await trackerCalls('reflow');
        expect(c.length).toBeGreaterThan(0);
        for (const x of c) { expect(x.opts.fit).toBeUndefined(); expect(x.text.endsWith('…')).toBe(true); }
    });
    it('legacy: unchanged shrink', async () => {
        const c = await trackerCalls('legacy');
        expect(c.length).toBeGreaterThan(0);
        for (const x of c) expect(x.opts.fit).toBe('shrink');
    });
});

describe('M2/M15: axis markers must not overlap', () => {
    const P = { kind: 'planned' } as const;
    const run = (dates: string[]) => {
        const n = normaliseTimelineBlock({ kind: 'timeline', scale: 'dates', milestones: dates.map((d, i) => ({ label: `M${i + 1}`, date: d, provenance: P })) });
        return layoutTimeline(n.block!, { w: 11.8, maxH: PATTERN_MAX_H, fonts: patternFonts(theme) });
    };
    it('two consecutive days beside a far date do not get axis mode', () => {
        const d = run(['2025-01-01', '2025-01-02', '2027-01-01']);
        expect(d.kind === 'table' || d.layout.mode === 'column').toBe(true);
    });
    it('2025 and 2025-01 (same instant) do not share one marker position on the axis', () => {
        const d = run(['2025', '2025-01', '2027']);
        expect(d.kind === 'table' || d.layout.mode === 'column').toBe(true);
    });
    it('well-spaced dates still use the axis', () => {
        const d = run(['2025-01-01', '2026-01-01', '2027-01-01']);
        expect(d.kind === 'drawn' && d.layout.mode === 'axis').toBe(true);
    });
});

describe('M12: native timeline and tree carry the block role with markers on', () => {
    const deck = (blocks: unknown[]) => ({ schemaVersion: 2, slides: [{ id: 'z', type: 'content', title: 'T', blocks }] }) as unknown as SlideDeckIr;
    const tl = { kind: 'timeline', scale: 'dates', milestones: [
        { label: 'A', date: '2025-01-01', provenance: { kind: 'planned' } }, { label: 'B', date: '2026-01-01', provenance: { kind: 'planned' } }] };
    const tree = { kind: 'tree', type: 'issue', nodes: [{ id: 'r', label: 'Root', role: 'root' }, { id: 'c', label: 'Child', role: 'leaf' }], edges: [{ from: 'r', to: 'c', kind: 'decomposes' }] };
    it('role marker on both containers; absent when markers are off', () => {
        const on = renderDeckToHtml(deck([tl, tree]), theme, { markers: true, policy: gate } as never);
        const off = renderDeckToHtml(deck([tl, tree]), theme, {});
        expect(on.ok && off.ok).toBe(true);
        if (!on.ok || !off.ok) return;
        expect(on.value.html).toMatch(/<div data-aio-role="block" data-type="timeline"/);
        expect(on.value.html).toMatch(/<div data-aio-role="block" data-type="tree"/);
        expect(off.value.html).not.toContain('data-aio-role');
    });
});

describe('M13: an unverified quote is not shown as a quote', () => {
    const block = (text: string) => ({ kind: 'pattern', pattern: 'quote', quotes: [{ text: { text } }] }) as unknown as PatternBlock & { pattern: 'quote' };
    it.each([['"An invented statement"'], ['\u201CAn invented statement\u201D'], ["'An invented statement'"]])('strips %s', (q) => {
        const out = groundQuoteBlock(block(q) as never, ['something else']);
        expect(out).toEqual([{ kind: 'paragraph', text: 'An invented statement' }]);
    });
    it('keeps inner punctuation and a plain paragraph as is', () => {
        expect(groundQuoteBlock(block('He said "no" twice') as never, ['x'])).toEqual([{ kind: 'paragraph', text: 'He said "no" twice' }]);
    });
});

describe('Cluster D audit round 3', () => {
    it('H1: an unknown provenance kind drops its reference ids, so it can never verify', () => {
        const r = normaliseTimelineBlock({
            kind: 'timeline', scale: 'dates',
            milestones: [
                { label: 'Pilot opens', date: '2025-03-12', provenance: { kind: 'weird', temporalRefId: 'd1' } },
                { label: 'Rollout', date: '2025-06-01', provenance: { kind: 'planned' } },
            ],
        });
        const first = r.block?.milestones[0];
        expect(first?.provenance).toEqual({ kind: 'sourced' });
    });

    it('H2: node entries past the read cap never yield a drawn tree; the omission is shown', () => {
        const nodes: unknown[] = [{ id: 'a', label: 'Root' }, { id: 'b', label: 'Child' }, ...Array.from({ length: 4998 }, () => null), { id: 'c', label: 'Late' }];
        const t = normaliseTreeBlock({ kind: 'tree', type: 'issue', nodes, edges: [{ from: 'a', to: 'b', kind: 'decomposes' }] });
        expect(t.tree).toBeNull();
        expect(JSON.stringify(t.fallback)).toContain('1 more not shown');
        expect(t.warnings.join(' ')).toContain('not shown');
    });

    it('M7: the omission note shows even when no valid node was read', () => {
        const t = normaliseTreeBlock({ kind: 'tree', type: 'issue', nodes: Array.from({ length: 5003 }, () => null), edges: [] });
        expect(JSON.stringify(t.fallback)).toContain('3 more not shown');
    });
});
