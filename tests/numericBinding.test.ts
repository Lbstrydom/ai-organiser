import { describe, it, expect } from 'vitest';
import { checkBinding, extractOperands, type NumericBinding } from '../src/services/presentationIr/evidenceGrounding';
import { validateDeckIr } from '../src/services/presentationIr/slideIr';
import type { EvidenceSpan } from '../src/services/presentationIr/consultantStoryboard';

const span = (id: string, text: string): EvidenceSpan => ({ id, source_ref: 'note', text }) as EvidenceSpan;
const catalog = [
    span('e1', 'Harbor Freight Co revenue was $120 million in FY24, up from $100 million in FY23.'),
    span('e2', 'Churn fell to 4.5% in FY24. Active accounts: 2,000 of 8,000.'),
    span('e3', 'Orders were 0 in the pilot.'),
];
const b = (over: Partial<NumericBinding>): NumericBinding => ({
    id: 'n1', value: 120, unit: '$m', metric: 'revenue', period: 'FY24', op: 'identity', operands: ['e1#0'], ...over,
});

describe('extractOperands', () => {
    it('numbers each token with unit, scale and locator', () => {
        const ops = extractOperands(catalog[1]);
        expect(ops.map((o) => [o.id, o.value, o.unit, o.scale])).toEqual([
            ['e2#0', 4.5, '%', 'percent'], ['e2#1', 2000, '', 'absolute'], ['e2#2', 8000, '', 'absolute'],
        ]);
        const o = ops[0];
        expect(catalog[1].text.slice(o.locator.start, o.locator.end)).toBe('4.5%');
    });
    it('carries currency and magnitude in the unit and skips FY identifiers', () => {
        const ops = extractOperands(catalog[0]);
        expect(ops.map((o) => [o.value, o.unit])).toEqual([[120, '$m'], [100, '$m']]);
    });
});

describe('checkBinding', () => {
    it('legacy when there is no binding', () => {
        expect(checkBinding(undefined, catalog).state).toBe('legacy');
    });
    it('identity verified; unit spelled differently still agrees', () => {
        expect(checkBinding(b({}), catalog).state).toBe('verified');
        expect(checkBinding(b({ unit: '$ million' }), catalog).state).toBe('verified');
    });
    it('sum', () => {
        expect(checkBinding(b({ op: 'sum', value: 220, operands: ['e1#0', 'e1#1'] }), catalog).state).toBe('verified');
        expect(checkBinding(b({ op: 'sum', value: 221, operands: ['e1#0', 'e1#1'] }), catalog).state).toBe('invalid');
    });
    it('difference', () => {
        expect(checkBinding(b({ op: 'difference', value: 20, operands: ['e1#0', 'e1#1'] }), catalog).state).toBe('verified');
    });
    it('ratio', () => {
        expect(checkBinding(b({ op: 'ratio', value: 1.2, unit: '', operands: ['e1#0', 'e1#1'] }), catalog).state).toBe('verified');
    });
    it('percent-change is (b - a) / a * 100 with a the earlier value', () => {
        const ok = b({ op: 'percent-change', value: 20, unit: '%', operands: ['e1#1', 'e1#0'] });
        expect(checkBinding(ok, catalog).state).toBe('verified');
        // operands swapped computes (100-120)/120, not 20
        expect(checkBinding({ ...ok, operands: ['e1#0', 'e1#1'] }, catalog).state).toBe('invalid');
    });
    it('share is a / b * 100', () => {
        const s = b({ op: 'share', value: 25, unit: '%', metric: 'active accounts', period: 'Q3 2025', operands: ['e2#1', 'e2#2'] });
        expect(checkBinding(s, catalog).state).toBe('inferential');
        expect(checkBinding({ ...s, value: 26 }, catalog).state).toBe('invalid');
    });
    it('share verified when metric and period are in the span', () => {
        const s = b({ op: 'share', value: 25, unit: '%', metric: 'active accounts', period: 'FY24', operands: ['e2#1', 'e2#2'] });
        expect(checkBinding(s, catalog)).toEqual({ state: 'verified' });
    });
    it('rounding tolerance is half a unit of the last displayed decimal', () => {
        const base = b({ op: 'ratio', unit: '', operands: ['e1#0', 'e1#1'], period: undefined });
        expect(checkBinding({ ...base, value: 1.2, rounding: { decimals: 1, mode: 'half-up' } }, catalog).state).toBe('verified');
        const third = b({ op: 'share', unit: '%', operands: ['e2#1', 'e2#2'], metric: 'accounts', period: undefined });
        expect(checkBinding({ ...third, value: 25, rounding: { decimals: 0, mode: 'half-up' } }, catalog).state).toBe('verified');
        const pc = b({ op: 'percent-change', unit: '%', operands: ['e1#1', 'e1#0'], period: undefined });
        expect(checkBinding({ ...pc, value: 20, rounding: { decimals: 1, mode: 'half-up' } }, catalog).state).toBe('verified');
        // near the result is not enough: the value must BE its rounding at the stated decimals
        expect(checkBinding({ ...pc, value: 20.04, rounding: { decimals: 1, mode: 'half-up' } }, catalog).state).toBe('invalid');
        expect(checkBinding({ ...pc, value: 20.1, rounding: { decimals: 1, mode: 'half-up' } }, catalog).state).toBe('invalid');
        expect(checkBinding({ ...pc, value: 20.6, rounding: { decimals: 1, mode: 'half-up' } }, catalog).state).toBe('invalid');
        // without rounding, exact is required
        expect(checkBinding({ ...pc, value: 20.04 }, catalog).state).toBe('invalid');
    });
    it('a ratio carries no currency unit, and a stated population must be in the cited text', () => {
        const base = b({ op: 'ratio', unit: '', operands: ['e1#0', 'e1#1'], period: undefined, value: 1.2, rounding: { decimals: 1, mode: 'half-up' } });
        expect(checkBinding({ ...base, unit: '$m' }, catalog).state).toBe('invalid');
        expect(checkBinding({ ...base, unit: 'x' }, catalog).state).toBe('verified');
        expect(checkBinding({ ...base, population: 'Atlantis' }, catalog)).toMatchObject({ state: 'inferential', reason: expect.stringContaining('population') });
    });
    it('zero denominator is invalid', () => {
        const z = b({ op: 'ratio', unit: '', operands: ['e1#0', 'e3#0'], value: 1 });
        const r = checkBinding(z, catalog);
        expect(r.state).toBe('invalid');
        expect(r.reason).toMatch(/zero|unit/);
        const sh = b({ op: 'share', unit: '%', operands: ['e2#1', 'e3#0'], value: 1 });
        expect(checkBinding(sh, catalog).state).toBe('invalid');
        const pc = b({ op: 'percent-change', unit: '%', operands: ['e3#0', 'e2#1'], value: 1 });
        expect(checkBinding(pc, catalog)).toMatchObject({ state: 'invalid', reason: 'zero denominator' });
    });
    it('unit mismatch is invalid', () => {
        expect(checkBinding(b({ unit: '%' }), catalog)).toMatchObject({ state: 'invalid' });
        expect(checkBinding(b({ op: 'sum', value: 8100, unit: '', operands: ['e2#1', 'e1#0'] }), catalog).reason).toMatch(/units differ/);
    });
    it('unresolvable operand is invalid, never guessed', () => {
        expect(checkBinding(b({ operands: ['e9#0'] }), catalog).reason).toMatch(/does not resolve/);
        expect(checkBinding(b({ operands: ['e1#7'] }), catalog).state).toBe('invalid');
        expect(checkBinding(b({ operands: ['garbage'] }), catalog).state).toBe('invalid');
        expect(checkBinding(b({ operands: [] }), catalog).state).toBe('invalid');
    });
    it('non-finite value is invalid', () => {
        expect(checkBinding(b({ value: Number.NaN }), catalog).state).toBe('invalid');
    });
    it('inferential when metric or period cannot be confirmed from the span', () => {
        expect(checkBinding(b({ metric: 'headcount' }), catalog)).toMatchObject({ state: 'inferential' });
        expect(checkBinding(b({ period: 'FY19' }), catalog)).toMatchObject({ state: 'inferential' });
    });
});

describe('deck bindings in the IR', () => {
    const deck = {
        schemaVersion: 1,
        title: 'Plan',
        slides: [{
            id: 's1', type: 'content', title: 'Growth',
            blocks: [
                { kind: 'stat-grid', cards: [{ value: '12%', label: 'Growth' }] },
                { kind: 'bar-chart', bars: [{ label: 'A', pct: 40 }], axisLabel: 'Share (%)' },
                { kind: 'table', headers: ['k', 'v'], rows: [['a', '1']] },
                { kind: 'paragraph', text: 'Plain text 5%' },
            ],
        }],
    };
    it('a deck without binding fields round-trips byte-identically', () => {
        const r = validateDeckIr(deck, { policy: null });
        expect(r.ok).toBe(true);
        if (r.ok) expect(JSON.stringify(r.value)).toBe(JSON.stringify(deck));
    });
    it('carries valid binding fields and the deck table', () => {
        const withIds = structuredClone(deck) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
        withIds.slides[0].blocks[0].cards[0].bindingId = 'n1';
        withIds.slides[0].blocks[1].bars[0].bindingId = 'n2';
        withIds.slides[0].blocks[2].cellBindings = { '0,1': 'n3' };
        withIds.slides[0].blocks[3].bindingIds = ['n1'];
        withIds.bindings = { n1: { id: 'n1', value: 12, unit: '%', metric: 'growth', op: 'identity', operands: ['e1#0'], state: 'verified' } };
        const r = validateDeckIr(withIds, { policy: null });
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.bindings?.n1.state).toBe('verified');
            expect(JSON.stringify(r.value.slides)).toContain('"bindingId":"n2"');
        }
    });
    it('malformed or unknown binding data degrades and never rejects the deck', () => {
        const bad = structuredClone(deck) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
        bad.slides[0].blocks[0].cards[0].bindingId = 42;
        bad.slides[0].blocks[3].bindingIds = 'nope';
        bad.slides[0].blocks[2].cellBindings = { x: 1 };
        bad.bindings = { n1: { value: 'x' }, n2: null };
        const r = validateDeckIr(bad, { policy: null });
        expect(r.ok).toBe(true);
        if (r.ok) expect(JSON.stringify(r.value)).toBe(JSON.stringify(deck));
    });
});

describe('audit C r3 H2', () => {
    it('an inherited property name is an unknown op, never a crash', () => {
        for (const op of ['toString', '__proto__', 'constructor']) {
            expect(checkBinding({ id: 'x', value: 1, unit: '', metric: 'm', op: op as never, operands: [] }, [])).toMatchObject({ state: 'invalid' });
        }
    });
});
