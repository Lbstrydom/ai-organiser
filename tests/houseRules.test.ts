import { describe, it, expect } from 'vitest';
import { runHouseRules } from '../src/services/presentationIr/houseRules';
import { POLICY_ALL_OFF, resolvePolicy } from '../src/services/presentationIr/featurePolicy';
import { checkDirectDeck } from '../src/services/chat/slideDesignerStage';
import type { SlideDeckIr } from '../src/services/presentationIr/slideIr';

const on = resolvePolicy({ framework: true, overrides: { statusColours: true } }, { planMode: 'storyline' }).policy;
const frameworkOnly = resolvePolicy({ framework: true }, { planMode: 'storyline' }).policy;

const deck = (blocks: unknown[]): SlideDeckIr => ({ schemaVersion: 2, slides: [{ id: 's1', type: 'content', title: 'Delivery is mostly on plan', blocks }] } as unknown as SlideDeckIr);
const bars = (colors: (string | undefined)[]) => ({ kind: 'bar-chart', bars: colors.map((c, i) => ({ label: `Unit ${i}`, pct: 10 * (i + 1), ...(c ? { color: c } : {}) })) });
const cards = (list: { title: string; status?: string; note?: string }[]) => ({ kind: 'pattern', pattern: 'status-cards', cards: list });

describe('house rules (R10 emphasis, status contradiction)', () => {
    it('are silent with statusColours off (all-off and framework defaults)', () => {
        const d = deck([bars(['C62828', '2E7D32']), cards([{ title: 'Billing', status: 'off-track', note: 'On track for March' }, { title: 'Hiring', status: 'done' }])]);
        expect(runHouseRules(d, { policy: POLICY_ALL_OFF })).toEqual([]);
        expect(runHouseRules(d, { policy: frameworkOnly })).toEqual([]);
    });

    it('flag a chart with two emphasis colours, not one accent among greys or no colours', () => {
        expect(runHouseRules(deck([bars(['C62828', '2E7D32', '999999'])]), { policy: on }).map((f) => f.ruleId)).toEqual(['V-EMPHASIS']);
        expect(runHouseRules(deck([bars(['C62828', '999999', 'CCCCCC'])]), { policy: on })).toEqual([]);
        expect(runHouseRules(deck([bars([undefined, undefined])]), { policy: on })).toEqual([]);
        const f = runHouseRules(deck([bars(['C62828', '2E7D32'])]), { policy: on })[0];
        expect(f).toMatchObject({ source: 'code', status: 'shadow', subject: { slideId: 's1', path: 'blocks.0' } });
    });

    it('flag a status card whose words name another status, but not a negated or matching one', () => {
        const d = deck([cards([
            { title: 'Billing', status: 'off-track', note: 'On track for March' },
            { title: 'Hiring', status: 'at-risk', note: 'Not on track yet' },
            { title: 'Support', status: 'on-track', note: 'On schedule' },
            { title: 'Data', note: 'Blocked by access' },
        ])]);
        const r = runHouseRules(d, { policy: on });
        expect(r.map((f) => f.subject.path)).toEqual(['blocks.0.cards.0']);
        expect(r[0].ruleId).toBe('STATUS-CONTRADICTION');
        expect(r[0].evidence.detail).toContain('On track');
    });

    it('join the direct-deck checks only when the member is on', () => {
        const d = deck([bars(['C62828', '2E7D32'])]);
        const withOn = checkDirectDeck(d, { ...on, slideChecks: 'shadow' });
        expect(withOn.some((f) => f.ruleId === 'V-EMPHASIS')).toBe(true);
        expect(checkDirectDeck(d, { ...frameworkOnly, slideChecks: 'shadow' }).some((f) => f.ruleId === 'V-EMPHASIS')).toBe(false);
    });
});

describe('numeric bindings in the deck checks (§4.1)', () => {
    const bound = {
        schemaVersion: 2,
        bindings: { b1: { id: 'b1', value: 42, unit: '%', metric: 'margin', op: 'identity', operands: ['e1#0'], state: 'verified' } },
        slides: [{ id: 's1', type: 'content', title: 'Margin reached a new high', blocks: [{ kind: 'stat-grid', cards: [{ value: '42', label: 'Margin', bindingId: 'b1' }] }] }],
    } as unknown as SlideDeckIr;

    it('report a dropped unit only with bindings on', () => {
        const withBindings = resolvePolicy({ framework: true, overrides: { bindings: true } }, { planMode: 'storyline' }).policy;
        expect(checkDirectDeck(bound, withBindings).map((f) => f.ruleId)).toContain('OCC-UNIT-DROPPED');
        expect(checkDirectDeck(bound, frameworkOnly).some((f) => f.ruleId.startsWith('OCC-'))).toBe(false);
    });
});

describe('one precision per metric under numberFormat (R11)', () => {
    const d = {
        schemaVersion: 2,
        bindings: {
            a: { id: 'a', value: 4.2, unit: '%', metric: 'growth', op: 'identity', operands: ['e1#0'], state: 'verified' },
            b: { id: 'b', value: 4.25, unit: '%', metric: 'growth', op: 'identity', operands: ['e1#1'], state: 'verified' },
        },
        slides: [
            { id: 's1', type: 'content', title: 'Growth held up', blocks: [{ kind: 'stat-grid', cards: [{ value: '4.2%', label: 'Growth', bindingId: 'a' }] }] },
            { id: 's2', type: 'content', title: 'Growth held up again', blocks: [{ kind: 'stat-grid', cards: [{ value: '4.25%', label: 'Growth', bindingId: 'b' }] }] },
        ],
    } as unknown as SlideDeckIr;
    it('flags mixed precision only with the member on', () => {
        const nf = resolvePolicy({ framework: true, overrides: { numberFormat: true } }, { planMode: 'storyline' }).policy;
        expect(checkDirectDeck(d, nf).map((f) => f.ruleId)).toContain('NUM-PRECISION');
        expect(checkDirectDeck(d, frameworkOnly).some((f) => f.ruleId === 'NUM-PRECISION')).toBe(false);
    });
});

describe('audit C r1 medium fixes', () => {
    it('checks a chart inside a two-column block at its own path (M15)', () => {
        const d = deck([{ kind: 'two-column', left: [{ kind: 'paragraph', text: 'Context' }], right: [bars(['C62828', '2E7D32'])] }]);
        expect(runHouseRules(d, { policy: on }).map((f) => f.subject.path)).toEqual(['blocks.0.right.0']);
    });

    it('valueMatches follows half-up rounding (M7)', async () => {
        const { valueMatches } = await import('../src/services/presentationIr/numberFormat');
        expect(valueMatches(13, 0, 12.5)).toBe(true);
        expect(valueMatches(12, 0, 12.5)).toBe(false);
        expect(valueMatches(4.2, 1, 4.24)).toBe(true);
    });

    it('a period stated in a footnote counts as shown (M2)', async () => {
        const { irOccurrences, validateOccurrences } = await import('../src/services/presentationIr/occurrences');
        const d = {
            schemaVersion: 2,
            bindings: { r: { id: 'r', value: 120, unit: '$m', metric: 'revenue', period: 'FY24', op: 'identity', operands: ['e1#0'], state: 'verified' } },
            slides: [{ id: 's1', type: 'content', title: 'Revenue grew', footnotes: ['All figures are for FY24'], blocks: [{ kind: 'stat-grid', cards: [{ value: '$120m', label: 'Revenue', bindingId: 'r' }] }] }],
        } as unknown as SlideDeckIr;
        expect(validateOccurrences(irOccurrences(d), (d as unknown as { bindings: never }).bindings).map((f) => f.ruleId)).not.toContain('OCC-PERIOD-DROPPED');
    });
});
