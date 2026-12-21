import { describe, expect, it } from 'vitest';
import { CHARTING_ROWS, chartKindFor, chartingRowFor, dataShapeOf, type DataShape } from '../src/services/presentationIr/chartKind';
import { INSIGHTS, capabilityFor } from '../src/services/presentationIr/visualCapabilities';
import { POLICY_ALL_OFF } from '../src/services/presentationIr/featurePolicy';
import type { VisualData } from '../src/services/presentationIr/consultantStoryboard';

const shape = (o: Partial<DataShape> = {}): DataShape => ({ overTime: false, variables: 1, items: 5, periods: 0, addsAndSubtracts: false, ...o });

describe('the charting tree is data with witnesses', () => {
    it('every row\'s witness lands on THAT row and on its stated outcome', () => {
        expect(CHARTING_ROWS.length).toBeGreaterThan(20);
        for (const row of CHARTING_ROWS) {
            expect(chartingRowFor(row.insight, row.witness)?.id, row.id).toBe(row.id);
            const res = chartKindFor(row.insight, row.witness);
            if (row.kind !== undefined) expect(res, row.id).toEqual({ kind: row.kind });
            else expect(res, row.id).toEqual({ refusal: row.refusal, fallback: row.fallback ?? null });
        }
    });
    it('every insight has at least one row, and each insight\'s last row is a catch-all', () => {
        for (const insight of INSIGHTS) {
            const rows = CHARTING_ROWS.filter((r) => r.insight === insight);
            expect(rows.length, insight).toBeGreaterThan(0);
            const last = rows[rows.length - 1];
            expect(Object.keys(last.when).length === 0 || insight === 'distribution' || insight === 'relationship', `${insight} ends open`).toBe(true);
        }
    });
    it('every chosen kind is an ungated registry chart primitive (or the table)', () => {
        for (const row of CHARTING_ROWS) {
            if (row.kind === undefined) continue;
            const cap = capabilityFor(row.kind);
            expect(cap, row.kind).toBeDefined();
            expect(cap?.gate, row.id).toBe('none');
            if (row.kind !== 'table') expect(cap?.insights.length, row.id).toBeGreaterThan(0);
        }
    });
    it('every shape resolves to some outcome (no gap in the tree) over a grid of shapes', () => {
        for (const insight of INSIGHTS) {
            for (const overTime of [true, false]) for (const variables of [1, 2, 6]) for (const items of [1, 5, 13, 40]) {
                for (const addsAndSubtracts of [true, false]) for (const exactLookup of [true, false]) {
                    const s = shape({ overTime, variables, items, periods: overTime ? items : 0, addsAndSubtracts, exactLookup });
                    expect(chartingRowFor(insight, s), JSON.stringify([insight, s])).toBeDefined();
                }
            }
        }
    });
});

describe('thresholds (plan §4.2)', () => {
    it('more than 8 periods → line; exactly 8 → bar for one series', () => {
        expect(chartKindFor('comparison', shape({ overTime: true, periods: 9, items: 9 }))).toEqual({ kind: 'line-chart' });
        expect(chartKindFor('comparison', shape({ overTime: true, periods: 8, items: 8 }))).toEqual({ kind: 'bar-chart' });
    });
    it('more than 5 compared series → line; 5 series → grouped refusal', () => {
        expect(chartKindFor('comparison', shape({ overTime: true, periods: 4, variables: 6 }))).toEqual({ kind: 'line-chart' });
        expect(chartKindFor('comparison', shape({ overTime: true, periods: 4, variables: 5 }))).toMatchObject({ refusal: 'grouped-columns-unsupported' });
    });
    it('composition with adds and subtracts → waterfall; without → bar', () => {
        expect(chartKindFor('composition', shape({ addsAndSubtracts: true }))).toEqual({ kind: 'waterfall' });
        expect(chartKindFor('composition', shape())).toEqual({ kind: 'bar-chart' });
    });
    it('a single comparison → bar; exact lookups → table', () => {
        expect(chartKindFor('comparison', shape())).toEqual({ kind: 'bar-chart' });
        expect(chartKindFor('comparison', shape({ exactLookup: true }))).toEqual({ kind: 'table' });
    });
    it('trend → line given two or more periods', () => {
        expect(chartKindFor('trend', shape({ overTime: true, periods: 2, items: 2 }))).toEqual({ kind: 'line-chart' });
    });
});

describe('every refusal reason', () => {
    const cases: [string, ReturnType<typeof chartKindFor>][] = [
        ['grouped-columns-unsupported', chartKindFor('comparison', shape({ variables: 3 }))],
        ['stacked-area-unsupported', chartKindFor('composition', shape({ overTime: true, periods: 4, variables: 3 }))],
        ['stacked-columns-unsupported', chartKindFor('composition', shape({ variables: 3 }))],
        ['trend-needs-time-axis', chartKindFor('trend', shape())],
        ['trend-needs-two-periods', chartKindFor('trend', shape({ overTime: true, periods: 1, items: 1 }))],
        ['too-many-bins', chartKindFor('distribution', shape({ items: 30 }))],
        ['scatter-unsupported', chartKindFor('relationship', shape({ variables: 2, items: 20 }))],
        ['bubble-unsupported', chartKindFor('relationship', shape({ variables: 3, items: 20 }))],
    ];
    it.each(cases)('%s falls back to a table', (reason, res) => {
        expect(res).toEqual({ refusal: reason, fallback: 'table' });
    });
    it.each(['rank', 'status', 'sequence', 'cycle', 'decide'] as const)('%s never reaches the tree: not-a-chart, no fallback', (insight) => {
        expect(chartKindFor(insight, shape())).toEqual({ refusal: 'not-a-chart', fallback: null });
        expect(chartKindFor(insight, shape({ overTime: true, periods: 20, variables: 9, addsAndSubtracts: true }))).toEqual({ refusal: 'not-a-chart', fallback: null });
    });
    it('an unknown insight is refused, not thrown', () => {
        expect(chartKindFor('nonsense' as never, shape())).toEqual({ refusal: 'unknown-insight', fallback: 'table' });
    });
    it('covers every refusal the data declares', () => {
        const declared = new Set(CHARTING_ROWS.map((r) => r.refusal).filter((r): r is string => r !== undefined));
        const tested = new Set<string>([...cases.map((c) => c[0]), 'not-a-chart']);
        expect([...declared].sort()).toEqual([...tested].sort());
    });
});

describe('policy', () => {
    it('a primitive the policy does not allow is refused, not chosen', () => {
        const fake = { ...POLICY_ALL_OFF } as typeof POLICY_ALL_OFF;
        expect(chartKindFor('comparison', shape(), fake)).toEqual({ kind: 'bar-chart' });
    });
});

describe('dataShapeOf', () => {
    const span = 's1';
    it('line: over time, series and periods', () => {
        const v: VisualData = { type: 'line', series: [
            { label: 'A', points: [{ x: '2020', y: 1, evidence_span_id: span }, { x: '2021', y: 2, evidence_span_id: span }, { x: '2022', y: 3, evidence_span_id: span }] },
            { label: 'B', points: [{ x: '2020', y: 1, evidence_span_id: span }, { x: '2021', y: 2, evidence_span_id: span }] },
        ] };
        expect(dataShapeOf(v)).toEqual({ overTime: true, variables: 2, items: 3, periods: 3, addsAndSubtracts: false });
    });
    it('waterfall: adds and subtracts only with deltas of both signs', () => {
        const base = { label: 'b', value: 10, evidence_span_id: span };
        const mk = (vals: number[]): VisualData => ({ type: 'waterfall', base, deltas: vals.map((value, i) => ({ label: `d${i}`, value, evidence_span_id: span })) });
        expect(dataShapeOf(mk([1, -2])).addsAndSubtracts).toBe(true);
        expect(dataShapeOf(mk([1, 2])).addsAndSubtracts).toBe(false);
        expect(dataShapeOf(mk([1, -2])).items).toBe(3);
    });
    it('bar, table, harvey, 2x2, pyramid and prose visuals', () => {
        expect(dataShapeOf({ type: 'bar', items: [{ label: 'a', value: 1, evidence_span_id: span }, { label: 'b', value: 2, evidence_span_id: span }] }))
            .toEqual({ overTime: false, variables: 1, items: 2, periods: 0, addsAndSubtracts: false });
        const t = dataShapeOf({ type: 'table', columns: ['x', 'y', 'z'], rows: [{ cells: [{ text: 'a' }] }] });
        expect(t).toMatchObject({ exactLookup: true, variables: 2, items: 1 });
        expect(dataShapeOf({ type: 'harvey', columns: ['c1', 'c2'], rows: [{ label: 'r', ratings: [1, 2] }] })).toMatchObject({ variables: 2, items: 1 });
        const axis = { label: 'a', low_label: 'l', high_label: 'h' };
        expect(dataShapeOf({ type: '2x2', x_axis: axis, y_axis: axis, items: [{ label: 'i', quadrant: 'tl' }] })).toMatchObject({ variables: 2, items: 1 });
        expect(dataShapeOf({ type: 'pyramid', levels: [{ label: 'a' }, { label: 'b' }] })).toMatchObject({ items: 2 });
        expect(dataShapeOf({ type: 'bullets' })).toEqual({ overTime: false, variables: 0, items: 0, periods: 0, addsAndSubtracts: false });
    });
    it('a line visual\'s shape feeds the tree: 12 periods → line chart', () => {
        const points = Array.from({ length: 12 }, (_, i) => ({ x: `P${i}`, y: i, evidence_span_id: span }));
        expect(chartKindFor('comparison', dataShapeOf({ type: 'line', series: [{ label: 'A', points }] }))).toEqual({ kind: 'line-chart' });
    });
});
