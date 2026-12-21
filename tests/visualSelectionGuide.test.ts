import { describe, expect, it } from 'vitest';
import { buildVisualSelectionGuide } from '../src/services/presentationIr/visualSelection';
import { POLICY_ALL_OFF, resolvePolicy, type PresentationFeaturePolicy } from '../src/services/presentationIr/featurePolicy';

// Golden strings: today's guide, copied from the output BEFORE visualSelection.ts was changed.
const GOLDEN_STORYBOARD = "Match the visual to the MESSAGE the slide makes:\n  - a component: how parts add up to a whole → \"waterfall\" for a build-up, \"bar\" for shares\n  - an item comparison: which is bigger, how items rank → \"bar\"\n  - a time series: how a value changes over time → \"line\"\n  - a distribution: how values spread across ranges → \"bar\" over the ranges\n  - a correlation: whether two measures move together → \"2x2\" or \"table\"\n- Use a TABLE when the reader must look up exact values, compare many attributes of the same items, or spot exceptions. Use a CHART when the message is a visual pattern (a trend, a gap, a ranking, a share). When in doubt: exact values → table, pattern → chart.\n- A correlation or a quadrant position never states a cause: do not use arrows, rankings or wording that implies one unless a cited span says so.";
const GOLDEN_IR = "Match the visual to the MESSAGE the slide makes:\n  - a component: how parts add up to a whole → waterfall for a build-up, bar-chart for shares\n  - an item comparison: which is bigger, how items rank → bar-chart\n  - a time series: how a value changes over time → line-chart\n  - a distribution: how values spread across ranges → bar-chart over the ranges\n  - a correlation: whether two measures move together → a matrix-2x2 table or a table\n- Use a TABLE when the reader must look up exact values, compare many attributes of the same items, or spot exceptions. Use a CHART when the message is a visual pattern (a trend, a gap, a ranking, a share). When in doubt: exact values → table, pattern → chart.\n- A correlation or a quadrant position never states a cause: do not use arrows, rankings or wording that implies one unless a cited span says so.";

const ON: PresentationFeaturePolicy = { ...POLICY_ALL_OFF, capabilityGuide: true };
const ON_JUDGEMENT_OFF: PresentationFeaturePolicy = { ...ON, judgementVisuals: 'off' };
const ON_PATTERNS: PresentationFeaturePolicy = { ...ON, patterns: true };

describe('buildVisualSelectionGuide off path (byte pin)', () => {
    it('storyboard, no policy', () => expect(buildVisualSelectionGuide('storyboard')).toBe(GOLDEN_STORYBOARD));
    it('ir, no policy', () => expect(buildVisualSelectionGuide('ir')).toBe(GOLDEN_IR));
    it('all-off policy gives the same bytes', () => {
        expect(buildVisualSelectionGuide('storyboard', POLICY_ALL_OFF)).toBe(GOLDEN_STORYBOARD);
        expect(buildVisualSelectionGuide('ir', POLICY_ALL_OFF)).toBe(GOLDEN_IR);
    });
    it('a policy with other members on but capabilityGuide off gives the same bytes', () => {
        const p: PresentationFeaturePolicy = { ...POLICY_ALL_OFF, patterns: true, judgementVisuals: 'off', slideChecks: 'shadow' };
        expect(buildVisualSelectionGuide('storyboard', p)).toBe(GOLDEN_STORYBOARD);
        expect(buildVisualSelectionGuide('ir', p)).toBe(GOLDEN_IR);
    });
    it('the resolved all-off policy (framework off) gives the same bytes', () => {
        const { policy } = resolvePolicy({ framework: false }, { planMode: 'storyline' });
        expect(buildVisualSelectionGuide('ir', policy)).toBe(GOLDEN_IR);
    });
});

describe('buildVisualSelectionGuide on path', () => {
    it('is deterministic across two calls, both stages', () => {
        for (const stage of ['storyboard', 'ir'] as const) {
            expect(buildVisualSelectionGuide(stage, ON)).toBe(buildVisualSelectionGuide(stage, { ...ON }));
        }
    });
    it('carries no ids, dates or counters', () => {
        for (const stage of ['storyboard', 'ir'] as const) {
            const g = buildVisualSelectionGuide(stage, ON);
            expect(g).not.toMatch(/\b\d{4}-\d{2}-\d{2}\b/);
            expect(g).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
        }
    });
    it('lists capacity, required inputs and forbidden interpretations per primitive', () => {
        const g = buildVisualSelectionGuide('storyboard', ON);
        expect(g).toContain('"waterfall"');
        expect(g).toContain('Holds 1–10 items, labels up to 24 characters');
        expect(g).toContain('Needs: a base with a value and unit');
        expect(g).toContain('Never: deltas that are not additive');
        expect(g).toContain('If it does not fit:');
    });
    it('names primitives in each stage\'s own vocabulary', () => {
        expect(buildVisualSelectionGuide('storyboard', ON)).toContain('"bar"');
        expect(buildVisualSelectionGuide('ir', ON)).toContain('bar-chart');
        expect(buildVisualSelectionGuide('ir', ON)).not.toContain('"bar"');
    });
    it('keeps the table-versus-chart rule and adds the consulting rule lines of the stage', () => {
        const sb = buildVisualSelectionGuide('storyboard', ON);
        expect(sb).toContain('Use a TABLE when the reader must look up exact values');
        expect(sb).toContain('Consulting rules:');
        expect(sb).toContain('One primary message per slide');
        // R15 is a designer-phase rule: in the IR guide only.
        expect(buildVisualSelectionGuide('ir', ON)).toContain('Add no rating, quadrant position, arrow or number');
        expect(sb).not.toContain('Add no rating, quadrant position, arrow or number');
    });
    it('omits ineligible primitives when the policy turns judgement visuals off', () => {
        const withJ = buildVisualSelectionGuide('storyboard', ON);
        const withoutJ = buildVisualSelectionGuide('storyboard', ON_JUDGEMENT_OFF);
        expect(withJ).toContain('"2x2"');
        expect(withJ).toContain('"harvey"');
        expect(withoutJ).not.toContain('"2x2"');
        expect(withoutJ).not.toContain('"harvey"');
        const irWithout = buildVisualSelectionGuide('ir', ON_JUDGEMENT_OFF);
        expect(irWithout).not.toContain('matrix-2x2');
        expect(irWithout).not.toContain('style "rating"');
    });
    it('never lists patterns (they reach the designer through its own menu)', () => {
        for (const stage of ['storyboard', 'ir'] as const) {
            const g = buildVisualSelectionGuide(stage, ON_PATTERNS);
            expect(g).not.toContain('key-figure');
            expect(g).not.toContain('kpi-row');
        }
    });
    it('lists no text-only block as a visual', () => {
        const g = buildVisualSelectionGuide('ir', ON);
        expect(g).not.toMatch(/ {2}- callout:/);
        expect(g).not.toMatch(/ {2}- paragraph:/);
    });
});
