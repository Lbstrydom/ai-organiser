// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { renderDeckToHtml } from '../src/services/presentationIr/irToHtml';
import { resolveTheme } from '../src/services/export/exportTheme';
import { validateDeckIr } from '../src/services/presentationIr/slideIr';
import {
    ALL_PATTERNS, DIRECT_PATTERNS, WAVE1_PATTERNS, irPatternVocabulary, normalisePatternBlock, parsePatternBlock,
    patternFallback, groundQuoteBlock, groundJudgementBlock, verbatimQuote, isJudgementPattern,
    type PatternBlock,
} from '../src/services/presentationIr/patternBlocks';
import { buildIrSystemPrompt } from '../src/services/presentationIr/irPrompts';
import { resolvePolicy, POLICY_ALL_OFF } from '../src/services/presentationIr/featurePolicy';
import { eligibleCapabilities, capabilityFor } from '../src/services/presentationIr/visualCapabilities';
import { slideItems } from '../src/services/presentationIr/designerItems';
import { buildSlideMenu } from '../src/services/presentationIr/designerMenu';
import type { MenuEntry } from '../src/services/presentationIr/designerMenu';
import { acceptPatternAnswer, buildAgendaBlock, groundDesignedPattern } from '../src/services/presentationIr/designerPatterns';
import { slideNumbers, runDesignerPass, CallBudget } from '../src/services/presentationIr/designerPass';
import type { DesignerLlm } from '../src/services/presentationIr/designerPass';
import { validateStoryboard } from '../src/services/presentationIr/consultantStoryboard';
import type { StoryboardSlide, EvidenceSpan } from '../src/services/presentationIr/consultantStoryboard';
import { ok } from '../src/core/result';
import { budgetFor } from '../src/services/presentationIr/slotBudgets';
import { fixture, deckOf, T } from './helpers/patternFixtures';

const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);
const on = resolvePolicy({ framework: true }, { planMode: 'storyline' }).policy;
const judgementOff = resolvePolicy({ framework: true, overrides: { judgementVisuals: 'off' } }, { planMode: 'storyline' }).policy;
const strict = (b: unknown): PatternBlock => { const r = parsePatternBlock(b); if (!r) throw new Error('shape'); return r; };

describe('wave 2 registry and vocabulary', () => {
    it('adds the four patterns, each with a registry entry and slot budgets', () => {
        for (const id of ['before-after', 'agenda', 'quote', 'risk-matrix']) {
            expect(ALL_PATTERNS).toContain(id);
            expect(capabilityFor(id)?.patternId).toBe(id);
            expect(capabilityFor(id)?.gate).toBe('pattern');
            expect(budgetFor(id)).toBeGreaterThan(0);
        }
    });

    it('offers the direct path wave 1 plus before-after only; quote, risk-matrix and agenda need storyboard state', () => {
        expect(DIRECT_PATTERNS).toEqual([...WAVE1_PATTERNS, 'before-after']);
        expect(irPatternVocabulary(on)).toEqual(DIRECT_PATTERNS);
        for (const id of ['quote', 'risk-matrix', 'agenda'] as const) expect(irPatternVocabulary(on)).not.toContain(id);
    });

    it('stays byte-identical when off: no vocabulary, no pattern text in the prompt', () => {
        expect(irPatternVocabulary(null)).toEqual([]);
        expect(irPatternVocabulary(POLICY_ALL_OFF)).toEqual([]);
        const off = buildIrSystemPrompt({});
        expect(buildIrSystemPrompt({ patterns: irPatternVocabulary(POLICY_ALL_OFF) })).toBe(off);
        expect(off).not.toContain('before-after');
        expect(buildIrSystemPrompt({ patterns: irPatternVocabulary(on) })).toContain('"pattern": "before-after"');
        expect(buildIrSystemPrompt({ patterns: irPatternVocabulary(on) })).not.toContain('"pattern": "risk-matrix"');
    });

    it('a judgement pattern needs the judgementVisuals member not off', () => {
        expect(isJudgementPattern('risk-matrix')).toBe(true);
        expect(eligibleCapabilities(on).map((c) => c.id)).toContain('risk-matrix');
        expect(eligibleCapabilities(judgementOff).map((c) => c.id)).not.toContain('risk-matrix');
        expect(eligibleCapabilities(judgementOff).map((c) => c.id)).toContain('before-after');
        expect(eligibleCapabilities(POLICY_ALL_OFF).map((c) => c.id)).not.toContain('before-after');
    });
});

describe('before-after', () => {
    it('pairs the panels left and right with the fixed before and after words', () => {
        const html = renderDeckToHtml(deckOf(fixture('before-after', 'typical')), theme);
        if (!html.ok) throw new Error(html.error);
        expect(html.value.html).toContain('data-type="pattern-before-after"');
        expect(html.value.html).toContain('>Before<');
        expect(html.value.html).toContain('>After<');
    });
    it('falls back to the from-to table, pairing by position, keeping every text', () => {
        const b = strict({ kind: 'pattern', pattern: 'before-after', before: [T('a1'), T('a2'), T('a3')], after: [T('b1')] });
        const [t] = patternFallback(b);
        expect(t).toEqual({ kind: 'table', headers: ['Before', 'After'], rows: [['a1', 'b1'], ['a2', '—'], ['a3', '—']] });
    });
    it('degrades an over-range block to a lossless bullet list, never a rejection', () => {
        const six = { kind: 'pattern', pattern: 'before-after', before: Array.from({ length: 6 }, (_, i) => T(`x${i}`)), after: [T('y')] };
        expect(parsePatternBlock(six)).toBeNull();
        const n = normalisePatternBlock(six);
        expect(JSON.stringify(n.fallback)).toContain('x5');
        expect(validateDeckIr(deckOf(six), { policy: null }).ok).toBe(true);
    });
});

describe('agenda', () => {
    it('numbers the sections in order and marks one current, with a word as well as a highlight', () => {
        const html = renderDeckToHtml(deckOf(fixture('agenda', 'typical')), theme);
        if (!html.ok) throw new Error(html.error);
        const h = html.value.html;
        const nums = [...h.matchAll(/>([1-5])<\/div>/g)].map((m) => m[1]);
        expect(nums.join('')).toBe('12345');
        expect(h).toContain('>Current<');
    });
    it('keeps the first current mark only', () => {
        const b = strict({ kind: 'pattern', pattern: 'agenda', sections: [{ title: T('A'), current: true }, { title: T('B'), current: true }, { title: T('C') }] });
        expect(b.pattern === 'agenda' && b.sections.map((s) => !!s.current)).toEqual([true, false, false]);
    });
    it('is built by code from section labels, three to eight, never offered to the designer', () => {
        const b = buildAgendaBlock(['Context', 'Options', 'Plan'], 1);
        expect(b?.pattern === 'agenda' && b.sections[1].current).toBe(true);
        expect(buildAgendaBlock(['One', 'Two'])).toBeNull();
        expect(buildAgendaBlock(Array.from({ length: 9 }, (_, i) => `S${i}`))).toBeNull();
        const slide: StoryboardSlide = { id: 's', role: 'context', action_title: 'Agenda', core_message: 'First. Second. Third.', evidence_span_ids: [], suggested_visual: 'bullets', visual_data: { type: 'bullets' } };
        expect(buildSlideMenu(slide, slideItems(slide), on).some((m) => m.patternId === 'agenda')).toBe(false);
    });
    it('falls back to an ordered list', () => {
        const [l] = patternFallback(strict(fixture('agenda', 'min')));
        expect(l).toMatchObject({ kind: 'bullets', ordered: true });
    });
});

describe('quote: exact substring of the source', () => {
    const source = 'We waited two days for the depot to open.  Then it closed again.';
    it('keeps an exact quote', () => {
        expect(verbatimQuote('We waited two days for the depot to open.', [source])).toBe('We waited two days for the depot to open.');
    });
    it('keeps a trimmed-whitespace quote (surrounding spaces and a pair of marks are not edits)', () => {
        expect(verbatimQuote('   We waited two days  \n', [source])).toBe('We waited two days');
        expect(verbatimQuote('\u201CThen it closed again.\u201D', [source])).toBe('Then it closed again.');
    });
    it('refuses an altered quote: a changed word, collapsed inner spacing, other case, an addition', () => {
        for (const bad of ['We waited three days for the depot to open.', 'open. Then it closed again.', 'we waited two days', 'We waited two days for the depot to open soon.', '']) {
            expect(verbatimQuote(bad, [source]), bad).toBeNull();
        }
    });
    it('degrades a non-exact quote to a paragraph with no quote mark and no attribution; exact ones stay quotes', () => {
        const block = strict({ kind: 'pattern', pattern: 'quote', quotes: [
            { text: T('We waited two days'), attribution: T('Priya Nair') },
            { text: T('We waited a week'), attribution: T('Marc Lee') },
        ] });
        if (block.pattern !== 'quote') throw new Error('shape');
        const out = groundQuoteBlock(block, [source]);
        expect(out[0]).toMatchObject({ kind: 'pattern', pattern: 'quote' });
        expect((out[0] as { quotes: unknown[] }).quotes).toHaveLength(1);
        expect(out[1]).toEqual({ kind: 'paragraph', text: 'We waited a week' });
        const none = groundQuoteBlock(block, []);
        expect(none.every((b) => b.kind === 'paragraph')).toBe(true);
    });
    it('caps a quote at 240 characters (an over-long one degrades, not rejects)', () => {
        const long = { kind: 'pattern', pattern: 'quote', quotes: [{ text: T('x'.repeat(241)) }] };
        expect(parsePatternBlock(long)).toBeNull();
        expect(validateDeckIr(deckOf(long), { policy: null }).ok).toBe(true);
    });
    it('falls back to a callout per quote with the attribution as its cite', () => {
        const [c] = patternFallback(strict({ kind: 'pattern', pattern: 'quote', quotes: [{ text: T('Hello there'), attribution: T('A. Person') }] }));
        expect(c).toEqual({ kind: 'callout', text: '\u201CHello there\u201D', cite: 'A. Person' });
    });
});

describe('risk-matrix: a judgement visual', () => {
    const block = strict({ kind: 'pattern', pattern: 'risk-matrix', risks: [
        { label: { text: 'Supplier delay', evidenceIds: ['e1'] }, likelihood: 'high', impact: 'medium' },
        { label: { text: 'Staff churn', evidenceIds: ['e2'] }, likelihood: 'low', impact: 'high' },
    ] });
    const known = new Set(['e1', 'e2']);
    it('always keeps the matrix; off never draws it, whatever the evidence', () => {
        expect(groundJudgementBlock(block, known, 'always')).toBe(block);
        expect(groundJudgementBlock(block, known, 'off')).toMatchObject({ kind: 'table', headers: ['Risk', 'Likelihood', 'Impact'] });
    });
    it('grounded-only keeps it when every placement cites a resolvable span', () => {
        expect(groundJudgementBlock(block, known, 'grounded-only')).toBe(block);
    });
    it('grounded-only falls back to the table when a placement cites nothing or a span that does not resolve', () => {
        const uncited = strict({ kind: 'pattern', pattern: 'risk-matrix', risks: [
            { label: { text: 'Supplier delay', evidenceIds: ['e1'] }, likelihood: 'high', impact: 'medium' },
            { label: { text: 'Staff churn' }, likelihood: 'low', impact: 'high' },
        ] });
        expect(groundJudgementBlock(uncited, known, 'grounded-only')).toMatchObject({ kind: 'table', rows: [['Supplier delay', 'High', 'Medium'], ['Staff churn', 'Low', 'High']] });
        expect(groundJudgementBlock(block, new Set(['e1']), 'grounded-only')).toMatchObject({ kind: 'table' });
    });
    it('other patterns pass through the judgement check unchanged', () => {
        const f = strict(fixture('from-to', 'typical'));
        expect(groundJudgementBlock(f, new Set(), 'off')).toBe(f);
    });
    it('draws the likelihood and impact in words next to each risk, not by position alone', () => {
        const html = renderDeckToHtml(deckOf(fixture('risk-matrix', 'typical')), theme);
        if (!html.ok) throw new Error(html.error);
        expect(html.value.html).toContain('Likelihood High');
        expect(html.value.html).toContain('Impact');
    });
});

describe('designer: acceptance and menu', () => {
    const base = { evidence_span_ids: ['e1'], suggested_visual: 'bullets' as const };
    const change: StoryboardSlide = { ...base, id: 'c1', role: 'insight', action_title: 'Planning moves from monthly to weekly',
        core_message: 'Orders went out on paper. Plans were set once a month. Orders now flow digitally. Plans are reset every week.', visual_data: { type: 'bullets' } };
    const voice: StoryboardSlide = { ...base, id: 'q1', role: 'proof', action_title: 'Depot managers feel the delay',
        core_message: 'Marc Lee said "We waited two days for the depot to open". Priya Nair said "Then it closed again".', visual_data: { type: 'bullets' } };
    const risks: StoryboardSlide = { ...base, id: 'r1', role: 'problem', action_title: 'Three risks threaten the rollout',
        core_message: 'Supplier delay could slip the pilot. Staff churn could drain depot knowledge. Weak demand could hurt volumes.', visual_data: { type: 'bullets' } };
    const entry = (slide: StoryboardSlide, id: string, policy = on): MenuEntry | undefined => buildSlideMenu(slide, slideItems(slide), policy).find((m) => m.patternId === id);
    const accept = (slide: StoryboardSlide, id: string, slots: Record<string, unknown>) => {
        const e = entry(slide, id); if (!e) throw new Error(`no ${id}`);
        const items = slideItems(slide);
        return acceptPatternAnswer({ slideId: slide.id, outcome: 'pattern', entryId: e.id, slots }, e, items, slideNumbers(slide, items), slide);
    };

    it('builds before-after from every sentence once, in order', () => {
        const r = accept(change, 'before-after', { before: [{ itemRef: 'c1.s1' }, { itemRef: 'c1.s2' }], after: [{ itemRef: 'c1.s3' }, { itemRef: 'c1.s4' }] });
        expect(r.ok).toBe(true);
        expect(accept(change, 'before-after', { before: [{ itemRef: 'c1.s1' }], after: [{ itemRef: 'c1.s3' }] })).toEqual({ ok: false, error: 'missing-item' });
        expect(accept(change, 'before-after', { before: [{ itemRef: 'c1.s2' }, { itemRef: 'c1.s1' }], after: [{ itemRef: 'c1.s3' }, { itemRef: 'c1.s4' }] })).toEqual({ ok: false, error: 'reordered' });
    });

    it('offers a quote only where a sentence carries quoted words, and builds it from exact words', () => {
        expect(entry(change, 'quote')).toBeUndefined();
        expect(entry(voice, 'quote')).toBeDefined();
        const ok1 = accept(voice, 'quote', { quotes: [{ itemRef: 'q1.s1', label: 'We waited two days for the depot to open', attribution: 'Marc Lee' }, { itemRef: 'q1.s2', label: ' Then it closed again ' }] });
        expect(ok1, JSON.stringify(ok1)).toMatchObject({ ok: true });
        if (ok1.ok) {
            const q = parsePatternBlock(ok1.value.block);
            expect(q?.pattern === 'quote' && q.quotes.map((x) => x.text.text)).toEqual(['We waited two days for the depot to open', 'Then it closed again']);
        }
        expect(accept(voice, 'quote', { quotes: [{ itemRef: 'q1.s1', label: 'We waited three days.' }, { itemRef: 'q1.s2' }] })).toEqual({ ok: false, error: 'not-verbatim' });
        expect(accept(voice, 'quote', { quotes: [{ itemRef: 'q1.s1', label: 'We waited two days for the depot to open', attribution: 'Marc Smith' }, { itemRef: 'q1.s2', label: 'Then it closed again' }] })).toEqual({ ok: false, error: 'new-wording' });
    });

    it('offers a risk matrix only on a risk slide and not when judgement visuals are off', () => {
        expect(entry(risks, 'risk-matrix')).toBeDefined();
        expect(entry(change, 'risk-matrix')).toBeUndefined();
        expect(entry(risks, 'risk-matrix', judgementOff)).toBeUndefined();
    });

    it('takes closed levels for every risk and refuses a missing or unknown one', () => {
        const good = { risks: [
            { itemRef: 'r1.s1', likelihood: 'high', impact: 'medium' }, { itemRef: 'r1.s2', likelihood: 'low', impact: 'high' }, { itemRef: 'r1.s3', likelihood: 'medium', impact: 'low' },
        ] };
        expect(accept(risks, 'risk-matrix', good).ok).toBe(true);
        const labelled = { risks: [
            { itemRef: 'r1.s1', label: 'Supplier delay', likelihood: 'high', impact: 'medium' },
            { itemRef: 'r1.s2', label: 'Staff churn', likelihood: 'low', impact: 'high' },
            { itemRef: 'r1.s3', label: 'Weak demand', likelihood: 'medium', impact: 'low' },
        ] };
        expect(accept(risks, 'risk-matrix', labelled).ok).toBe(true);
        expect(accept(risks, 'risk-matrix', { risks: labelled.risks.map((x, i) => (i === 0 ? { ...x, impact: 'severe' } : x)) })).toEqual({ ok: false, error: 'bad-level' });
        expect(accept(risks, 'risk-matrix', { risks: labelled.risks.slice(0, 2) })).toEqual({ ok: false, error: 'missing-item' });
    });

    const spans: EvidenceSpan[] = [{ id: 'e1', source_ref: 'Notes/Interviews.md', text: 'Marc Lee said: We waited two days for the depot to open. Others agreed.' }];
    it('grounds designed blocks against the catalog: an uncited quote degrades, a cited exact one stays', () => {
        const q = { kind: 'pattern', pattern: 'quote', quotes: [{ text: { text: 'We waited two days for the depot to open.', evidenceIds: ['e1'] } }, { text: { text: 'We waited a week', evidenceIds: ['e1'] } }] };
        const out = groundDesignedPattern(q as never, spans);
        expect(out.map((b) => b.kind)).toEqual(['pattern', 'paragraph']);
        const uncited = { kind: 'pattern', pattern: 'quote', quotes: [{ text: { text: 'We waited two days for the depot to open.' } }] };
        expect(groundDesignedPattern(uncited as never, spans).map((b) => b.kind)).toEqual(['paragraph']);
    });

    it('runs through the designer pass: grounded-only turns an uncited risk matrix into a table, always keeps it', async () => {
        const sb = validateStoryboard({ schemaVersion: 1, thesis: 'The rollout carries three risks', slides: [{ ...risks, evidence_span_ids: ['e1'] }] });
        if (!sb.ok) throw new Error(sb.error);
        const e = entry(risks, 'risk-matrix')!;
        const answer = { answers: [{ slideId: 'r1', outcome: 'pattern', entryId: e.id, slots: { risks: [
            { itemRef: 'r1.s1', label: 'Supplier delay', likelihood: 'high', impact: 'medium' },
            { itemRef: 'r1.s2', label: 'Staff churn', likelihood: 'low', impact: 'high' },
            { itemRef: 'r1.s3', label: 'Weak demand', likelihood: 'medium', impact: 'low' },
        ] } }] };
        const llm = vi.fn().mockResolvedValue(ok(JSON.stringify(answer))) as unknown as DesignerLlm;
        const run = async (mode: 'always' | 'grounded-only', catalog: EvidenceSpan[]) => {
            const r = await runDesignerPass(sb.value, catalog, on, { llm, budget: new CallBudget(2), translate: { judgementVisuals: mode } });
            if (!r.ok) throw new Error(r.error);
            return r.value.deck.slides.find((s) => s.id === 'r1')!.blocks.map((b) => b.kind);
        };
        // The slide cites e1, which the catalog holds: resolvable, so grounded-only keeps the matrix.
        expect(await run('grounded-only', spans)).toEqual(['pattern']);
        // The span is not in the catalog: nothing resolves, so the table of the risks replaces it.
        expect(await run('grounded-only', [{ id: 'zz', source_ref: 'x', text: 'other' }])).toEqual(['table']);
        expect(await run('always', [{ id: 'zz', source_ref: 'x', text: 'other' }])).toEqual(['pattern']);
    });
});
