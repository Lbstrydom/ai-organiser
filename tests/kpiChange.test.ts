import { describe, it, expect } from 'vitest';
import { changeInTexts, changeInValue, tileChanges } from '../src/services/presentationIr/kpiChange';
import { outlineBlocks } from '../src/services/presentationIr/outlineBlocks';
import { outlineItems } from '../src/services/presentationIr/outlineItems';
import { validateStoryboard } from '../src/services/presentationIr/consultantStoryboard';
import type { ConsultantStoryboard } from '../src/services/presentationIr/consultantStoryboard';
import { runStoryboardChecks, splitSentences } from '../src/services/presentationIr/slideDefects';
import { auditStoryboard } from '../src/services/chat/consultantAuditService';
import { resolvePolicy } from '../src/services/presentationIr/featurePolicy';
import { CallBudget, planSlides, runDesignerPass } from '../src/services/presentationIr/designerPass';
import { buildDesignerBody, buildDesignerStablePrefix } from '../src/services/presentationIr/designerPrompts';
import { buildStoryboardPrompt } from '../src/services/presentationIr/storyboardPrompts';
import { VISUAL_CAPABILITIES } from '../src/services/presentationIr/visualCapabilities';
import { ok } from '../src/core/result';

const on = resolvePolicy({ framework: true }, { planMode: 'storyline' }).policy;
const sb = (points: string[], visual = 'none', title = 'Brightwell should act now'): ConsultantStoryboard => {
    const v = validateStoryboard({ schemaVersion: 1, thesis: 'Brightwell should act', slides: [{
        id: 's1', role: 'proof', action_title: title, evidence_span_ids: [], suggested_visual: visual, visual_data: { type: visual }, points: points.map((text) => ({ text })),
    }] });
    if (!v.ok) throw new Error(v.error);
    return v.value;
};

describe('a change written in the figure', () => {
    it.each([
        ['42% (+5 pts)', { value: '42%', delta: '+5 pts', direction: 'up' }],
        ['€1.2m (−3%)', { value: '€1.2m', delta: '−3%', direction: 'down' }],
        ['96% → 89%', { value: '89%', delta: 'from 96%', direction: 'down' }],
        ['−5% → 3%', { value: '3%', delta: 'from −5%', direction: 'up' }],
        ['1,200 -> 1,200', { value: '1,200', delta: 'from 1,200', direction: 'flat' }],
    ])('reads %s', (text, want) => expect(changeInValue(text)).toEqual(want));

    it.each(['42%', '+7%', '42% (2025)', '42% (est. 5 pts)', '42% (+5 pts planned)', '42% (+5 sites)', '3 sites → 40%', '€900k → €1.2m', '10 (-2 to -5)'])('reads no change in %s', (text) => {
        expect(changeInValue(text)).toBeNull();
    });
});

describe('a change stated in the title or a point', () => {
    it.each([
        ['North revenue', 'North revenue grew 15% on last year.', { delta: '+15%', direction: 'up' }],
        ['Costs', 'Costs fell by 2 points.', { delta: '-2 points', direction: 'down' }],
        ['Costs', 'North grew 5%, while costs fell 2%', { delta: '-2%', direction: 'down' }],
        ['Margin', 'Revenue and margin grew 50bps since March.', { delta: '+50bps', direction: 'up' }],
        ['On-time delivery', 'Our on-time delivery has fallen. On-time delivery fell 7 points to 89%.', { delta: '-7 points', direction: 'down' }],
        ['Costs', 'Costs −2%', { delta: '-2%', direction: 'down' }],
        ['Revenue', 'Revenue rose by €1,200 on last year.', { delta: '+€1,200', direction: 'up' }],
    ])('%s: %s', (label, text, want) => expect(changeInTexts(label, splitSentences(text))).toEqual(want));

    it.each([
        ['North revenue', 'North revenue did not grow 15%.'],
        ['North revenue', 'North revenue grew to 42.'],
        ['North revenue', 'South revenue grew 15%.'],
        ['North revenue', 'North revenue grew 5 times.'],
        ['North revenue', 'North revenue was 5% of the group.'],
        ['South', 'North grew 5% after acquiring South.'],
        ['North', 'North grew 5% after acquiring South.'],
        ['North', 'North might grow 5%.'],
        ['North', 'North didn’t grow 5%.'],
        ['North', 'North is expected to grow 15%.'],
        ['North', 'If North grows 5%'],
        ['North', 'North grows 5% in the upside scenario.'],
        ['North', 'North grew -5%.'],
        ['Costs', 'Costs fell by +2%.'],
        ['North', 'North grew 1.2e3%.'],
        ['North', 'North grew 5furlongs.'],
        ['North', 'North costs grew 5%.'],
        ['North', 'Did North grow 5%?'],
    ])('none for %s in: %s', (label, text) => expect(changeInTexts(label, [text])).toBeNull());

    it('two different changes for one label are no change', () => {
        expect(changeInTexts('North revenue', ['North revenue grew 5%.', 'North revenue grew 8%.'])).toBeNull();
    });

    it('a figure whose own change the text contradicts has none', () => {
        const row = { value: '42% (+5 pts)', label: 'win rate', text: 'win rate' };
        expect(tileChanges([row], ['Win rate fell 2 points.'])).toBeNull();
        expect(tileChanges([row], ['Win rate rose 5 points.'])).toHaveLength(1);
    });

    it('needs one for every tile', () => {
        const row = (value: string, label: string) => ({ value, label, text: label });
        expect(tileChanges([row('42% (+5 pts)', 'win rate'), row('10%', 'churn')], ['Churn fell 2%.'])).toHaveLength(2);
        expect(tileChanges([row('42% (+5 pts)', 'win rate'), row('10%', 'churn')], ['Nothing else.'])).toBeNull();
    });
});

describe('the outline contract and the designer agree', () => {
    const figures = ['Figure: 42% (+5 pts) — win rate', 'Figure: 96% → 89% — on-time delivery', 'Figure: 12% (-1 pt) — churn'];

    const tile = (value: string, label: string, delta: string, direction: string) => ({
        value: expect.objectContaining({ text: value }), label: expect.objectContaining({ text: label }), delta: { text: delta }, direction,
    });

    it('figures that state their change are a KPI row, built without a delta from the designer', async () => {
        const board = sb(figures);
        const r = await runDesignerPass(board, [], on, { llm: async () => ok(JSON.stringify({ answers: [{ slideId: 's1', outcome: 'pattern', entryId: 'kpi-row' }] })), budget: new CallBudget(2) });
        expect(r.ok && r.value.outcome.refused).toEqual([]);
        expect(r.ok && r.value.deck.slides.find((s) => s.id === 's1')!.blocks).toEqual([expect.objectContaining({ kind: 'pattern', pattern: 'kpi-row', tiles: [
            tile('42%', 'win rate', '+5 pts', 'up'), tile('89%', 'on-time delivery', 'from 96%', 'down'), tile('12%', 'churn', '-1 pt', 'down'),
        ] })]);
    });

    it('a change stated only in a point beside the figures is found by the menu and by the build', async () => {
        const board = sb(['Win rate rose 5 points, while churn fell 2%.', 'Figure: 42% — win rate', 'Figure: 12% — churn', 'Figure: 96% → 89% — on-time delivery']);
        expect(planSlides(board, on)[0].menu.map((m) => m.id)).toContain('kpi-row');
        const r = await runDesignerPass(board, [], on, { llm: async () => ok(JSON.stringify({ answers: [{ slideId: 's1', outcome: 'pattern', entryId: 'kpi-row', slots: {} }] })), budget: new CallBudget(2) });
        expect(r.ok && r.value.outcome.refused).toEqual([]);
        // The point stays on the slide: its words are not all in the tiles.
        expect(r.ok && JSON.stringify(r.value.deck.slides.find((s) => s.id === 's1')!.blocks)).toContain('Win rate rose 5 points');
    });

    it('figures that state none are offered as stat cards, never as a KPI row', () => {
        const ids = planSlides(sb(['Figure: 42% — win rate', 'Figure: 89% — on-time delivery', 'Figure: 12% — churn']), on)[0].menu.map((m) => m.id);
        expect(ids).toContain('stat-grid');
        expect(ids).not.toContain('kpi-row');
    });

    it('the menu says which entries have no slots', () => {
        const line = (points: string[], id: string) => buildDesignerBody(planSlides(sb(points), on)).split('\n').find((l) => l.startsWith(`  - ${id} [`));
        expect(line(['Pro: Lower cost', 'Con: More overhead'], 'pros-cons')).toMatch(/no slots\.$/);
        expect(line(figures, 'kpi-row')).toMatch(/slots: tiles/);
    });

    it('the designer prompt names no visual outside a slide\'s own menu and asks for no delta', () => {
        const prefix = buildDesignerStablePrefix(on);
        expect(prefix).not.toMatch(/Visuals you may choose|"delta"/);
        for (const id of VISUAL_CAPABILITIES.map((c) => c.id).filter((x) => x.includes('-'))) expect(prefix).not.toContain(`- ${id}:`);
    });

    it('the outline prompt tells the author how to state a change and which lines a plan needs', () => {
        const on1 = buildStoryboardPrompt('Brief', [], { outlineItems: true });
        expect(on1).toContain('96% → 89%');
        expect(on1).toContain('one "Milestone:" line per date');
    });
});

describe('risks and milestones are drawn, not listed', () => {
    it('lines that carry a status are never offered as a tree, which could not show it', () => {
        const v = (kid: string) => validateStoryboard({ schemaVersion: 1, thesis: 'Act', slides: [{ id: 's1', role: 'proof', action_title: 'Costs have two drivers', evidence_span_ids: [], suggested_visual: 'none', visual_data: { type: 'none' },
            points: [{ text: 'Why are costs up?', children: [{ text: kid }, { text: 'Fuel' }] }] }] });
        const tree = resolvePolicy({ framework: true, overrides: { tree: true } }, { planMode: 'storyline' }).policy;
        const ids = (kid: string) => { const r = v(kid); if (!r.ok) throw new Error(r.error); return planSlides(r.value, tree)[0].menu.map((m) => m.id); };
        expect(ids('Step: Lease review')).toContain('issue-tree');
        expect(ids('Step: Lease review [done]')).not.toContain('issue-tree');
    });


    it('risks with mitigations are a two-column table', () => {
        expect(outlineBlocks(outlineItems('s1', [{ text: 'Risk: Late handover — Weekly check' }, { text: 'Risk: Staff churn' }]))).toEqual([
            { kind: 'table', headers: ['Risk', 'Mitigation'], rows: [['Late handover', 'Weekly check'], ['Staff churn', '—']] },
        ]);
    });
});

describe('a visual with no lines to draw it from', () => {
    const prose = sb(['The programme moves in clear stages.'], 'process-flow');
    const plan = sb(['Milestone: March 2027 — Pilot', 'Milestone: June 2027 — Rollout'], 'process-flow');
    const grounding = { blockers: [], danglingSpanIds: [], inferential: [] } as never;
    const audit = (b: ConsultantStoryboard) => auditStoryboard(b, grounding, { outlineItems: true } as never).findings.filter((f) => /asked for/.test(f.message));

    it('is a finding for prose and none for dated milestones', () => {
        expect(audit(prose).map((f) => f.message)).toEqual([expect.stringContaining('"Step:" or "Milestone:"')]);
        expect(audit(plan)).toEqual([]);
    });

    it('is a storyline check only under the outline contract', () => {
        const codes = (b: ConsultantStoryboard, outlineItems: boolean) => runStoryboardChecks(b, { outlineItems }).findings.map((f) => f.ruleId);
        expect(codes(prose, true)).toContain('VISUAL-NO-LINES');
        expect(codes(plan, true)).not.toContain('VISUAL-NO-LINES');
        expect(codes(prose, false)).not.toContain('VISUAL-NO-LINES');
    });
});
