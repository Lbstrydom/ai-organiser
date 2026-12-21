import { describe, it, expect, vi } from 'vitest';
import { keepIfBetter, KEEP_REASON } from '../src/services/presentationIr/keepIfBetter';
import type { KeepCheckResult } from '../src/services/presentationIr/keepIfBetter';
import { POLICY_ALL_OFF } from '../src/services/presentationIr/featurePolicy';
import type { PresentationFeaturePolicy } from '../src/services/presentationIr/featurePolicy';
import type { Finding, FindingStatus, PassVerdict } from '../src/services/presentationIr/findings';
import type { SlideDeckIr } from '../src/services/presentationIr/slideIr';

const ON: PresentationFeaturePolicy = { ...POLICY_ALL_OFF, keepIfBetter: true, slideChecks: 'shown' };

interface S { id: string; title?: string; blocks?: unknown[]; storyboard_slide_id?: string }
const deck = (slides: S[]): SlideDeckIr =>
    ({ schemaVersion: 1, slides: slides.map((s) => ({ type: 'content', blocks: [], ...s })) }) as unknown as SlideDeckIr;
const stat = (label: string, value: string) => ({ kind: 'stat-grid', cards: [{ label, value }] });

function finding(ruleId: string, slideId: string, status: FindingStatus = 'enforced', related?: string[]): Finding {
    return {
        id: `${ruleId}:${slideId}`, source: 'code', family: 'slide-defect', ruleId, status, predicate: ruleId, coverage: 'failed', severity: 'major',
        subject: { slideId, ...(related ? { relatedSlideIds: related } : {}) }, evidence: { kind: 'ir-text', detail: 'x' },
    };
}

/** A fake deterministic check: "Topic*" titles fire TI-TOPIC, titles containing BAD fire X-BAD; both enforced. */
function fakeCheck(extra?: (d: SlideDeckIr) => Finding[]) {
    return vi.fn((d: SlideDeckIr): KeepCheckResult => {
        const findings: Finding[] = [];
        const passes: PassVerdict[] = [];
        // Like the real checks: a rule that ran and did not fire records a pass on that slide.
        for (const s of d.slides) {
            if ((s.title ?? '').startsWith('Topic')) findings.push(finding('TI-TOPIC', s.id)); else passes.push({ predicate: 'TI-TOPIC', subject: { slideId: s.id } });
            if ((s.title ?? '').includes('BAD')) findings.push(finding('X-BAD', s.id)); else passes.push({ predicate: 'X-BAD', subject: { slideId: s.id } });
        }
        if (extra) findings.push(...extra(d));
        return { findings, passes };
    });
}
const ids = (d: SlideDeckIr): string[] => d.slides.map((s) => s.id);
const titleOf = (d: SlideDeckIr, id: string): string | undefined => d.slides.find((s) => s.id === id)?.title;

describe('keepIfBetter: off', () => {
    it('returns the candidate object unchanged, every slide accepted, and runs no check', () => {
        const check = fakeCheck();
        const baseline = deck([{ id: 's1', title: 'A' }]);
        const candidate = deck([{ id: 's1', title: 'BAD' }, { id: 's2', title: 'New' }]);
        const r = keepIfBetter({ baseline, candidate, policy: POLICY_ALL_OFF, planMode: 'storyline', check });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.deck).toBe(candidate);
        expect(r.value.accepted).toEqual(['s1', 's2']);
        expect(r.value.kept).toMatchObject([]);
        expect(check).not.toHaveBeenCalled();
    });
});

describe('keepIfBetter: per group decisions', () => {
    const baseline = deck([{ id: 's1', title: 'Topic one' }, { id: 's2', title: 'Topic two' }, { id: 's3', title: 'Fine' }]);

    it('keeps a worse slide with its blocking rule and accepts a better one', () => {
        const candidate = deck([{ id: 's1', title: 'BAD claim' }, { id: 's2', title: 'Revenue grew 10%' }, { id: 's3', title: 'Fine' }]);
        const targeted = [finding('TI-TOPIC', 's1'), finding('TI-TOPIC', 's2')];
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', targeted, check: fakeCheck() });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.kept).toMatchObject([{ slideId: 's1', reason: KEEP_REASON.newFinding, blockingRuleIds: ['X-BAD'] }]);
        expect(r.value.accepted).toContain('s2');
        expect(titleOf(r.value.deck, 's1')).toBe('Topic one');
        expect(titleOf(r.value.deck, 's2')).toBe('Revenue grew 10%');
        expect(ids(r.value.deck)).toEqual(['s1', 's2', 's3']);
    });

    it('keeps a slide whose targeted finding did not clear, naming that finding', () => {
        const candidate = deck([{ id: 's1', title: 'Topic uno' }, { id: 's2', title: 'Topic two' }, { id: 's3', title: 'Fine' }]);
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', targeted: [finding('TI-TOPIC', 's1')], check: fakeCheck() });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.kept).toMatchObject([{ slideId: 's1', reason: KEEP_REASON.notCleared, blockingRuleIds: ['TI-TOPIC'] }]);
        expect(titleOf(r.value.deck, 's1')).toBe('Topic one');
    });

    it('a shadow finding never blocks acceptance', () => {
        const check = vi.fn((d: SlideDeckIr): KeepCheckResult => ({
            findings: d.slides.filter((s) => (s.title ?? '').includes('BAD')).map((s) => finding('X-BAD', s.id, 'shadow')), passes: [],
        }));
        const candidate = deck([{ id: 's1', title: 'BAD claim' }, { id: 's2', title: 'Topic two' }, { id: 's3', title: 'Fine' }]);
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', explicitRequest: true, check });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.kept).toMatchObject([]);
        expect(r.value.deck).toBe(candidate);
    });

    it('an explicit request with no targeted finding is accepted; without one it is kept', () => {
        const candidate = deck([{ id: 's1', title: 'Topic one, reworded' }, { id: 's2', title: 'Topic two' }, { id: 's3', title: 'Fine' }]);
        const yes = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', explicitRequest: true, check: fakeCheck() });
        if (!yes.ok) throw new Error(yes.error);
        expect(yes.value.kept).toEqual([]);
        expect(titleOf(yes.value.deck, 's1')).toBe('Topic one, reworded');
        const no = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', check: fakeCheck() });
        if (!no.ok) throw new Error(no.error);
        expect(no.value.kept).toMatchObject([{ slideId: 's1', reason: KEEP_REASON.notRequested, blockingRuleIds: [] }]);
        expect(titleOf(no.value.deck, 's1')).toBe('Topic one');
    });

    it('an unchanged candidate is accepted whole and returned as the candidate', () => {
        const candidate = deck([{ id: 's1', title: 'Topic one' }, { id: 's2', title: 'Topic two' }, { id: 's3', title: 'Fine' }]);
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', check: fakeCheck() });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.kept).toMatchObject([]);
        expect(r.value.deck).toBe(candidate);
    });

    it('the direct path never vetoes (no storyboard to verify against)', () => {
        const candidate = deck([{ id: 's1', title: 'BAD claim' }, { id: 's2', title: 'Topic two' }, { id: 's3', title: 'Fine' }]);
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'direct', explicitRequest: true, check: fakeCheck() });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.kept).toMatchObject([]);
    });

    it('grounding that got worse keeps the group (injected predicate)', () => {
        const candidate = deck([{ id: 's1', title: 'Topic one, reworded' }, { id: 's2', title: 'Topic two' }, { id: 's3', title: 'Fine' }]);
        const groundingWorse = vi.fn((_b: SlideDeckIr, _c: SlideDeckIr, slideIds: readonly string[]) => slideIds.includes('s1'));
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', explicitRequest: true, check: fakeCheck(), groundingWorse });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.kept).toMatchObject([{ slideId: 's1', reason: KEEP_REASON.groundingWorse, blockingRuleIds: ['grounding'] }]);
    });
});

describe('keepIfBetter: dependency groups', () => {
    it('slides that consistently change one metric roll back together when one is kept for an unrelated defect', () => {
        const baseline = deck([
            { id: 's1', title: 'Europe grows', blocks: [stat('Europe revenue 2025', '$100m')] },
            { id: 's2', title: 'Europe is the core', blocks: [stat('Europe revenue 2025', '$100m')] },
            { id: 's3', title: 'Fine' },
        ]);
        const candidate = deck([
            { id: 's1', title: 'Europe grows fast', blocks: [stat('Europe revenue 2025', '$120m')] },
            { id: 's2', title: 'BAD Europe is the core', blocks: [stat('Europe revenue 2025', '$120m')] },
            { id: 's3', title: 'Fine' },
        ]);
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', explicitRequest: true, check: fakeCheck() });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.groups).toEqual([['s1', 's2'], ['s3']]);
        expect(r.value.kept.map((k) => k.slideId).sort()).toEqual(['s1', 's2']);
        expect(titleOf(r.value.deck, 's1')).toBe('Europe grows');
        expect(titleOf(r.value.deck, 's2')).toBe('Europe is the core');
    });

    it('scopes and periods keep unrelated metrics apart', () => {
        const baseline = deck([
            { id: 's1', title: 'A', blocks: [stat('Europe revenue 2025', '$100m')] },
            { id: 's2', title: 'B', blocks: [stat('Asia revenue 2025', '$100m')] },
        ]);
        const r = keepIfBetter({ baseline, candidate: baseline, policy: ON, planMode: 'storyline', check: fakeCheck() });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.groups).toEqual([['s1'], ['s2']]);
    });

    it('a split is accepted with its parent', () => {
        const baseline = deck([{ id: 's1', title: 'Topic one', storyboard_slide_id: 'sb1' }, { id: 's2', title: 'Fine' }]);
        const candidate = deck([
            { id: 's1', title: 'Costs fell 10%', storyboard_slide_id: 'sb1' },
            { id: 's1b', title: 'Savings reach $3m', storyboard_slide_id: 'sb1' },
            { id: 's2', title: 'Fine' },
        ]);
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', targeted: [finding('TI-TOPIC', 's1')], check: fakeCheck() });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.groups).toEqual([['s1', 's1b'], ['s2']]);
        expect(r.value.kept).toMatchObject([]);
        expect(ids(r.value.deck)).toEqual(['s1', 's1b', 's2']);
    });

    it('a split whose part is worse is dropped with its parent restored', () => {
        const baseline = deck([{ id: 's1', title: 'Topic one', storyboard_slide_id: 'sb1' }, { id: 's2', title: 'Fine' }]);
        const candidate = deck([
            { id: 's1', title: 'Costs fell 10%', storyboard_slide_id: 'sb1' },
            { id: 's1b', title: 'BAD savings', storyboard_slide_id: 'sb1' },
            { id: 's2', title: 'Fine' },
        ]);
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', targeted: [finding('TI-TOPIC', 's1')], check: fakeCheck() });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.kept.map((k) => k.slideId).sort()).toEqual(['s1', 's1b']);
        expect(ids(r.value.deck)).toEqual(['s1', 's2']);
        expect(titleOf(r.value.deck, 's1')).toBe('Topic one');
    });

    it('an added slide without a parent is its own group', () => {
        const baseline = deck([{ id: 's1', title: 'Fine' }]);
        const candidate = deck([{ id: 's1', title: 'Fine' }, { id: 'n1', title: 'BAD new' }]);
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', explicitRequest: true, check: fakeCheck() });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.groups).toEqual([['s1'], ['n1']]);
        expect(r.value.kept.map((k) => k.slideId)).toEqual(['n1']);
        expect(ids(r.value.deck)).toEqual(['s1']);
    });

    it('a deleted slide is accepted when nothing vetoes, and restored at its place when it does', () => {
        const baseline = deck([{ id: 's1', title: 'One' }, { id: 's2', title: 'Two' }, { id: 's3', title: 'Three' }]);
        const candidate = deck([{ id: 's1', title: 'One' }, { id: 's3', title: 'Three' }]);
        const yes = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', explicitRequest: true, check: fakeCheck() });
        if (!yes.ok) throw new Error(yes.error);
        expect(ids(yes.value.deck)).toEqual(['s1', 's3']);
        expect(yes.value.accepted).toContain('s2');
        const vetoed = fakeCheck((d) => (ids(d).includes('s2') ? [] : [finding('X-GAP', 's3', 'enforced', ['s2'])]));
        const no = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', explicitRequest: true, check: vetoed });
        if (!no.ok) throw new Error(no.error);
        expect(ids(no.value.deck)).toEqual(['s1', 's2', 's3']);
        expect(no.value.kept.map((k) => k.slideId)).toEqual(['s2']);
    });

    it('rolls back a group whose acceptance only shows a new finding in the mixed deck', () => {
        const baseline = deck([{ id: 's1', title: 'One' }, { id: 's2', title: 'Two' }, { id: 's3', title: 'Three' }]);
        const candidate = deck([{ id: 's1', title: 'One v2' }, { id: 's2', title: 'Two' }, { id: 's3', title: 'BAD Three' }]);
        // The pair conflicts only when s1 moved on and s3 did not.
        const check = fakeCheck((d) => (titleOf(d, 's1') === 'One v2' && titleOf(d, 's3') !== 'BAD Three' ? [finding('X-VALUE', 's1', 'enforced', ['s3'])] : []));
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', explicitRequest: true, check });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.kept.map((k) => k.slideId).sort()).toEqual(['s1', 's3']);
        expect(r.value.kept.find((k) => k.slideId === 's1')).toMatchObject({ slideId: 's1', reason: KEEP_REASON.rolledBack, blockingRuleIds: ['X-VALUE'] });
        expect(titleOf(r.value.deck, 's1')).toBe('One');
    });

    it('puts a kept baseline slide at its baseline neighbours and keeps the candidate order for accepted ones', () => {
        const baseline = deck([{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }, { id: 'd', title: 'D' }]);
        const candidate = deck([{ id: 'd', title: 'D2' }, { id: 'a', title: 'A2' }, { id: 'b', title: 'BAD B' }, { id: 'c', title: 'C2' }]);
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', explicitRequest: true, check: fakeCheck() });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.kept.map((k) => k.slideId)).toEqual(['b']);
        // d, a, (b after a), c
        expect(ids(r.value.deck)).toEqual(['d', 'a', 'b', 'c']);
        expect(titleOf(r.value.deck, 'b')).toBe('B');
    });

    it('keeps the baseline whole rather than return an empty deck', () => {
        const baseline = deck([{ id: 's1', title: 'One' }]);
        const candidate = { ...deck([{ id: 'x', title: 'X' }]), slides: [] } as unknown as SlideDeckIr;
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', explicitRequest: true, check: fakeCheck() });
        if (!r.ok) throw new Error(r.error);
        expect(ids(r.value.deck)).toEqual(['s1']);
        expect(r.value.kept[0].reason).toBe(KEEP_REASON.wouldEmpty);
    });
});

describe('keepIfBetter: default check and failure', () => {
    it('with the real checks (all shadow) a reworded slide is accepted on an explicit request', () => {
        const baseline = deck([{ id: 's1', title: 'Costs fell 10% in 2025' }]);
        const candidate = deck([{ id: 's1', title: 'Market overview' }]);
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', explicitRequest: true });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.deck).toBe(candidate);
    });

    it('never throws: a failing check is an error result', () => {
        const check = () => { throw new Error('boom'); };
        const baseline = deck([{ id: 's1', title: 'A' }]);
        const r = keepIfBetter({ baseline, candidate: deck([{ id: 's1', title: 'B' }]), policy: ON, planMode: 'storyline', check });
        expect(r).toEqual({ ok: false, error: 'keep-if-better-failed' });
    });
});

describe('keepIfBetter: bounded work', () => {
    it('terminates on a 60-slide fixture with a bounded number of checks', () => {
        const mk = (suffix: string, bad: (i: number) => boolean) => deck(Array.from({ length: 60 }, (_, i) => ({
            id: `s${i}`, title: `${bad(i) ? 'BAD ' : ''}Slide ${i}${suffix}`,
        })));
        const baseline = mk('', () => false);
        const candidate = mk(' v2', (i) => i % 7 === 0);
        // Every rolled-back-or-accepted outcome must still need few runs; add mix-only conflicts to force rollbacks.
        const check = fakeCheck((d) => {
            const out: Finding[] = [];
            const t = (id: string) => titleOf(d, id) ?? '';
            for (let i = 6; i < 59; i += 7) if (t(`s${i}`).endsWith('v2') && !t(`s${i + 1}`).endsWith('v2')) out.push(finding('X-VALUE', `s${i}`, 'enforced', [`s${i + 1}`]));
            return out;
        });
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', explicitRequest: true, check });
        if (!r.ok) throw new Error(r.error);
        const groups = r.value.groups.length;
        expect(groups).toBe(60);
        expect(check.mock.calls.length).toBeLessThanOrEqual(groups + 2);
        expect(r.value.deck.slides).toHaveLength(60);
        expect(r.value.kept.length).toBeGreaterThan(0);
    });
});

describe('keepIfBetter: audit B-r1 regressions', () => {
    it('treats a finding that rose to blocker as new (H4)', () => {
        const baseline = deck([{ id: 's1', title: 'Calm' }]);
        const candidate = deck([{ id: 's1', title: 'Loud' }]);
        const check = vi.fn((d: SlideDeckIr): KeepCheckResult => ({
            findings: [{ ...finding('X-BAD', 's1'), severity: d.slides[0].title === 'Loud' ? 'blocker' : 'minor' }], passes: [],
        }));
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', explicitRequest: true, check });
        expect(r.ok && titleOf(r.value.deck, 's1')).toBe('Calm');
    });

    it('lets a deck-wide finding with no slide veto the change (H8)', () => {
        const baseline = deck([{ id: 's1', title: 'Summary' }, { id: 's2', title: 'Body' }]);
        const candidate = deck([{ id: 's2', title: 'Body' }]);
        const deckWide: Finding = { ...finding('ES-MISSING', 's1'), subject: {} };
        const check = vi.fn((d: SlideDeckIr): KeepCheckResult => ({ findings: d.slides.length < 2 ? [deckWide] : [], passes: [] }));
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', explicitRequest: true, check });
        expect(r.ok && ids(r.value.deck)).toEqual(['s1', 's2']);
    });
});

describe('keepIfBetter: a vanished target is not proof (audit B-r2 H3)', () => {
    it('keeps the slide when its targeted finding is gone but no pass shows it fixed', () => {
        const baseline = deck([{ id: 's1', title: 'Topic one' }]);
        const candidate = deck([{ id: 's1', title: 'Unmeasurable now' }]);
        const check = vi.fn((d: SlideDeckIr): KeepCheckResult => ({ findings: d.slides[0].title === 'Topic one' ? [finding('TI-TOPIC', 's1')] : [], passes: [] }));
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', targeted: [finding('TI-TOPIC', 's1')], check });
        expect(r.ok && titleOf(r.value.deck, 's1')).toBe('Topic one');
    });
});

describe('keepIfBetter names what held a slide back (plan §15 P0)', () => {
    it('carries each blocking finding\'s detail', () => {
        const baseline = deck([{ id: 's1', title: 'Topic one' }]);
        const candidate = deck([{ id: 's1', title: 'BAD claim' }]);
        const r = keepIfBetter({ baseline, candidate, policy: ON, planMode: 'storyline', targeted: [finding('TI-TOPIC', 's1')], check: fakeCheck() });
        expect(r.ok && r.value.kept[0].blockingDetails).toEqual(['x']);
    });
});
