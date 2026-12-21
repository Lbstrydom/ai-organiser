import { describe, it, expect, vi } from 'vitest';
import type { ConsultantStoryboard, StoryboardSlide } from '../src/services/presentationIr/consultantStoryboard';
import { validateStoryboard } from '../src/services/presentationIr/consultantStoryboard';
import { resolvePolicy } from '../src/services/presentationIr/featurePolicy';
import type { Finding, PassVerdict } from '../src/services/presentationIr/findings';
import {
    classifyTargets, repairTargets, roundsAllowed, runDeckRepair, runStorylineRepair, spliceSlides, deckRepairCalls,
} from '../src/services/presentationIr/autoRepair';
import { CallBudget, planSlides } from '../src/services/presentationIr/designerPass';
import type { DesignerLlm } from '../src/services/presentationIr/designerPass';
import type { SlideDeckIr } from '../src/services/presentationIr/slideIr';
import { buildDeckFromStoryboard } from '../src/services/chat/consultantStoryboardPipeline';
import { ok, err } from '../src/core/result';

const on = resolvePolicy({ framework: true }, { planMode: 'storyline' }).policy;
const offRepair = resolvePolicy({ framework: true, overrides: { autoRepair: 'off' } }, { planMode: 'storyline' }).policy;
const deckOnly = resolvePolicy({ framework: true, overrides: { autoRepair: 'deck' } }, { planMode: 'storyline' }).policy;

function finding(over: Partial<Finding> = {}): Finding {
    return {
        id: 'f1', source: 'code', family: 'slide-defect', ruleId: 'PROCESS-AS-TEXT', status: 'enforced',
        subject: { slideId: 's1' }, predicate: 'PROCESS-AS-TEXT', coverage: 'failed', severity: 'major',
        evidence: { kind: 'storyboard', detail: 'Ordered steps written as a paragraph.' }, path: 'storyline',
        ...over,
    };
}
const pass = (slideId = 's1'): PassVerdict => ({ predicate: 'PROCESS-AS-TEXT', subject: { slideId } });

const steps: StoryboardSlide = {
    id: 's1', role: 'recommendation', action_title: 'A four-step rollout gets Brightwell live by spring',
    core_message: 'First, map the depots. Then, rank the depots by cost. Next, pilot the top two depots. Finally, roll out to every region.',
    evidence_span_ids: [], suggested_visual: 'bullets', visual_data: { type: 'bullets' },
};
const other: StoryboardSlide = {
    id: 's2', role: 'insight', action_title: 'Depot costs vary threefold across regions',
    core_message: 'Costs vary a lot.', evidence_span_ids: [], suggested_visual: 'bullets', visual_data: { type: 'bullets' },
};
function storyboard(): ConsultantStoryboard {
    const v = validateStoryboard({ schemaVersion: 1, thesis: 'Brightwell should roll out the new depot model', slides: [steps, other] });
    if (!v.ok) throw new Error(v.error);
    return v.value;
}

describe('round limits and targets', () => {
    it('allows one storyline and two deck rounds by mode', () => {
        expect([roundsAllowed(on, 'storyline'), roundsAllowed(on, 'deck')]).toEqual([1, 2]);
        expect([roundsAllowed(deckOnly, 'storyline'), roundsAllowed(deckOnly, 'deck')]).toEqual([0, 2]);
        expect(roundsAllowed(offRepair, 'deck')).toBe(0);
        expect(deckRepairCalls(on)).toBe(4);
    });

    it('targets only enforced, serious, verifiable findings off user-edited slides', () => {
        expect(repairTargets([finding()], on)).toHaveLength(1);
        expect(repairTargets([finding({ status: 'shadow' })], on)).toHaveLength(0);
        expect(repairTargets([finding({ severity: 'minor' })], on)).toHaveLength(0);
        expect(repairTargets([finding({ coverage: 'skipped' })], on)).toHaveLength(0);
        expect(repairTargets([finding()], on, new Set(['s1']))).toHaveLength(0);
        // A reviewer opinion with no code predicate goes to the user, never to a repair round.
        expect(repairTargets([finding({ source: 'reviewer', family: 'reviewer', ruleId: 'title-overclaims-evidence', predicate: undefined })], on)).toHaveLength(0);
        expect(repairTargets([finding({ source: 'reviewer', family: 'reviewer', ruleId: 'figure-conflict', predicate: undefined })], on)).toHaveLength(1);
    });

    it('classifies a target as resolved, unresolved or unverified', () => {
        const t = [finding({ id: 'a' }), finding({ id: 'b', subject: { slideId: 's2' } }), finding({ id: 'c', subject: { slideId: 's3' } })];
        const res = classifyTargets(t, { findings: [finding({ subject: { slideId: 's2' } })], passes: [pass('s1')] });
        expect(res).toEqual({ resolved: ['a'], unresolved: ['b'], unverified: ['c'] });
    });
});

describe('storyline round', () => {
    const checkFixed = (sb: ConsultantStoryboard) => (sb.slides[0].core_message.startsWith('FIXED')
        ? { findings: [] as Finding[], passes: [pass()] }
        : { findings: [finding()], passes: [] as PassVerdict[] });
    const fixedStoryboard = (): ConsultantStoryboard => ({ ...storyboard(), slides: [{ ...steps, core_message: `FIXED ${steps.core_message}` }, other] });

    it('keeps a revision that resolves its targets (converged)', async () => {
        const revise = vi.fn(async () => ok(fixedStoryboard()));
        const r = await runStorylineRepair({ storyboard: storyboard(), policy: on, findings: [finding()], revise, check: checkFixed });
        expect(r.ok && r.value.report.end).toBe('converged');
        expect(r.ok && r.value.storyboard.slides[0].core_message.startsWith('FIXED')).toBe(true);
        const comments = (revise.mock.calls[0] as unknown[])[2] as { slideId: string; comment: string }[];
        expect(comments).toEqual([{ slideId: 's1', comment: 'PROCESS-AS-TEXT (major): Ordered steps written as a paragraph.' }]);
    });

    it('keeps the original when the revision fails or does not help (stalled)', async () => {
        const failed = await runStorylineRepair({ storyboard: storyboard(), policy: on, findings: [finding()], revise: async () => err('boom'), check: checkFixed });
        expect(failed.ok && failed.value.report.end).toBe('stalled');
        const unhelpful = await runStorylineRepair({ storyboard: storyboard(), policy: on, findings: [finding()], revise: async () => ok(storyboard()), check: () => ({ findings: [finding()], passes: [] }) });
        expect(unhelpful.ok && unhelpful.value.report.end).toBe('stalled');
        expect(unhelpful.ok && unhelpful.value.storyboard.slides[0].core_message).toBe(steps.core_message);
    });

    it('keeps the original when the revision adds an enforced finding', async () => {
        const r = await runStorylineRepair({
            storyboard: storyboard(), policy: on, findings: [finding()], revise: async () => ok(fixedStoryboard()),
            check: (sb) => sb.slides[0].core_message.startsWith('FIXED')
                ? { findings: [finding({ id: 'n', ruleId: 'TI-TOPIC', predicate: 'TI-TOPIC', subject: { slideId: 's2' } })], passes: [pass()] }
                : { findings: [finding()], passes: [] },
        });
        expect(r.ok && r.value.storyboard.slides[0].core_message).toBe(steps.core_message);
    });

    it('makes no call when nothing is repairable or repair is off', async () => {
        const revise = vi.fn(async () => ok(storyboard()));
        await runStorylineRepair({ storyboard: storyboard(), policy: on, findings: [finding({ status: 'shadow' })], revise, check: checkFixed });
        await runStorylineRepair({ storyboard: storyboard(), policy: offRepair, findings: [finding()], revise, check: checkFixed });
        expect(revise).not.toHaveBeenCalled();
    });
});

describe('deck rounds', () => {
    const base = (): SlideDeckIr => {
        const d = buildDeckFromStoryboard(storyboard(), []);
        if (!d.ok) throw new Error(d.error);
        return d.value;
    };
    const flowCheck = (d: SlideDeckIr) => {
        const s1 = d.slides.find((s) => s.id === 's1');
        return s1 && s1.blocks.some((b) => b.kind === 'process-flow')
            ? { findings: [] as Finding[], passes: [pass()] }
            : { findings: [finding()], passes: [] as PassVerdict[] };
    };

    it('redesigns only the flagged slide and converges when its check passes', async () => {
        const sb = storyboard();
        const flow = planSlides(sb, on)[0].menu.find((m) => m.irKind === 'process-flow')!;
        const llm = vi.fn().mockResolvedValue(ok(JSON.stringify({ answers: [{ slideId: 's1', outcome: 'visual', entryId: flow.id }] }))) as unknown as DesignerLlm & ReturnType<typeof vi.fn>;
        const r = await runDeckRepair({ storyboard: sb, catalog: [], policy: on, deck: base(), llm, budget: new CallBudget(4), check: flowCheck });
        expect(r.ok && r.value.report).toMatchObject({ end: 'converged', rounds: 1, resolved: ['f1'] });
        expect(r.ok && r.value.deck.slides.find((s) => s.id === 's1')!.blocks.map((b) => b.kind)).toContain('process-flow');
        // Only the flagged slide was sent.
        const body = (llm.mock.calls[0] as unknown[])[1] as string;
        expect(body).toContain('<slide id="s1"');
        expect(body).not.toContain('<slide id="s2"');
        expect(body).toContain('<findings>');
    });

    it('stops after two rounds when the check never passes (capped)', async () => {
        const llm = vi.fn().mockResolvedValue(ok(JSON.stringify({ answers: [{ slideId: 's1', outcome: 'keep' }] }))) as unknown as DesignerLlm;
        const r = await runDeckRepair({ storyboard: storyboard(), catalog: [], policy: on, deck: base(), llm, budget: new CallBudget(4), check: flowCheck });
        expect(r.ok && ['stalled', 'capped']).toContain(r.ok && r.value.report.end);
        expect(r.ok && r.value.report.rounds).toBeLessThanOrEqual(2);
    });

    it('makes no call when the budget is spent', async () => {
        const llm = vi.fn() as unknown as DesignerLlm & ReturnType<typeof vi.fn>;
        const r = await runDeckRepair({ storyboard: storyboard(), catalog: [], policy: on, deck: base(), llm, budget: new CallBudget(0), check: flowCheck });
        expect(r.ok && r.value.report.end).toBe('capped');
        expect(llm).not.toHaveBeenCalled();
    });

    it('makes no call when repair is off', async () => {
        const llm = vi.fn() as unknown as DesignerLlm & ReturnType<typeof vi.fn>;
        const r = await runDeckRepair({ storyboard: storyboard(), catalog: [], policy: offRepair, deck: base(), llm, budget: new CallBudget(4), check: flowCheck });
        expect(r.ok && r.value.report.end).toBe('none');
        expect(llm).not.toHaveBeenCalled();
    });

    it('splices a split slide in place of its parent', () => {
        const b = base();
        const parts: SlideDeckIr = { ...b, slides: [{ ...b.slides.find((s) => s.id === 's1')!, id: 's1a', storyboard_slide_id: 's1' }, { ...b.slides.find((s) => s.id === 's1')!, id: 's1b', storyboard_slide_id: 's1' }] };
        const out = spliceSlides(b, parts, new Set(['s1']));
        const ids = out.slides.map((s) => s.id);
        expect(ids.indexOf('s1a')).toBeGreaterThanOrEqual(0);
        expect(ids.indexOf('s1b')).toBe(ids.indexOf('s1a') + 1);
        expect(ids).not.toContain('s1');
        expect(ids).toContain('s2');
    });
});

describe('audit B-r1 regressions', () => {
    it('keeps every untargeted outline slide as it was, whatever the revision did (H5)', async () => {
        const revised: ConsultantStoryboard = { ...storyboard(), slides: [{ ...steps, core_message: `FIXED ${steps.core_message}` }, { ...other, action_title: 'Changed by the model' }] };
        const r = await runStorylineRepair({
            storyboard: storyboard(), policy: on, findings: [finding()], revise: async () => ok(revised),
            check: (sb) => (sb.slides[0].core_message.startsWith('FIXED') ? { findings: [], passes: [pass()] } : { findings: [finding()], passes: [] }),
        });
        expect(r.ok && r.value.storyboard.slides[0].core_message.startsWith('FIXED')).toBe(true);
        expect(r.ok && r.value.storyboard.slides[1].action_title).toBe(other.action_title);
    });

    it('needs a pass on the same occurrence to call a target resolved (H9)', () => {
        const t = [finding({ id: 'a', subject: { slideId: 's1', occurrence: 'A' } })];
        const res = classifyTargets(t, { findings: [], passes: [{ predicate: 'PROCESS-AS-TEXT', subject: { slideId: 's1', occurrence: 'B' } }] });
        expect(res.unverified).toEqual(['a']);
    });
});

describe('audit B-r2 regressions', () => {
    it('does not redesign an outline slide one of whose parts the user edited (H5)', async () => {
        const d = buildDeckFromStoryboard(storyboard(), []);
        if (!d.ok) throw new Error(d.error);
        const s1 = d.value.slides.find((s) => s.id === 's1')!;
        const split: SlideDeckIr = { ...d.value, slides: [{ ...s1, id: 's1a', storyboard_slide_id: 's1' }, { ...s1, id: 's1b', storyboard_slide_id: 's1' }, ...d.value.slides.filter((s) => s.id !== 's1')] };
        const llm = vi.fn() as unknown as DesignerLlm & ReturnType<typeof vi.fn>;
        const r = await runDeckRepair({
            storyboard: storyboard(), catalog: [], policy: on, deck: split, llm, budget: new CallBudget(4), excluded: new Set(['s1a']),
            check: () => ({ findings: [finding({ subject: { slideId: 's1b' } })], passes: [] }),
        });
        expect(llm).not.toHaveBeenCalled();
        expect(r.ok && r.value.report.end).toBe('none');
    });
});

describe('audit B-r3 regressions', () => {
    it('does not keep a storyline revision that escalates an existing finding (H3)', async () => {
        const target = finding({ id: 'a', subject: { slideId: 's1' } });
        const other = finding({ id: 'b', ruleId: 'X-OTHER', predicate: 'X-OTHER', severity: 'minor', subject: { slideId: 's2' } });
        const revised: ConsultantStoryboard = { ...storyboard(), slides: storyboard().slides.map((s) => ({ ...s, core_message: `FIXED ${s.core_message}` })) };
        const r = await runStorylineRepair({
            storyboard: storyboard(), policy: on, findings: [target, other], revise: async () => ok(revised),
            check: (sb) => (sb.slides[0].core_message.startsWith('FIXED')
                ? { findings: [{ ...other, severity: 'blocker' }], passes: [pass()] }
                : { findings: [target, other], passes: [] }),
        });
        expect(r.ok && r.value.storyboard.slides[0].core_message.startsWith('FIXED')).toBe(false);
    });
});

describe('audit B-r4 regressions', () => {
    it('counts a second finding of the same kind on the same slide as new (H2)', async () => {
        const target = finding({ id: 'a', subject: { slideId: 's1' } });
        const topic = finding({ id: 't', ruleId: 'TI-TOPIC', predicate: 'TI-TOPIC', subject: { slideId: 's2' } });
        const revised: ConsultantStoryboard = { ...storyboard(), slides: storyboard().slides.map((s) => ({ ...s, core_message: `FIXED ${s.core_message}` })) };
        const r = await runStorylineRepair({
            storyboard: storyboard(), policy: on, findings: [target, topic], revise: async () => ok(revised),
            check: (sb) => (sb.slides[0].core_message.startsWith('FIXED')
                ? { findings: [topic, { ...topic, id: 't2' }], passes: [pass()] }
                : { findings: [target, topic], passes: [] }),
        });
        expect(r.ok && r.value.storyboard.slides[0].core_message.startsWith('FIXED')).toBe(false);
    });
});

describe('audit B-r5 regressions', () => {
    it('reports the returned outline when the revision is rejected (H4)', async () => {
        const target = finding({ id: 'a', subject: { slideId: 's1' } });
        const revised: ConsultantStoryboard = { ...storyboard(), slides: storyboard().slides.map((s) => ({ ...s, core_message: `FIXED ${s.core_message}` })) };
        const topic = finding({ id: 't', ruleId: 'TI-TOPIC', predicate: 'TI-TOPIC', subject: { slideId: 's2' } });
        const r = await runStorylineRepair({
            storyboard: storyboard(), policy: on, findings: [target], revise: async () => ok(revised),
            check: (sb) => (sb.slides[0].core_message.startsWith('FIXED') ? { findings: [topic], passes: [pass()] } : { findings: [target], passes: [] }),
        });
        expect(r.ok && r.value.report.resolved).toEqual([]);
        expect(r.ok && r.value.report.end).toBe('stalled');
    });
});
