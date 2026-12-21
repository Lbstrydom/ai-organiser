import { describe, it, expect, vi } from 'vitest';
import { validateStoryboard } from '../src/services/presentationIr/consultantStoryboard';
import { CallBudget, runDesignerPass } from '../src/services/presentationIr/designerPass';
import type { DesignerLlm } from '../src/services/presentationIr/designerPass';
import { validateDeckIr, IR_SCHEMA_VERSION_PATTERNS } from '../src/services/presentationIr/slideIr';
import { ok } from '../src/core/result';
import type { StoryboardSlide } from '../src/services/presentationIr/consultantStoryboard';
import { resolvePolicy } from '../src/services/presentationIr/featurePolicy';
import { slideItems } from '../src/services/presentationIr/designerItems';
import { buildSlideMenu } from '../src/services/presentationIr/designerMenu';
import type { MenuEntry } from '../src/services/presentationIr/designerMenu';
import { acceptPatternAnswer, statusStated } from '../src/services/presentationIr/designerPatterns';
import { slideNumbers } from '../src/services/presentationIr/designerPass';
import { buildDesignerStablePrefix } from '../src/services/presentationIr/designerPrompts';
import { parsePatternBlock } from '../src/services/presentationIr/patternBlocks';

const on = resolvePolicy({ framework: true }, { planMode: 'storyline' }).policy;
const noPatterns = resolvePolicy({ framework: true, overrides: { patterns: false } }, { planMode: 'storyline' }).policy;

const base = { evidence_span_ids: ['e1'], suggested_visual: 'bullets' as const };

const steps: StoryboardSlide = {
    ...base, id: 's1', role: 'recommendation', action_title: 'A four-step rollout gets Brightwell live by spring',
    core_message: 'First, map the depots. Then, rank the depots by cost. Next, pilot the top two depots. Finally, roll out to every region.',
    visual_data: { type: 'bullets' },
};
const status: StoryboardSlide = {
    ...base, id: 's2', role: 'context', action_title: 'Two of three workstreams are on track',
    core_message: 'Depot mapping is on track. Pricing is at risk after the supplier delay. Training is done.',
    visual_data: { type: 'bullets' },
};
const options: StoryboardSlide = {
    ...base, id: 's3', role: 'recommendation', action_title: 'Lease the northern depot rather than build',
    core_message: 'Leasing is faster and cheaper up front.', suggested_visual: 'table',
    visual_data: { type: 'table', columns: ['Option', 'Speed', 'Cost'], rows: [
        { cells: [{ text: 'Lease the northern depot' }, { text: 'Live in 3 months' }, { text: 'Low up-front cost' }] },
        { cells: [{ text: 'Build a new depot' }, { text: 'Live in 18 months' }, { text: 'High up-front cost' }] },
    ] },
};
const fromTo: StoryboardSlide = {
    ...base, id: 's4', role: 'insight', action_title: 'The new model shifts planning from monthly to weekly',
    core_message: 'Three habits change.', suggested_visual: 'table',
    visual_data: { type: 'table', columns: ['Today', 'Target'], rows: [
        { cells: [{ text: 'Monthly planning' }, { text: 'Weekly planning' }] },
        { cells: [{ text: 'Paper orders' }, { text: 'Digital orders' }] },
    ] },
};
const kpis: StoryboardSlide = {
    ...base, id: 's5', role: 'proof', action_title: 'All three depots grew sales, North by 15%',
    core_message: 'North grew 15% on last year.', suggested_visual: 'bar',
    visual_data: { type: 'bar', unit: 'units', items: [
        { label: 'North', value: 42, evidence_span_id: 'e1' },
        { label: 'South', value: 30, evidence_span_id: 'e1' },
        { label: 'West', value: 12, evidence_span_id: 'e1' },
    ] },
};

function entryFor(slide: StoryboardSlide, id: string, policy = on): MenuEntry | undefined {
    return buildSlideMenu(slide, slideItems(slide), policy).find((m) => m.patternId === id);
}

function accept(slide: StoryboardSlide, patternId: string, slots: Record<string, unknown>) {
    const entry = entryFor(slide, patternId);
    if (!entry) throw new Error(`no ${patternId} entry`);
    const items = slideItems(slide);
    return acceptPatternAnswer({ slideId: slide.id, outcome: 'pattern', entryId: entry.id, slots }, entry, items, slideNumbers(slide, items), slide);
}

describe('pattern menu entries', () => {
    it('offers a pattern only while patterns are on', () => {
        expect(entryFor(steps, 'chevron-process')).toBeDefined();
        expect(entryFor(steps, 'chevron-process', noPatterns)).toBeUndefined();
    });

    it('offers next steps only on a recommendation slide', () => {
        expect(entryFor(steps, 'next-steps')).toBeDefined();
        expect(entryFor({ ...steps, role: 'context' }, 'next-steps')).toBeUndefined();
    });

    it('offers status cards only when the sentences state statuses', () => {
        expect(entryFor(status, 'status-cards')).toBeDefined();
        expect(entryFor(steps, 'status-cards')).toBeUndefined();
    });

    it('offers from-to for a two-column table and options only when the title names one', () => {
        expect(entryFor(fromTo, 'from-to')).toBeDefined();
        expect(entryFor(options, 'options-recommendation')).toBeDefined();
        expect(entryFor({ ...options, action_title: 'Two ways to add depot capacity' }, 'options-recommendation')).toBeUndefined();
    });

    it('offers a KPI row only when the slide states a change', () => {
        expect(entryFor(kpis, 'kpi-row')).toBeDefined();
        expect(entryFor({ ...kpis, action_title: 'Sales by depot', core_message: 'North sells the most.' }, 'kpi-row')).toBeUndefined();
    });

    it('states the pattern rules in the designer prefix only while patterns are on', () => {
        expect(buildDesignerStablePrefix(on)).toContain('A pattern answer fills');
        expect(buildDesignerStablePrefix(noPatterns)).not.toContain('A pattern answer fills');
    });
});

describe('pattern acceptance', () => {
    it('builds a chevron from every sentence in order, with a checked shorter label', () => {
        const res = accept(steps, 'chevron-process', { steps: [
            { itemRef: 's1.s1' }, { itemRef: 's1.s2', label: 'Rank depots by cost' }, { itemRef: 's1.s3', label: 'Pilot top two depots' }, { itemRef: 's1.s4', label: 'Roll out to every region' },
        ] });
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        const block = parsePatternBlock(res.value.block);
        expect(block?.pattern).toBe('chevron-process');
        if (block?.pattern !== 'chevron-process') return;
        expect(block.steps.map((s) => s.label.text)).toEqual(['First, map the depots.', 'Rank depots by cost', 'Pilot top two depots', 'Roll out to every region']);
        expect(block.steps[1].detail?.text).toBe('Then, rank the depots by cost.');
        expect(res.value.consumesSentences).toBe(true);
    });

    it('refuses a label with new wording, a reorder, a repeat and a foreign item', () => {
        expect(accept(steps, 'chevron-process', { steps: [{ itemRef: 's1.s2', label: 'Rank sites by margin' }] })).toEqual({ ok: false, error: 'new-wording' });
        expect(accept(steps, 'chevron-process', { steps: [{ itemRef: 's1.s3', label: 'Pilot top two depots' }, { itemRef: 's1.s2', label: 'Rank depots by cost' }] })).toEqual({ ok: false, error: 'reordered' });
        expect(accept(steps, 'chevron-process', { steps: [{ itemRef: 's1.s1' }, { itemRef: 's1.s1' }] })).toEqual({ ok: false, error: 'duplicate-item' });
        expect(accept(steps, 'chevron-process', { steps: [{ itemRef: 's9.s1' }] })).toEqual({ ok: false, error: 'foreign-item' });
    });

    it('refuses a label number the item does not state', () => {
        expect(accept(steps, 'chevron-process', { steps: [{ itemRef: 's1.s1' }, { itemRef: 's1.s2', label: 'Rank depots by cost' }, { itemRef: 's1.s3', label: 'Pilot top 3 depots' }, { itemRef: 's1.s4', label: 'Roll out to every region' }] })).toEqual({ ok: false, error: 'invented-number' });
    });

    it('refuses an over-long sentence with no shorter label', () => {
        expect(accept(steps, 'chevron-process', { steps: [] })).toEqual({ ok: false, error: 'over-budget' });
    });

    it('accepts a stated status and refuses an invented one', () => {
        const good = accept(status, 'status-cards', { cards: [
            { itemRef: 's2.s1', label: 'Depot mapping', status: 'on-track' },
            { itemRef: 's2.s2', label: 'Pricing', status: 'at-risk' },
            { itemRef: 's2.s3', label: 'Training', status: 'done' },
        ] });
        expect(good.ok).toBe(true);
        expect(accept(status, 'status-cards', { cards: [{ itemRef: 's2.s1', label: 'Depot mapping', status: 'off-track' }] })).toEqual({ ok: false, error: 'invented-status' });
        expect(accept(status, 'status-cards', { cards: [{ itemRef: 's2.s1', label: 'Depot mapping', status: 'green-ish' }] })).toEqual({ ok: false, error: 'invented-status' });
    });

    it('recommends only the option the title names', () => {
        const res = accept(options, 'options-recommendation', { recommended: [{ itemRef: 's3.r1' }] });
        expect(res.ok).toBe(true);
        if (res.ok) {
            const b = parsePatternBlock(res.value.block);
            expect(b?.pattern === 'options-recommendation' && b.options.map((o) => !!o.recommended)).toEqual([true, false]);
        }
        expect(accept(options, 'options-recommendation', { recommended: [{ itemRef: 's3.r2' }] })).toEqual({ ok: false, error: 'not-the-recommendation' });
        expect(accept(options, 'options-recommendation', {})).toEqual({ ok: false, error: 'missing-recommendation' });
    });

    it('builds from-to from the table as written', () => {
        const res = accept(fromTo, 'from-to', {});
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        const b = parsePatternBlock(res.value.block);
        expect(b?.pattern === 'from-to' && b.rows.map((r) => [r.from.text, r.to.text])).toEqual([['Monthly planning', 'Weekly planning'], ['Paper orders', 'Digital orders']]);
    });

    it('needs a stated change on every KPI tile', () => {
        const tile = (ref: string) => ({ itemRef: ref, delta: '+15%', direction: 'up' });
        expect(accept(kpis, 'kpi-row', { tiles: [tile('s5.r1'), tile('s5.r2'), tile('s5.r3')] }).ok).toBe(true);
        expect(accept(kpis, 'kpi-row', { tiles: [tile('s5.r1'), tile('s5.r2')] })).toEqual({ ok: false, error: 'missing-delta' });
        expect(accept(kpis, 'kpi-row', { tiles: [{ ...tile('s5.r1'), delta: '+20%' }, tile('s5.r2'), tile('s5.r3')] })).toEqual({ ok: false, error: 'invented-number' });
        expect(accept(kpis, 'kpi-row', { tiles: [{ ...tile('s5.r1'), direction: 'sideways' }, tile('s5.r2'), tile('s5.r3')] })).toEqual({ ok: false, error: 'bad-direction' });
    });

    it('splits pros and cons using every sentence once', () => {
        const slide: StoryboardSlide = { ...steps, id: 's6', role: 'insight', action_title: 'Leasing is faster but costs more over time', core_message: 'Leasing is live in three months. Leasing avoids capital spend. Leasing costs more over ten years.' };
        const res = accept(slide, 'pros-cons', { pros: [{ itemRef: 's6.s1' }, { itemRef: 's6.s2' }], cons: [{ itemRef: 's6.s3' }] });
        expect(res.ok).toBe(true);
        expect(accept(slide, 'pros-cons', { pros: [{ itemRef: 's6.s1' }], cons: [{ itemRef: 's6.s3' }] })).toEqual({ ok: false, error: 'missing-item' });
    });

    it('refuses a slot the entry does not have', () => {
        expect(accept(steps, 'chevron-process', { bogus: [] })).toEqual({ ok: false, error: 'unknown-slot' });
    });
});

describe('status vocabulary', () => {
    it('matches the word or a declared synonym as whole words', () => {
        expect(statusStated('at-risk', 'Pricing is slipping.')).toBe(true);
        expect(statusStated('done', 'Training is complete.')).toBe(true);
        expect(statusStated('done', 'Training is incomplete.')).toBe(false);
    });
});

describe('pattern answer through the designer pass', () => {
    it('puts the pattern block on the slide and marks the deck as a pattern deck', async () => {
        const v = validateStoryboard({ schemaVersion: 1, thesis: 'Brightwell should roll out the new depot model', slides: [steps, status] });
        if (!v.ok) throw new Error(v.error);
        const entry = entryFor(steps, 'chevron-process')!;
        const answer = { answers: [
            { slideId: 's1', outcome: 'pattern', entryId: entry.id, slots: { steps: [
                { itemRef: 's1.s1' }, { itemRef: 's1.s2', label: 'Rank depots by cost' }, { itemRef: 's1.s3', label: 'Pilot top two depots' }, { itemRef: 's1.s4', label: 'Roll out to every region' },
            ] } },
            { slideId: 's2', outcome: 'keep' },
        ] };
        const llm = vi.fn().mockResolvedValue(ok(JSON.stringify(answer))) as unknown as DesignerLlm;
        const r = await runDesignerPass(v.value, [{ id: 'e1', source_ref: 'Notes/Plan.md', text: 'plan' }], on, { llm, budget: new CallBudget(2) });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const s1 = r.value.deck.slides.find((s) => s.id === 's1')!;
        expect(s1.blocks.map((b) => b.kind)).toEqual(['pattern']);
        expect(r.value.deck.schemaVersion).toBe(IR_SCHEMA_VERSION_PATTERNS);
        expect(validateDeckIr(r.value.deck).ok).toBe(true);
    });
});

describe('pattern block shape rules', () => {
    it('keeps only the first of several recommended options', () => {
        const b = parsePatternBlock({ kind: 'pattern', pattern: 'options-recommendation', options: [
            { name: 'Lease', points: ['Fast'], recommended: true }, { name: 'Build', points: ['Slow'], recommended: true },
        ] });
        expect(b?.pattern === 'options-recommendation' && b.options.map((o) => !!o.recommended)).toEqual([true, false]);
    });

    it('keeps a comparison cell that has no option name in the fallback table', async () => {
        const { patternFallback } = await import('../src/services/presentationIr/patternBlocks');
        const b = parsePatternBlock({ kind: 'pattern', pattern: 'comparison-columns', options: ['A', 'B'], attributes: [
            { label: 'Speed', cells: ['Fast', 'Slow', 'Very slow'] }, { label: 'Cost', cells: ['Low', 'High'] },
        ] });
        const fb = b ? patternFallback(b) : [];
        expect(JSON.stringify(fb)).toContain('Very slow');
    });
});
