import { describe, it, expect } from 'vitest';
import { formatNumber, precisionConflicts, roundHalfUp, decimalsOf } from '../src/services/presentationIr/numberFormat';
import type { Occurrence } from '../src/services/presentationIr/occurrences';

describe('formatNumber', () => {
    it('thousands separator and default decimals', () => {
        expect(formatNumber(1234567)).toBe('1,234,567');
        expect(formatNumber(1234.5)).toBe('1,234.5');
        expect(formatNumber(1234.5678)).toBe('1,234.57');
        expect(formatNumber(-1234)).toBe('-1,234');
    });
    it('percent, currency and magnitude', () => {
        expect(formatNumber(12.34, { unit: '%' })).toBe('12.3%');
        expect(formatNumber(12, { unit: '%' })).toBe('12%');
        expect(formatNumber(4.25, { unit: '$m' })).toBe('$4.25m');
        expect(formatNumber(-50, { unit: '€' })).toBe('-€50');
        expect(formatNumber(1500, { unit: '£' })).toBe('£1,500');
    });
    it('explicit decimals round half up', () => {
        expect(formatNumber(2.5, { decimals: 0 })).toBe('3');
        expect(formatNumber(1.005, { decimals: 2 })).toBe('1.01');
        expect(formatNumber(-2.5, { decimals: 0 })).toBe('-3');
        expect(formatNumber(7, { decimals: 2, unit: '%' })).toBe('7.00%');
    });
    it('locales and non-finite', () => {
        expect(formatNumber(1234.5, { locale: 'de' })).toBe('1.234,5');
        expect(formatNumber(1234.5, { locale: 'fr' })).toBe('1\u202f234,5');
        expect(formatNumber(1234.5, { locale: 'xx' })).toBe('1,234.5');
        expect(formatNumber(Number.NaN)).toBe('');
    });
    it('helpers', () => {
        expect(roundHalfUp(0.125, 2)).toBe(0.13);
        expect(decimalsOf('1,234.50')).toBe(2);
        expect(decimalsOf('12')).toBe(0);
    });
});

const occ = (path: string, displayed: string, value: number, bindingId: string): Occurrence => ({
    slideId: 's1', path, displayed, value, bindingId, group: path,
});

describe('precisionConflicts', () => {
    const bindings = {
        a: { metric: 'Net revenue', value: 12.5 },
        b: { metric: 'net  revenue', value: 12.5 },
        c: { metric: 'Churn', value: 4 },
    };
    it('lists one metric shown with different precision (12.5 and 13)', () => {
        const r = precisionConflicts([occ('p1', '12.5', 12.5, 'a'), occ('p2', '13', 13, 'b')], bindings);
        expect(r).toHaveLength(1);
        expect(r[0].decimals).toEqual([0, 1]);
    });
    it('detects 1 vs 2 decimals for the same metric', () => {
        const r = precisionConflicts([occ('p1', '12.5', 12.5, 'a'), occ('p2', '12.50', 12.5, 'b')], bindings);
        expect(r).toHaveLength(1);
        expect(r[0].metric).toBe('net revenue');
        expect(r[0].decimals).toEqual([1, 2]);
    });
    it('same precision and different metrics are fine; a wrong value is not counted', () => {
        expect(precisionConflicts([occ('p1', '12.5', 12.5, 'a'), occ('p2', '4.0', 4, 'c')], bindings)).toEqual([]);
        expect(precisionConflicts([occ('p1', '12.5', 12.5, 'a'), occ('p2', '99.25', 99.25, 'b')], bindings)).toEqual([]);
    });
});

describe('decimalsOf in both conventions (audit C r1 H3)', () => {
    it('reads the decimal mark, not a thousands mark', async () => {
        const { decimalsOf, formatNumber } = await import('../src/services/presentationIr/numberFormat');
        expect(decimalsOf(formatNumber(1234.5, { locale: 'de', decimals: 1 }))).toBe(1);
        expect(decimalsOf(formatNumber(1234.5, { locale: 'de', decimals: 2 }))).toBe(2);
        expect(decimalsOf('1,234.56')).toBe(2);
        expect(decimalsOf('1,234')).toBe(0);
        expect(decimalsOf('4,25 %')).toBe(2);
        expect(decimalsOf('1.234.567')).toBe(0);
        expect(decimalsOf('12.5%')).toBe(1);
    });
});

describe('audit C r2 H3', () => {
    it('reads "4.125" as three decimals when it was parsed as a fraction', async () => {
        const { decimalsOf } = await import('../src/services/presentationIr/numberFormat');
        expect(decimalsOf('4.125', 4.125)).toBe(3);
        expect(decimalsOf('4,125', 4125)).toBe(0);
    });
});

describe('audit C r3 H4', () => {
    it('"4.000" read as four keeps its three decimals', async () => {
        const { decimalsOf, valueMatches } = await import('../src/services/presentationIr/numberFormat');
        expect(decimalsOf('4.000', 4)).toBe(3);
        expect(decimalsOf('4,000', 4000)).toBe(0);
        expect(valueMatches(4, decimalsOf('4.000', 4), 4.4)).toBe(false);
    });
});

describe('audit C r4 H2', () => {
    it('signs and a zero integer part are read right', async () => {
        const { decimalsOf } = await import('../src/services/presentationIr/numberFormat');
        expect(decimalsOf('-1,234', -1234)).toBe(0);
        expect(decimalsOf('0.000', 0)).toBe(3);
        expect(decimalsOf('-4.125', -4.125)).toBe(3);
    });
});
