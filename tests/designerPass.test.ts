import { describe, it, expect, vi } from 'vitest';
import type { ConsultantStoryboard, StoryboardSlide } from '../src/services/presentationIr/consultantStoryboard';
import { validateStoryboard } from '../src/services/presentationIr/consultantStoryboard';
import { resolvePolicy, POLICY_ALL_OFF } from '../src/services/presentationIr/featurePolicy';
import {
    CallBudget, runDesignerPass, planSlides, planDesignerBatches, designerCallCeiling, parseDesignerAnswers,
    acceptAnswer, MAX_SLIDES_PER_BATCH,
} from '../src/services/presentationIr/designerPass';
import type { DesignerLlm } from '../src/services/presentationIr/designerPass';
import { buildDesignerStablePrefix } from '../src/services/presentationIr/designerPrompts';
import { slideItems, splitSentences } from '../src/services/presentationIr/designerItems';
import { buildStorylineDeck } from '../src/services/chat/slideDesignerStage';
import { deckRepairCalls } from '../src/services/presentationIr/autoRepair';
import { buildDeckFromStoryboard } from '../src/services/chat/consultantStoryboardPipeline';
import { ok, err } from '../src/core/result';

const on = resolvePolicy({ framework: true }, { planMode: 'storyline' }).policy;

const steps: StoryboardSlide = {
    id: 's1', role: 'recommendation', action_title: 'A four-step rollout gets Brightwell live by spring',
    core_message: 'First, map the depots. Then, rank the depots by cost. Next, pilot the top two depots. Finally, roll out to every region.',
    evidence_span_ids: [], suggested_visual: 'bullets', visual_data: { type: 'bullets' },
};
const bars: StoryboardSlide = {
    id: 's2', role: 'insight', action_title: 'North leads sales at 42 units',
    core_message: 'North sells the most.',
    evidence_span_ids: ['e1'], suggested_visual: 'bar',
    visual_data: { type: 'bar', unit: 'units', items: [
        { label: 'North', value: 42, evidence_span_id: 'e1' },
        { label: 'South', value: 30, evidence_span_id: 'e1' },
        { label: 'West', value: 12, evidence_span_id: 'e1' },
    ] },
};

function storyboard(slides: StoryboardSlide[] = [steps, bars]): ConsultantStoryboard {
    const v = validateStoryboard({ schemaVersion: 1, thesis: 'Brightwell should roll out the new depot model', slides });
    if (!v.ok) throw new Error(v.error);
    return v.value;
}

const catalog = [{ id: 'e1', source_ref: 'Notes/Sales.md', text: 'North 42 units, South 30 units, West 12 units' }];

function llmReturning(...replies: string[]): DesignerLlm & ReturnType<typeof vi.fn> {
    const fn = vi.fn();
    for (const r of replies) fn.mockResolvedValueOnce(ok(r));
    fn.mockResolvedValue(err('no more replies'));
    return fn as unknown as DesignerLlm & ReturnType<typeof vi.fn>;
}

describe('designer items', () => {
    it('splits a core message into sentences, keeping abbreviations together', () => {
        expect(splitSentences('Costs fell, e.g. on freight. Margins rose. Done.')).toEqual(['Costs fell, e.g. on freight.', 'Margins rose.', 'Done.']);
    });

    it('gives every sentence and row a stable positional id', () => {
        const ids = slideItems(storyboard().slides[1]).map((i) => i.itemId);
        expect(ids).toEqual(['s2.s1', 's2.r1', 's2.r2', 's2.r3']);
        expect(slideItems(storyboard().slides[1]).map((i) => i.itemId)).toEqual(ids);
    });
});

describe('designer menu and batches', () => {
    it('offers a process for ordered steps and never the outline\'s own visual', () => {
        const [p1, p2] = planSlides(storyboard(), on);
        expect(p1.menu.map((m) => m.irKind)).toContain('process-flow');
        expect(p2.menu.map((m) => m.irKind)).not.toContain('bar-chart');
        expect(p2.menu.map((m) => m.irKind)).toContain('table');
    });

    it('offers nothing while the designer is off', () => {
        expect(planSlides(storyboard(), POLICY_ALL_OFF).every((p) => p.menu.length === 0)).toBe(true);
    });

    it('packs slides in deck order, at most 8 per batch', () => {
        const many = Array.from({ length: 20 }, (_, i) => ({ ...steps, id: `p${i}` }));
        const plan = planDesignerBatches(planSlides(storyboard(many), on));
        expect(plan.batches.map((b) => b.length)).toEqual([MAX_SLIDES_PER_BATCH, MAX_SLIDES_PER_BATCH, 4]);
        expect(plan.batches.flat()).toEqual(many.map((s) => s.id));
        expect(designerCallCeiling(plan)).toBe(6);
    });

    it('keeps the stable prefix byte-identical across calls', () => {
        expect(buildDesignerStablePrefix(on)).toBe(buildDesignerStablePrefix(on));
        expect(buildDesignerStablePrefix(on)).not.toMatch(/s1|s2|\d{4}-\d{2}/);
    });
});

describe('answer parsing and acceptance', () => {
    it('reads an answer list and drops malformed answers', () => {
        const r = parseDesignerAnswers('{"answers":[{"slideId":"s1","outcome":"keep"},{"outcome":"visual"},{"slideId":"s2","outcome":"visual","entryId":"table"}]}');
        expect(r.ok && r.value).toEqual([{ slideId: 's1', outcome: 'keep' }, { slideId: 's2', outcome: 'visual', entryId: 'table' }]);
        expect(parseDesignerAnswers('no json here').ok).toBe(false);
    });

    it('refuses an entry that is not on the slide\'s menu', () => {
        const [, p2] = planSlides(storyboard(), on);
        expect(acceptAnswer({ slideId: 's2', outcome: 'visual', entryId: 'waterfall' }, p2).refused).toBe('off-menu');
    });

    it('refuses a header that cites a number the slide does not state', () => {
        const [, p2] = planSlides(storyboard(), on);
        const table = p2.menu.find((m) => m.irKind === 'table')!;
        expect(acceptAnswer({ slideId: 's2', outcome: 'visual', entryId: table.id, exhibitHeader: 'Sales up 99%' }, p2).refused).toBe('invented-number');
        expect(acceptAnswer({ slideId: 's2', outcome: 'visual', entryId: table.id, exhibitHeader: 'North at 42 units' }, p2).refused).toBeUndefined();
    });

    it('refuses a split the menu does not need, or one at a foreign item', () => {
        const [p1] = planSlides(storyboard(), on);
        expect(acceptAnswer({ slideId: 's1', outcome: 'split', reason: 'long', splitAfterItemRef: 's1.s2' }, p1).refused).toBe('split-not-needed');
        expect(acceptAnswer({ slideId: 's1', outcome: 'split', reason: 'long', splitAfterItemRef: 's9.s1' }, p1).refused).toBe('foreign-item');
    });
});

describe('runDesignerPass', () => {
    it('builds a process from ordered steps and replaces the paragraph', async () => {
        const sb = storyboard();
        const flow = planSlides(sb, on)[0].menu.find((m) => m.irKind === 'process-flow')!;
        const llm = llmReturning(JSON.stringify({ answers: [{ slideId: 's1', outcome: 'visual', entryId: flow.id }, { slideId: 's2', outcome: 'keep' }] }));
        const r = await runDesignerPass(sb, catalog, on, { llm, budget: new CallBudget(2) });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const s1 = r.value.deck.slides.find((s) => s.id === 's1')!;
        expect(s1.blocks.map((b) => b.kind)).toEqual(['process-flow']);
        expect(s1.blocks[0].kind === 'process-flow' && s1.blocks[0].steps).toHaveLength(4);
        expect(r.value.outcome.accepted).toEqual([{ slideId: 's1', choice: flow.id }]);
        // The kept slide is exactly what the deterministic build makes.
        const base = buildDeckFromStoryboard(sb, catalog, { judgementVisuals: 'grounded-only' });
        expect(base.ok && r.value.deck.slides.find((s) => s.id === 's2')).toEqual(base.ok && base.value.slides.find((s) => s.id === 's2'));
    });

    it('keeps the outline visual for a refused answer and records a shadow finding', async () => {
        const llm = llmReturning(JSON.stringify({ answers: [{ slideId: 's2', outcome: 'visual', entryId: 'not-a-thing' }] }));
        const r = await runDesignerPass(storyboard(), catalog, on, { llm, budget: new CallBudget(2) });
        expect(r.ok && r.value.outcome.refused).toEqual([{ slideId: 's2', reason: 'off-menu' }]);
        expect(r.ok && r.value.outcome.findings[0]).toMatchObject({ ruleId: 'designer-answer-refused', status: 'shadow' });
        expect(r.ok && r.value.deck.slides.find((s) => s.id === 's2')!.blocks.map((b) => b.kind)).toEqual(['paragraph', 'bar-chart']);
    });

    it('repairs one unreadable answer, then skips the pass on a second failure', async () => {
        const repaired = llmReturning('nonsense', JSON.stringify({ answers: [] }));
        const r1 = await runDesignerPass(storyboard(), catalog, on, { llm: repaired, budget: new CallBudget(2) });
        expect(r1.ok).toBe(true);
        expect(repaired).toHaveBeenCalledTimes(2);

        const broken = llmReturning('nonsense', 'still nonsense');
        expect((await runDesignerPass(storyboard(), catalog, on, { llm: broken, budget: new CallBudget(2) })).ok).toBe(false);
    });

    it('never makes more calls than the budget allows', async () => {
        const llm = llmReturning('nonsense', 'nonsense');
        const r = await runDesignerPass(storyboard(), catalog, on, { llm, budget: new CallBudget(1) });
        expect(r.ok).toBe(false);
        expect(llm).toHaveBeenCalledTimes(1);
    });
});

describe('buildStorylineDeck', () => {
    it('with every member off is exactly the deterministic build, with no checks', async () => {
        const sb = storyboard();
        const r = await buildStorylineDeck(sb, catalog, POLICY_ALL_OFF, { designer: llmReturning('{}') });
        const base = buildDeckFromStoryboard(sb, catalog);
        expect(r.ok && JSON.stringify(r.value.deck)).toBe(base.ok && JSON.stringify(base.value));
        expect(r.ok && r.value.findings).toEqual([]);
    });

    it('falls back to the outline visuals and says so when the designer fails', async () => {
        const sb = storyboard();
        const onCallCeiling = vi.fn();
        const r = await buildStorylineDeck(sb, catalog, on, { designer: llmReturning('x', 'y'), onCallCeiling });
        expect(r.ok && r.value.designerSkipped).toBeTruthy();
        // One batch + its repair, plus two deck repair rounds of at most two calls each (autoRepair on).
        expect(onCallCeiling).toHaveBeenCalledWith(2 + deckRepairCalls(on));
        const base = buildDeckFromStoryboard(sb, catalog, { judgementVisuals: 'grounded-only' });
        expect(r.ok && JSON.stringify(r.value.deck)).toBe(base.ok && JSON.stringify(base.value));
    });
});

describe('splitSentences (shared by the designer and the slide checks)', () => {
    it('keeps decimals, abbreviations and initials inside one sentence', async () => {
        const { splitSentences } = await import('../src/services/presentationIr/designerItems');
        expect(splitSentences('Sales hit $1.2bn in 2025. Costs fell, e.g. Freight. J. Smith agreed.'))
            .toEqual(['Sales hit $1.2bn in 2025.', 'Costs fell, e.g. Freight.', 'J. Smith agreed.']);
    });
    it('ends a sentence at every line break', async () => {
        const { splitSentences } = await import('../src/services/presentationIr/designerItems');
        expect(splitSentences('First point\nsecond point')).toEqual(['First point', 'second point']);
    });
});

describe('audit A-r1 regressions', () => {
    it('keeps an original slide id that merely looks like a continuation (H5)', async () => {
        const twin = { ...bars, id: 's2~2' };
        const llm = llmReturning(JSON.stringify({ answers: [] }));
        const r = await runDesignerPass(storyboard([steps, bars, twin]), catalog, on, { llm, budget: new CallBudget(2) });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const kept = r.value.deck.slides.find((s) => s.id === 's2~2');
        expect(kept?.storyboard_slide_id).toBe('s2~2');
    });

    it('never splits a waterfall, whose second half would need a derived start (H7)', () => {
        const fall: StoryboardSlide = {
            id: 'w1', role: 'insight', action_title: 'Costs fell from 100 to 70', core_message: 'Costs fell.',
            evidence_span_ids: ['e1'], suggested_visual: 'waterfall',
            visual_data: { type: 'waterfall', unit: 'k', base: { label: 'Start', value: 100, evidence_span_id: 'e1' }, deltas: Array.from({ length: 12 }, (_, i) => ({ label: `D${i + 1}`, value: -1, evidence_span_id: 'e1' })) },
        } as StoryboardSlide;
        const [p] = planSlides(storyboard([fall]), on);
        expect(acceptAnswer({ slideId: 'w1', outcome: 'split', reason: 'long', splitAfterItemRef: 'w1.r5' }, p).refused).toBe('bad-split');
    });

    it('offers no table that would drop a column (H4)', () => {
        const xs = Array.from({ length: 10 }, (_, i) => `Q${i + 1}`);
        const line: StoryboardSlide = {
            id: 'l1', role: 'insight', action_title: 'North outgrew South in every quarter', core_message: 'North grew faster.',
            evidence_span_ids: ['e1'], suggested_visual: 'line',
            visual_data: { type: 'line', series: ['North', 'South'].map((label) => ({ label, points: xs.map((x, i) => ({ x, y: i, evidence_span_id: 'e1' })) })) },
        } as StoryboardSlide;
        const [p] = planSlides(storyboard([line]), on);
        expect(p.menu.map((m) => m.irKind)).not.toContain('table');
    });
});
