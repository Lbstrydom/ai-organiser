import { describe, it, expect } from 'vitest';
import { irOccurrences, validateOccurrences } from '../src/services/presentationIr/occurrences';
import { validateDeckIr } from '../src/services/presentationIr/slideIr';

const bindings = {
    rev: { value: 120, unit: '$m', metric: 'revenue', period: 'FY24' },
    gr: { value: 12, unit: '%', metric: 'growth' },
    cell: { value: 4.5, unit: '%', metric: 'churn' },
    bar: { value: 40, unit: '%', metric: 'share' },
};

function deck(blocks: unknown[], extra: Record<string, unknown> = {}) {
    const r = validateDeckIr({ schemaVersion: 1, slides: [{ id: 's1', type: 'content', title: 'Results FY24', blocks, ...extra }] }, { policy: null });
    if (!r.ok) throw new Error(r.error);
    return r.value;
}
const rules = (d: ReturnType<typeof deck>) => validateOccurrences(irOccurrences(d), bindings).map((f) => f.ruleId);

describe('irOccurrences', () => {
    it('covers stat-grid, chart, table and prose numbers with paths and spans', () => {
        const d = deck([
            { kind: 'stat-grid', cards: [{ value: '$120m', label: 'Revenue', bindingId: 'rev' }] },
            { kind: 'bar-chart', bars: [{ label: 'A', pct: 40, bindingId: 'bar' }], axisLabel: 'Share (%)' },
            { kind: 'table', headers: ['Metric', 'Churn %'], rows: [['Q1', '4.5']], cellBindings: { '0,1': 'cell' } },
            { kind: 'paragraph', text: 'Growth hit 12% this year.', bindingIds: ['gr'] },
            { kind: 'bullets', items: ['one 7', 'none'] },
        ]);
        const o = irOccurrences(d);
        expect(o.map((x) => x.displayed)).toEqual(['$120m', '40', '4.5', '12%', '7']);
        expect(o[0]).toMatchObject({ slideId: 's1', path: 'slides.0.blocks.0.cards.0.value#0', value: 120, unit: '$m', bindingId: 'rev' });
        expect(o[2].path).toBe('slides.0.blocks.2.rows.0.1#0');
        expect(o[3]).toMatchObject({ bindingIds: ['gr'], span: { start: 11, end: 14 } });
        expect(o[4].bindingId).toBeUndefined();
    });
    it('reads two-column children', () => {
        const d = deck([{ kind: 'two-column', left: [{ kind: 'paragraph', text: 'a 5' }], right: [] }]);
        expect(irOccurrences(d)[0].path).toBe('slides.0.blocks.0.left.0.text#0');
    });
    it('a deck with no bound numbers yields no findings', () => {
        expect(rules(deck([{ kind: 'paragraph', text: 'Churn was 99%' }]))).toEqual([]);
        expect(validateOccurrences(irOccurrences(deck([])), undefined)).toEqual([]);
    });
});

describe('validateOccurrences', () => {
    it('a stat-grid value that matches its binding is clean', () => {
        expect(rules(deck([{ kind: 'stat-grid', cards: [{ value: '$120m', label: 'Revenue', bindingId: 'rev' }] }]))).toEqual([]);
    });
    it('a stat-grid value changed with its id kept is OCC-VALUE-CHANGED', () => {
        const d = deck([{ kind: 'stat-grid', cards: [{ value: '$150m', label: 'Revenue', bindingId: 'rev' }] }]);
        const f = validateOccurrences(irOccurrences(d), bindings);
        expect(f.map((x) => x.ruleId)).toEqual(['OCC-VALUE-CHANGED']);
        expect(f[0]).toMatchObject({ source: 'code', status: 'shadow', subject: { slideId: 's1', path: 'slides.0.blocks.0.cards.0.value#0' } });
    });
    it('a chart value changed with its id kept; unchanged one is fine; unit from the axis counts', () => {
        expect(rules(deck([{ kind: 'bar-chart', bars: [{ label: 'A', pct: 55, bindingId: 'bar' }], axisLabel: 'Share (%)' }]))).toEqual(['OCC-VALUE-CHANGED']);
        expect(rules(deck([{ kind: 'bar-chart', bars: [{ label: 'A', pct: 40, bindingId: 'bar' }], axisLabel: 'Share (%)' }]))).toEqual([]);
    });
    it('a unit dropped by the designer is flagged (P1 acceptance)', () => {
        expect(rules(deck([{ kind: 'stat-grid', cards: [{ value: '12', label: 'Growth', bindingId: 'gr' }] }]))).toEqual(['OCC-UNIT-DROPPED']);
        expect(rules(deck([{ kind: 'stat-grid', cards: [{ value: '$120', label: 'Revenue FY24', bindingId: 'rev' }] }]))).toEqual(['OCC-UNIT-DROPPED']);
        expect(rules(deck([{ kind: 'bar-chart', bars: [{ label: 'A', pct: 40, bindingId: 'bar' }], axisLabel: 'Index' }]))).toEqual(['OCC-UNIT-DROPPED']);
        // unit carried by the label instead
        expect(rules(deck([{ kind: 'stat-grid', cards: [{ value: '12', label: 'Growth (%)', bindingId: 'gr' }] }]))).toEqual([]);
    });
    it('a table cell bound by position is checked', () => {
        const t = (cell: string) => deck([{ kind: 'table', headers: ['Metric', 'Churn %'], rows: [['Q1', cell]], cellBindings: { '0,1': 'cell' } }]);
        expect(rules(t('4.5'))).toEqual([]);
        expect(rules(t('5.4'))).toEqual(['OCC-VALUE-CHANGED']);
    });
    it('prose with a different number but a valid id is flagged; extra unrelated numbers are not', () => {
        const p = (text: string) => deck([{ kind: 'paragraph', text, bindingIds: ['gr'] }]);
        expect(rules(p('Growth hit 18% this year.'))).toEqual(['OCC-VALUE-CHANGED']);
        expect(rules(p('Growth hit 12% over 3 years.'))).toEqual([]);
        expect(rules(p('Growth was strong.'))).toEqual(['OCC-VALUE-CHANGED']);
    });
    it('a mismatch on one occurrence does not touch another use of the same binding', () => {
        const d = deck([
            { kind: 'stat-grid', cards: [{ value: '12%', label: 'Growth', bindingId: 'gr' }, { value: '13%', label: 'Growth', bindingId: 'gr' }] },
        ]);
        const f = validateOccurrences(irOccurrences(d), bindings);
        expect(f).toHaveLength(1);
        expect(f[0].subject.path).toContain('cards.1');
    });
    it('period dropped when the binding has one and the slide does not show it', () => {
        const shown = deck([{ kind: 'stat-grid', cards: [{ value: '$120m', label: 'Revenue', bindingId: 'rev' }] }]); // title has FY24
        expect(rules(shown)).toEqual([]);
        const hidden = validateDeckIr({ schemaVersion: 1, slides: [{ id: 's1', type: 'content', title: 'Results', blocks: [{ kind: 'stat-grid', cards: [{ value: '$120m', label: 'Revenue', bindingId: 'rev' }] }] }] }, { policy: null });
        if (!hidden.ok) throw new Error(hidden.error);
        expect(rules(hidden.value)).toEqual(['OCC-PERIOD-DROPPED']);
    });
    it('an unknown binding id is skipped, not an error', () => {
        expect(rules(deck([{ kind: 'stat-grid', cards: [{ value: '9', label: 'X', bindingId: 'nope' }] }]))).toEqual([]);
    });
});

describe('an explicit unit on the token wins over the context (audit C r1 H7)', () => {
    it('reports "$120b" for a "$m" binding as a changed value even when the label says $m', async () => {
        const { irOccurrences, validateOccurrences } = await import('../src/services/presentationIr/occurrences');
        const deck = {
            schemaVersion: 2,
            bindings: { r: { id: 'r', value: 120, unit: '$m', metric: 'revenue', op: 'identity', operands: ['e1#0'], state: 'verified' } },
            slides: [{ id: 's1', type: 'content', title: 'Revenue grew', blocks: [{ kind: 'stat-grid', cards: [{ value: '$120b', label: 'Revenue ($m)', bindingId: 'r' }] }] }],
        } as never;
        const rules = validateOccurrences(irOccurrences(deck), (deck as { bindings: never }).bindings).map((f) => f.ruleId);
        expect(rules).toContain('OCC-VALUE-CHANGED');
        expect(rules).not.toContain('OCC-UNIT-DROPPED');
    });
});

describe('audit C r2 H2', () => {
    it('a plain bound count shown as a percentage is a changed value', async () => {
        const { irOccurrences, validateOccurrences } = await import('../src/services/presentationIr/occurrences');
        const deck = {
            schemaVersion: 2,
            bindings: { c: { id: 'c', value: 60, unit: '', metric: 'customers', op: 'identity', operands: ['e1#0'], state: 'verified' } },
            slides: [{ id: 's1', type: 'content', title: 'Customers grew', blocks: [{ kind: 'stat-grid', cards: [{ value: '60%', label: 'Customers', bindingId: 'c' }] }] }],
        } as never;
        expect(validateOccurrences(irOccurrences(deck), (deck as { bindings: never }).bindings).map((f) => f.ruleId)).toContain('OCC-VALUE-CHANGED');
    });
    it('so is one shown with a magnitude (audit C r3 H3)', async () => {
        const { irOccurrences, validateOccurrences } = await import('../src/services/presentationIr/occurrences');
        const deck = {
            schemaVersion: 2,
            bindings: { c: { id: 'c', value: 60, unit: '', metric: 'customers', op: 'identity', operands: ['e1#0'], state: 'verified' } },
            slides: [{ id: 's1', type: 'content', title: 'Customers grew', blocks: [{ kind: 'stat-grid', cards: [{ value: '60k', label: 'Customers', bindingId: 'c' }] }] }],
        } as never;
        expect(validateOccurrences(irOccurrences(deck), (deck as { bindings: never }).bindings).map((f) => f.ruleId)).toContain('OCC-VALUE-CHANGED');
    });
});

describe('audit C r4 H1', () => {
    it('a unit component the binding lacks is a changed value', async () => {
        const { irOccurrences, validateOccurrences } = await import('../src/services/presentationIr/occurrences');
        for (const [unit, shown] of [['$', '$60m'], ['m', '$60m']]) {
            const deck = {
                schemaVersion: 2,
                bindings: { c: { id: 'c', value: 60, unit, metric: 'sales', op: 'identity', operands: ['e1#0'], state: 'verified' } },
                slides: [{ id: 's1', type: 'content', title: 'Sales grew', blocks: [{ kind: 'stat-grid', cards: [{ value: shown, label: 'Sales', bindingId: 'c' }] }] }],
            } as never;
            expect(validateOccurrences(irOccurrences(deck), (deck as { bindings: never }).bindings).map((f) => f.ruleId)).toContain('OCC-VALUE-CHANGED');
        }
    });
});
