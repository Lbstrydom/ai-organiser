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
    core_message: 'North grew 15% on last year. South grew 10%. West fell 5%.', suggested_visual: 'bar',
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
        // A rejected option is not the recommendation.
        expect(entryFor({ ...options, action_title: 'Reject build a new depot' }, 'options-recommendation')).toBeUndefined();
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

    it('needs a change stated for every KPI tile, in its direction', () => {
        const tiles = [{ itemRef: 's5.r1', delta: '+15%', direction: 'up' }, { itemRef: 's5.r2', delta: '+10%', direction: 'up' }, { itemRef: 's5.r3', delta: '-5%', direction: 'down' }];
        expect(accept(kpis, 'kpi-row', { tiles }).ok).toBe(true);
        expect(accept(kpis, 'kpi-row', { tiles: tiles.slice(0, 2) })).toEqual({ ok: false, error: 'missing-delta' });
        expect(accept(kpis, 'kpi-row', { tiles: [{ ...tiles[0], delta: '+20%' }, tiles[1], tiles[2]] })).toEqual({ ok: false, error: 'invented-number' });
        expect(accept(kpis, 'kpi-row', { tiles: [{ ...tiles[0], direction: 'sideways' }, tiles[1], tiles[2]] })).toEqual({ ok: false, error: 'bad-direction' });
        // South's change pinned on North: the number is on the slide, but not for North.
        expect(accept(kpis, 'kpi-row', { tiles: [{ ...tiles[0], delta: '+10%' }, tiles[1], tiles[2]] })).toEqual({ ok: false, error: 'unstated-change' });
        // West fell: an "up" arrow contradicts the wording.
        expect(accept(kpis, 'kpi-row', { tiles: [tiles[0], tiles[1], { ...tiles[2], direction: 'up' }] })).toEqual({ ok: false, error: 'bad-direction' });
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
        expect(statusStated('on-track', 'Migration is not on track.')).toBe(false);
        expect(statusStated('on-track', 'Migration is no longer on track.')).toBe(false);
        expect(statusStated('on-track', 'Mapping has no blockers and is on track.')).toBe(true);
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
        expect(validateDeckIr(r.value.deck, { policy: null }).ok).toBe(true);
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

describe('round-1 audit regressions', () => {
    it('shows a next step as written, never a shorter label', () => {
        expect(accept(steps, 'next-steps', { steps: [{ itemRef: 's1.s1' }, { itemRef: 's1.s2', label: 'Rank depots' }] })).toEqual({ ok: false, error: 'new-wording' });
        const res = accept(steps, 'next-steps', {});
        expect(res.ok).toBe(true);
        if (res.ok) {
            const b = parsePatternBlock(res.value.block);
            expect(b?.pattern === 'next-steps' && b.steps.map((x) => x.action.text)).toEqual(splitAll(steps.core_message));
        }
    });

    it('recommends the chosen option, not the rejected one', async () => {
        const { recommendedOption } = await import('../src/services/presentationIr/designerPatterns');
        expect(recommendedOption(['Legacy platform', 'Cloud platform'], 'Reject Legacy platform and choose Cloud platform')).toBe(1);
        expect(recommendedOption(['Legacy platform', 'Cloud platform'], 'Choose Cloud platform over Legacy platform')).toBe(1);
        expect(recommendedOption(['Legacy platform', 'Cloud platform'], 'Legacy platform and Cloud platform both work')).toBeNull();
    });
});

function splitAll(text: string): string[] {
    return text.split(/(?<=\.)\s+/);
}

describe('loose pattern fallback (audit B-r1 H3/H7/H14)', () => {
    it('keeps every entry, with its status and recommendation marks', async () => {
        const { normalisePatternBlock } = await import('../src/services/presentationIr/patternBlocks');
        const steps = Array.from({ length: 14 }, (_, i) => ({ action: `Action ${i + 1}`, owner: 'Ops', date: 'May' }));
        const n = normalisePatternBlock({ kind: 'pattern', pattern: 'next-steps', steps });
        const items = n.fallback.flatMap((b) => (b.kind === 'bullets' ? b.items : []));
        expect(items).toHaveLength(14);
        expect(items[13]).toBe('Action 14 — Ops — May');
        expect(n.fallback.every((b) => b.kind !== 'bullets' || b.items.length <= 12)).toBe(true);
        const cards = normalisePatternBlock({ kind: 'pattern', pattern: 'status-cards', stray: 1, cards: [{ title: 'Pricing', status: 'off-track' }, { title: 'Training', status: 'done' }] });
        const text = JSON.stringify(cards.fallback);
        expect(text).toMatch(/Pricing — Off track/i);
        const opts = normalisePatternBlock({ kind: 'pattern', pattern: 'options-recommendation', stray: 1, options: [{ name: 'Lease', points: ['Fast'], recommended: true }, { name: 'Build', points: ['Slow'] }] });
        expect(JSON.stringify(opts.fallback)).toContain('Lease — Fast — recommended');
    });
});

describe('KPI change for the right tile (audit B-r2 H1)', () => {
    it('does not lend one tile another tile\'s change through a shared word', () => {
        const slide: StoryboardSlide = {
            ...base, id: 's7', role: 'proof', action_title: 'North revenue led the quarter', suggested_visual: 'bar',
            core_message: 'North revenue grew 5%. South revenue was flat. Costs fell 2%.',
            visual_data: { type: 'bar', unit: 'm', items: [
                { label: 'North revenue', value: 40, evidence_span_id: 'e1' },
                { label: 'South revenue', value: 30, evidence_span_id: 'e1' },
                { label: 'Costs', value: 20, evidence_span_id: 'e1' },
            ] },
        };
        const res = accept(slide, 'kpi-row', { tiles: [
            { itemRef: 's7.r1', delta: '+5%', direction: 'up' },
            { itemRef: 's7.r2', delta: '+5%', direction: 'up' },
            { itemRef: 's7.r3', delta: '-2%', direction: 'down' },
        ] });
        expect(res).toEqual({ ok: false, error: 'unstated-change' });
    });
});

describe('KPI change per clause (audit B-r3 H1)', () => {
    it('does not lend one clause\'s change to another tile in the same sentence', () => {
        const slide: StoryboardSlide = {
            ...base, id: 's8', role: 'proof', action_title: 'North revenue led the quarter', suggested_visual: 'bar',
            core_message: 'North revenue grew 5%, while South revenue grew 2%. Cost fell 1%.',
            visual_data: { type: 'bar', unit: 'm', items: [
                { label: 'North revenue', value: 40, evidence_span_id: 'e1' },
                { label: 'South revenue', value: 30, evidence_span_id: 'e1' },
                { label: 'Cost', value: 20, evidence_span_id: 'e1' },
            ] },
        };
        const res = accept(slide, 'kpi-row', { tiles: [
            { itemRef: 's8.r1', delta: '+5%', direction: 'up' },
            { itemRef: 's8.r2', delta: '+5%', direction: 'up' },
            { itemRef: 's8.r3', delta: '-1%', direction: 'down' },
        ] });
        expect(res).toEqual({ ok: false, error: 'unstated-change' });
    });
});

describe('loose fallback line length (audit B-r3 H2)', () => {
    it('never emits a line longer than the IR allows', async () => {
        const { normalisePatternBlock } = await import('../src/services/presentationIr/patternBlocks');
        const long = 'x'.repeat(400);
        const n = normalisePatternBlock({ kind: 'pattern', pattern: 'options-recommendation', options: [{ name: long, points: Array(6).fill(long) }] });
        const items = n.fallback.flatMap((b) => (b.kind === 'bullets' ? b.items : []));
        expect(items.length).toBe(7);
        expect(items.every((t) => t.length <= 2048)).toBe(true);
    });
});

describe('audit B-r4 regressions', () => {
    it('reads "A grew 5% and B grew 2%" as two claims (H1)', () => {
        const slide: StoryboardSlide = {
            ...base, id: 's9', role: 'proof', action_title: 'North revenue led the quarter', suggested_visual: 'bar',
            core_message: 'North revenue grew 5% and South revenue grew 2%. Cost fell 1%.',
            visual_data: { type: 'bar', unit: 'm', items: [
                { label: 'North revenue', value: 40, evidence_span_id: 'e1' },
                { label: 'South revenue', value: 30, evidence_span_id: 'e1' },
                { label: 'Cost', value: 20, evidence_span_id: 'e1' },
            ] },
        };
        const res = accept(slide, 'kpi-row', { tiles: [
            { itemRef: 's9.r1', delta: '+5%', direction: 'up' },
            { itemRef: 's9.r2', delta: '+5%', direction: 'up' },
            { itemRef: 's9.r3', delta: '-1%', direction: 'down' },
        ] });
        expect(res).toEqual({ ok: false, error: 'unstated-change' });
    });

    it('does not take a name followed by a negation as the recommendation (H3)', async () => {
        const { recommendedOption } = await import('../src/services/presentationIr/designerPatterns');
        expect(recommendedOption(['Alpha', 'Beta'], 'Alpha is not recommended')).toBeNull();
        expect(recommendedOption(['Alpha', 'Beta'], 'Beta is the better route; Alpha was rejected')).toBe(1);
    });
});

describe('audit B-r5 regressions', () => {
    it('does not take a negated change as stated (H1)', () => {
        const slide: StoryboardSlide = {
            ...base, id: 's10', role: 'proof', action_title: 'South revenue led the quarter', suggested_visual: 'bar',
            core_message: 'North revenue did not grow 5%. South revenue grew 2%. West revenue grew 3%.',
            visual_data: { type: 'bar', unit: 'm', items: [
                { label: 'North revenue', value: 40, evidence_span_id: 'e1' },
                { label: 'South revenue', value: 30, evidence_span_id: 'e1' },
                { label: 'West revenue', value: 20, evidence_span_id: 'e1' },
            ] },
        };
        const res = accept(slide, 'kpi-row', { tiles: [
            { itemRef: 's10.r1', delta: '+5%', direction: 'up' },
            { itemRef: 's10.r2', delta: '+2%', direction: 'up' },
            { itemRef: 's10.r3', delta: '+3%', direction: 'up' },
        ] });
        expect(res).toEqual({ ok: false, error: 'unstated-change' });
    });

    it('keeps a KPI direction in the loose fallback (H2)', async () => {
        const { normalisePatternBlock } = await import('../src/services/presentationIr/patternBlocks');
        const tiles = Array.from({ length: 6 }, (_, i) => ({ value: `${80 + i}`, label: `Metric ${i}`, delta: '5%', direction: 'down' }));
        const n = normalisePatternBlock({ kind: 'pattern', pattern: 'kpi-row', tiles });
        expect(JSON.stringify(n.fallback)).toContain('5% — down');
    });
});

describe('final review B regressions', () => {
    it('does not read a share or a word like "green" as a change or a status', async () => {
        const slide: StoryboardSlide = {
            ...base, id: 's11', role: 'proof', action_title: 'North revenue led the quarter', suggested_visual: 'bar',
            core_message: 'North revenue share was 5% of group. South revenue grew 2%. West revenue grew 3%.',
            visual_data: { type: 'bar', unit: 'm', items: [
                { label: 'North revenue', value: 40, evidence_span_id: 'e1' },
                { label: 'South revenue', value: 30, evidence_span_id: 'e1' },
                { label: 'West revenue', value: 20, evidence_span_id: 'e1' },
            ] },
        };
        const res = accept(slide, 'kpi-row', { tiles: [
            { itemRef: 's11.r1', delta: '+5%', direction: 'up' },
            { itemRef: 's11.r2', delta: '+2%', direction: 'up' },
            { itemRef: 's11.r3', delta: '+3%', direction: 'up' },
        ] });
        expect(res).toEqual({ ok: false, error: 'unstated-change' });
        const synonyms = (await import('../src/services/presentationIr/data/status-synonyms.json')).default.synonyms as Record<string, string[]>;
        expect(Object.values(synonyms).flat()).not.toContain('green');
    });
});
