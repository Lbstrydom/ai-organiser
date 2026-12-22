import { describe, it, expect, vi } from 'vitest';
import type { StoryboardSlide } from '../src/services/presentationIr/consultantStoryboard';
import { validateStoryboard } from '../src/services/presentationIr/consultantStoryboard';
import { resolvePolicy } from '../src/services/presentationIr/featurePolicy';
import { CallBudget, runDesignerPass } from '../src/services/presentationIr/designerPass';
import type { DesignerLlm } from '../src/services/presentationIr/designerPass';
import { ok, err } from '../src/core/result';

// The designer's wave-2 exhibits (roadmap, issue-tree, team-org) must survive the final deck
// validation: it is run with the same feature policy that put them on the menu.
const allOn = resolvePolicy({ framework: true, overrides: { timeline: true, tree: true } }, { planMode: 'storyline' }).policy;
const table = (columns: string[], rows: string[][]) => ({ type: 'table' as const, columns, rows: rows.map((r) => ({ cells: r.map((text) => ({ text })) })) });
const base = { evidence_span_ids: ['e1'], suggested_visual: 'table' as const, role: 'context' as const, core_message: 'The plan is set.' };
const roadmap: StoryboardSlide = { ...base, id: 'r1', action_title: 'Brightwell launches in three phases', visual_data: table(['Phase', 'Milestone'], [
    ['Phase 1', 'Map the depots'], ['Phase 2', 'Pilot the northern depot'], ['Phase 3', 'Roll out to every region'],
]) };
const org: StoryboardSlide = { ...base, id: 'o1', action_title: 'The depot team has one lead and two managers', visual_data: table(['Name', 'Role', 'Reports to'], [
    ['Ines Marlowe', 'Depot lead', '—'], ['Tove Harker', 'Night manager', 'Ines Marlowe'], ['Odo Brandt', 'Day manager', 'Ines Marlowe'],
]) };

function llmReturning(reply: string): DesignerLlm {
    const fn = vi.fn();
    fn.mockResolvedValueOnce(ok(reply));
    fn.mockResolvedValue(err('no more replies'));
    return fn as unknown as DesignerLlm;
}

describe('designer pass keeps the exhibits its policy offered', () => {
    it('a roadmap becomes a timeline and a team-org becomes a tree in the final deck', async () => {
        const v = validateStoryboard({ schemaVersion: 1, thesis: 'Brightwell should roll out the new depot model', slides: [roadmap, org] });
        if (!v.ok) throw new Error(v.error);
        const llm = llmReturning(JSON.stringify({ answers: [
            { slideId: 'r1', outcome: 'pattern', entryId: 'roadmap', slots: {} },
            { slideId: 'o1', outcome: 'pattern', entryId: 'team-org', slots: {} },
        ] }));
        const r = await runDesignerPass(v.value, [{ id: 'e1', source_ref: 'Notes/Plan.md', text: 'plan' }], allOn, { llm, budget: new CallBudget(2) });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.outcome.accepted.map((a) => a.choice)).toEqual(['roadmap', 'team-org']);
        const kinds = (id: string) => r.value.deck.slides.find((s) => s.id === id)!.blocks.map((b) => b.kind);
        expect(kinds('r1')).toContain('timeline');
        expect(kinds('o1')).toContain('tree');
    });
});
