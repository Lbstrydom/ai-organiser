/**
 * Each matter once in the part read first: a figure the note already says is not listed (values compared by number, scale, unit and
 * currency, hedges left out, direction kept), and a Worth knowing row that a kept Bottom line bullet tells moves to Also discussed.
 * Every rule is general; the sentences here are invented.
 */
import { describe, expect, it } from 'vitest';
import {
    BRIEF_BOUNDS, WORTH_KNOWING_MAX, buildBrief, figureSaid, isExecBrief, isStoredExecBrief, type BriefInput, type BriefReply, type ExecBriefV1, type Row,
} from '../src/services/meetingPipeline/execBrief';
import { renderBriefBody } from '../src/services/meetingPipeline/execBriefRender';
import type { Figure } from '../src/services/meetingPipeline/glanceSections';

const input = (rows: Row[], over: Partial<BriefInput> = {}): BriefInput => ({
    rows, later: [], agenda: [], header: { attendees: [], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Louis'], ...over,
});
const reply = (over: Partial<BriefReply> = {}): BriefReply => ({ bullets: [], worth: [], figures: [], options: [], dropped: 0, ...over });
const fig = (label: string, value: string): Figure => ({ label, value, at: '01:00' });
const change = (label: string, from: string, to: string): Figure => ({ label, from, to, at: '01:00' });
const brief = (i: BriefInput, r: BriefReply | null): ExecBriefV1 => {
    const made = buildBrief(i, r);
    if (!made.ok) throw new Error(made.error);
    expect(isExecBrief(made.value.brief)).toBe(true);
    return made.value.brief;
};
const idsOf = (b: ExecBriefV1): string[] => [...b.sections.decided, ...b.sections.open, ...b.sections.worth, ...b.detail.alsoDiscussed, ...b.detail.dropped, ...b.detail.small]
    .flatMap((l) => (l.id ? [l.id] : []));

const ORDER_ROW = 'The large order will be booked next year because the opening and the advance payment cannot happen in time, giving roughly EUR 200 million of order intake at the start of the year.';
const ORDER_BULLET = 'The large order will book next year, roughly EUR 200 million of order intake, and the law firm stays on standby.';

describe('a figure is said by the same value written another way', () => {
    it('case 1: the value in the Bottom line bullet says the figure, though the label has extra words', () => {
        const rows: Row[] = [{ id: 'N1', kind: 'inform-point', text: ORDER_ROW }];
        const b = brief(input(rows), reply({ bullets: [{ kind: 'upshot', text: ORDER_BULLET, ids: ['N1'] }], worth: ['N1'], figures: [fig('Expected order intake booked at start of next year', 'some 200 million euro roughly')] }));
        expect([...b.sections.worth, ...b.detail.alsoDiscussed].map((l) => l.label)).not.toContain('Expected order intake booked at start of next year');
    });
    it('case 2: "like 15% more" is said by "about 15% higher"', () => {
        const rows: Row[] = [{ id: 'D1', kind: 'decision', text: 'The team was told the current price is about 15% higher' }];
        const b = brief(input(rows), reply({ figures: [fig('Newest price versus the April price', 'like 15% more')] }));
        expect(b.sections.worth).toHaveLength(0);
        expect(b.detail.alsoDiscussed).toHaveLength(0);
    });
    it.each([
        ['EUR 200 million', 'roughly €200m of intake'],
        ['some 200 million euro roughly', 'EUR 200 million of intake'],
        ['200 million euros', 'intake of EUR 200 million'],
        ['about 3%', 'the rate is 3 percent'],
        ['$1.5bn', 'spend of $1.5 billion'],
    ])('value "%s" is said by a line holding the same amount written as "%s"', (value, said) => {
        expect(figureSaid({ label: 'Order intake', values: [value] }, [`Order intake: ${said}`])).toBe(true);
    });
    it('hedges on either side are left out', () => {
        expect(figureSaid({ label: 'Order intake', values: ['3%'] }, ['Order intake about 3% or so'])).toBe(true);
        expect(figureSaid({ label: 'Order intake', values: ['roughly 3% approximately'] }, ['Order intake 3%'])).toBe(true);
    });
});

describe('a figure is never said by another value, currency, scale or direction', () => {
    it('another currency or scale is another figure', () => {
        expect(figureSaid({ label: 'Order intake', values: ['EUR 200 million'] }, ['Order intake: USD 200 million'])).toBe(false);
        expect(figureSaid({ label: 'Order intake', values: ['EUR 200 million'] }, ['Order intake: 200 million'])).toBe(false);
        expect(figureSaid({ label: 'Order intake', values: ['200 million'] }, ['Order intake: 200 thousand'])).toBe(false);
        expect(figureSaid({ label: 'Order intake', values: ['200 million'] }, ['Order intake: 20 million'])).toBe(false);
    });
    it('an increase and a decrease are different figures, whatever the words', () => {
        expect(figureSaid({ label: 'Price', values: ['15% more'] }, ['The price is about 15% lower'])).toBe(false);
        expect(figureSaid({ label: 'Price', values: ['15% less'] }, ['The price is about 15% higher'])).toBe(false);
        expect(figureSaid({ label: 'Cost decrease', values: ['3%'] }, ['The cost increase was 3%'])).toBe(false);
        expect(figureSaid({ label: 'Price', values: ['15% more'] }, ['The price is 15%'])).toBe(false);
        expect(figureSaid({ label: 'Price', values: ['15% more'] }, ['The price is about 15% higher'])).toBe(true);
    });
    it('a change read the other way round is another change', () => {
        expect(figureSaid({ label: 'Headcount', values: ['5', '3'] }, ['The headcount goes from 3 to 5'])).toBe(false);
        expect(figureSaid({ label: 'Headcount', values: ['3', '5'] }, ['The headcount goes from 3 to 5'])).toBe(true);
    });
    it('the same value about another subject stays', () => {
        expect(figureSaid({ label: 'Revenue increase', values: ['3%'] }, ['Cost increase: 3%'])).toBe(false);
        expect(figureSaid({ label: 'Net revenue', values: ['3%'] }, ['Gross revenue is 3%'])).toBe(false);
        expect(figureSaid({ label: 'Cost increase', values: ['3%'] }, [], [{ label: 'Revenue increase', values: ['3%'] }])).toBe(false);
        expect(figureSaid({ label: 'Cost increase', values: ['3%'] }, [], [{ label: 'Cost increase', values: ['3%'] }])).toBe(true);
    });
    it('built into a brief: the other subject and the other direction stand as figures', () => {
        const rows: Row[] = [{ id: 'D1', kind: 'decision', text: 'The price is about 15% lower and cost increase is 3%' }];
        const b = brief(input(rows), reply({ figures: [fig('Price', 'like 15% more'), fig('Revenue increase', '3%')] }));
        expect(b.sections.worth.map((l) => l.label)).toEqual(['Price', 'Revenue increase']);
    });
});

describe('a bullet that tells one Worth knowing row moves that row to Also discussed', () => {
    const base: Row[] = [
        { id: 'N1', kind: 'inform-point', text: ORDER_ROW },
        ...[2, 3, 4, 5, 6, 7].map((n): Row => ({ id: `N${n}`, kind: 'inform-point', text: `Point number ${n} about the plant upgrade` })),
        { id: 'D1', kind: 'decision', text: 'Ship the pilot in March' },
    ];
    const picks = ['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7'];
    const bullet = { kind: 'upshot' as const, text: ORDER_BULLET, ids: ['N1'] };

    it('the top says it once, the row keeps its detail in Also discussed and the freed place goes to the next pick', () => {
        const b = brief(input(base), reply({ bullets: [bullet], worth: picks }));
        expect(b.bottom.map((x) => x.text)).toEqual([ORDER_BULLET]);
        expect(b.sections.worth.map((l) => l.id)).toEqual(['N2', 'N3', 'N4', 'N5', 'N6']);
        expect(b.detail.alsoDiscussed.map((l) => l.id)).toEqual(['N1', 'N7']);
        expect(b.detail.alsoDiscussed[0].text).toBe(ORDER_ROW);
        expect(b.sections.worth.length).toBeLessThanOrEqual(WORTH_KNOWING_MAX);
    });
    it('every row stands once, and the stored validator takes the bullet resting on the moved row', () => {
        const b = brief(input(base), reply({ bullets: [bullet], worth: picks }));
        expect(idsOf(b).sort()).toEqual(['D1', 'N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7']);
        expect(new Set(idsOf(b)).size).toBe(8);
        expect(isStoredExecBrief(JSON.parse(JSON.stringify(b)))).toBe(true);
        expect(renderBriefBody({ kind: 'meeting', layout: 'brief', brief: b, actions: [] }, { writeId: 'w1', myNames: ['Louis'] }).includes(ORDER_ROW)).toBe(true);
    });
    it('with room left the row still moves and the figures use the place', () => {
        const rows = base.slice(0, 3);
        const b = brief(input(rows), reply({ bullets: [bullet], worth: ['N1', 'N2', 'N3'], figures: [fig('Budget', '2 million')] }));
        expect(b.sections.worth.map((l) => l.id ?? l.label)).toEqual(['N2', 'N3', 'Budget']);
        expect(b.detail.alsoDiscussed.map((l) => l.id)).toEqual(['N1']);
    });
    it('a bullet that tells another matter leaves the row where it is', () => {
        const other = { kind: 'upshot' as const, text: 'The pilot ships in March after the budget is signed off', ids: ['N1'] };
        const b = brief(input(base), reply({ bullets: [other], worth: picks }));
        expect(b.sections.worth.map((l) => l.id)).toEqual(['N1', 'N2', 'N3', 'N4', 'N5']);
    });
    it('a bullet with a "not" the row does not have leaves the row where it is', () => {
        const neg = { kind: 'upshot' as const, text: ORDER_BULLET.replace('will book', 'will not book'), ids: ['N1'] };
        const b = brief(input(base), reply({ bullets: [neg], worth: picks }));
        expect(b.sections.worth.map((l) => l.id)).toContain('N1');
    });
    it('a bullet resting on two Worth rows moves neither', () => {
        const two = { kind: 'upshot' as const, text: ORDER_BULLET, ids: ['N1', 'N2'] };
        const b = brief(input(base), reply({ bullets: [two], worth: picks }));
        expect(b.sections.worth.map((l) => l.id)).toContain('N1');
        expect(b.sections.worth.map((l) => l.id)).toContain('N2');
    });
    it('Decided and Still open rows never move', () => {
        const rows: Row[] = [{ id: 'D1', kind: 'decision', text: ORDER_ROW }, { id: 'Q1', kind: 'question', text: 'Who owns the opening of the large order?' }];
        const b = brief(input(rows), reply({ bullets: [{ kind: 'upshot', text: ORDER_BULLET, ids: ['D1'] }] }));
        expect(b.sections.decided.map((l) => l.id)).toEqual(['D1']);
        expect(b.detail.alsoDiscussed).toHaveLength(0);
    });
    it('a later note under the moved row goes with it', () => {
        const b = brief(input(base, { later: [{ text: 'Check the date again', day: '', about: 'N1' }] }), reply({ bullets: [bullet], worth: picks }));
        expect(b.detail.alsoDiscussed.find((l) => l.id === 'N1')?.under).toEqual([{ label: 'Added by you', text: 'Check the date again' }]);
    });
});

describe('a brief already stored', () => {
    const stored = (): ExecBriefV1 => ({
        v: 1,
        bottom: [{ text: ORDER_BULLET, ids: ['N1'], by: 'model' }],
        sections: { decided: [], open: [], worth: [{ id: 'N1', text: ORDER_ROW }], added: [] },
        aboutActions: [],
        detail: { header: [], byPoint: [], alsoDiscussed: [], dropped: [], small: [], checks: '', shape: '' },
        emphasis: 'default',
    });
    it('with its bullet on a Worth knowing row is still valid and renders as before', () => {
        const b = stored();
        expect(isStoredExecBrief(JSON.parse(JSON.stringify(b)))).toBe(true);
        const out = renderBriefBody({ kind: 'meeting', layout: 'brief', brief: b, actions: [] }, { writeId: 'w1', myNames: ['Louis'] });
        expect(out).toContain(ORDER_ROW);
        expect(out.indexOf('## Worth knowing')).toBeGreaterThan(out.indexOf('## Bottom line'));
    });
    it('a bullet resting on a row that stands nowhere is still refused', () => {
        const b = stored();
        b.bottom[0].ids = ['N9'];
        expect(isStoredExecBrief(b)).toBe(false);
    });
    it('a bullet may rest on one row of Also discussed, not on two', () => {
        const b = stored();
        b.sections.worth = [];
        b.detail.alsoDiscussed = [{ id: 'N1', text: ORDER_ROW }, { id: 'N2', text: 'Another point' }];
        expect(isStoredExecBrief(b)).toBe(true);
        b.bottom[0].ids = ['N1', 'N2'];
        expect(isStoredExecBrief(b)).toBe(false);
    });
    it('a bullet that does not tell the Also discussed row it names is still refused', () => {
        const b = stored();
        b.sections.worth = [];
        b.detail.alsoDiscussed = [{ id: 'N1', text: ORDER_ROW }];
        b.bottom[0].text = 'The pilot ships in March';
        expect(isStoredExecBrief(b)).toBe(false);
    });
});

describe('the bounds do not move', () => {
    it('the figures and Worth knowing caps are as they were', () => {
        expect(BRIEF_BOUNDS.figures).toBe(4);
        expect(WORTH_KNOWING_MAX).toBe(5);
    });
});

describe('audit round 1: keep what it cannot be sure of', () => {
    it('with several amounts in a line the subject must stand in the amount\'s clause', () => {
        expect(figureSaid({ label: 'Cost', values: ['3%'] }, ['Revenue is 3% and cost is 5%'])).toBe(false);
        expect(figureSaid({ label: 'Cost', values: ['5%'] }, ['Revenue is 3% and cost is 5%'])).toBe(true);
    });
    it('a sign is a direction, also before a currency or spaced', () => {
        expect(figureSaid({ label: 'Margin', values: ['−€200m'] }, ['Margin: €200m'])).toBe(false);
        expect(figureSaid({ label: 'Margin', values: ['− 15%'] }, ['Margin 15%'])).toBe(false);
        expect(figureSaid({ label: 'Margin', values: ['−€200m'] }, ['Margin: −€200m'])).toBe(true);
    });
    it('a direction does not reach into the next sentence', () => {
        expect(figureSaid({ label: 'Revenue', values: ['15% decrease'] }, ['Revenue 15%. Costs decreased sharply.'])).toBe(false);
    });
    it('amounts are compared exactly', () => {
        expect(figureSaid({ label: 'Order intake', values: ['EUR 12345678901'] }, ['Order intake EUR 12345678902'])).toBe(false);
        expect(figureSaid({ label: 'Order intake', values: ['EUR 1.5 billion'] }, ['Order intake EUR 1500 million'])).toBe(true);
    });
    it('a bare number followed by a unit word is another figure', () => {
        expect(figureSaid({ label: 'Delivery time', values: ['3'] }, ['Delivery time: 3 hours'])).toBe(false);
        expect(figureSaid({ label: 'Delivery time', values: ['3'] }, ['Delivery time: 3'])).toBe(true);
    });
    const rows: Row[] = [
        { id: 'N1', kind: 'inform-point', text: ORDER_ROW },
        { id: 'N2', kind: 'inform-point', text: 'The plant upgrade is approved for June after the board meeting' },
        { id: 'N3', kind: 'inform-point', text: 'Point three about the warehouse' },
    ];
    it('a bullet that shares fewer than three words with the row does not move it', () => {
        const b = brief(input(rows), reply({ bullets: [{ kind: 'upshot', text: 'Plant upgrade delayed', ids: ['N2'] }], worth: ['N1', 'N2', 'N3'] }));
        expect(b.sections.worth.map((l) => l.id)).toContain('N2');
    });
    it('two bullets on one row, only one telling it: the row stays and both bullets stand', () => {
        const made = brief(input(rows), reply({
            bullets: [{ kind: 'upshot', text: ORDER_BULLET, ids: ['N1'] }, { kind: 'upshot', text: 'Warehouse talks start soon', ids: ['N1', 'N3'] }],
            worth: ['N1', 'N2', 'N3'],
        }));
        expect(made.bottom.map((x) => x.by)).toEqual(['model', 'model']);
        expect(made.sections.worth.map((l) => l.id)).toContain('N1');
    });
    it('an independent second move happens beside the first', () => {
        const three: Row[] = [
            { id: 'N1', kind: 'inform-point', text: ORDER_ROW },
            { id: 'N2', kind: 'inform-point', text: 'The plant upgrade for the northern warehouse is approved for June after the board meeting' },
            { id: 'N3', kind: 'inform-point', text: 'The supplier contract for the packaging line is renewed for two years with a lower price' },
        ];
        const b = brief(input(three), reply({
            bullets: [{ kind: 'upshot', text: ORDER_BULLET, ids: ['N1'] }, { kind: 'upshot', text: 'The supplier contract for the packaging line is renewed for two years, which finance welcomes', ids: ['N3'] }],
            worth: ['N1', 'N2', 'N3'],
        }));
        expect(b.sections.worth.map((l) => l.id)).toEqual(['N2']);
        expect(b.detail.alsoDiscussed.map((l) => l.id).sort()).toEqual(['N1', 'N3']);
    });
});

describe('coordinator review: Also discussed, years and amounts the reader cannot read', () => {
    const intake = fig('Expected order intake at the start of the year', 'some 200 million euro roughly');
    it('a bare year is no second amount (also after in, by, of)', () => {
        for (const line of [
            'The order will book in 2027, giving roughly EUR 200 million of order intake at the start of the year',
            'Booking by 2027 gives EUR 200 million of order intake at the start of the year',
            'The plan of 2027 gives EUR 200 million of order intake at the start of the year, a date of 12 March',
        ]) expect(figureSaid({ label: intake.label, values: ['some 200 million euro roughly'] }, [line])).toBe(true);
    });
    it('another number the reader cannot read counts as an amount: the subject must stand in the amount\'s clause', () => {
        for (const other of ['delivery cost rose by 12 points', 'delivery cost took 3 hours', 'delivery cost is 1.500']) {
            expect(figureSaid({ label: 'Cost', values: ['3%'] }, [`Revenue is 3% and ${other}`])).toBe(false);
        }
        expect(figureSaid({ label: 'Cost', values: ['3%'] }, ['Cost is 3% and delivery took 3 hours'])).toBe(true);
    });
    it('a figure that would go to Also discussed is left out when a row standing there says it', () => {
        const rows: Row[] = [
            ...[1, 2, 3, 4, 5].map((n): Row => ({ id: `N${n}`, kind: 'inform-point', text: `Point number ${n} about the plant upgrade` })),
            { id: 'N6', kind: 'inform-point', text: 'The team was told the current price is about 15% higher' },
        ];
        const b = brief(input(rows), reply({ worth: ['N1', 'N2', 'N3', 'N4', 'N5'], figures: [fig('Newest price versus the April price', 'like 15% more')] }));
        expect(b.sections.worth).toHaveLength(5);
        expect([...b.sections.worth, ...b.detail.alsoDiscussed].map((l) => l.label)).not.toContain('Newest price versus the April price');
    });
    it('a figure that fits in Worth knowing stays although Also discussed says it', () => {
        const rows: Row[] = [
            { id: 'N1', kind: 'inform-point', text: 'Point number one about the plant upgrade' },
            { id: 'N6', kind: 'inform-point', text: 'The team was told the current price is about 15% higher' },
        ];
        const b = brief(input(rows), reply({ worth: ['N1'], figures: [fig('Newest price versus the April price', 'like 15% more')] }));
        expect(b.sections.worth.map((l) => l.label ?? l.id)).toEqual(['N1', 'Newest price versus the April price']);
        expect(b.detail.alsoDiscussed.map((l) => l.id)).toEqual(['N6']);
    });
    it('a row a bullet moved to Also discussed also says a figure that overflows', () => {
        const order = 'The large order will be booked next year because the opening and the advance payment cannot happen in time, giving roughly EUR 200 million of order intake at the start of the year.';
        const rows: Row[] = [
            { id: 'N1', kind: 'inform-point', text: order },
            ...[2, 3, 4, 5, 6].map((n): Row => ({ id: `N${n}`, kind: 'inform-point', text: `Point number ${n} about the plant upgrade` })),
        ];
        const bullet = { kind: 'upshot' as const, text: 'The large order will book next year because of the opening, and the law firm stays on standby', ids: ['N1'] };
        const b = brief(input(rows), reply({ bullets: [bullet], worth: ['N1', 'N2', 'N3', 'N4', 'N5', 'N6'], figures: [intake] }));
        expect(b.detail.alsoDiscussed.map((l) => l.id)).toContain('N1');
        expect(b.sections.worth).toHaveLength(5);
        expect([...b.sections.worth, ...b.detail.alsoDiscussed].map((l) => l.label)).not.toContain(intake.label);
    });
});
