/**
 * The brief read as the person reads it, on real meetings: each matter once, no inner workings, nothing cut mid-word. One describe per
 * rule; every rule is general (no meeting's own words).
 */
import { describe, expect, it } from 'vitest';
import { BRIEF_BOUNDS, buildBrief, figureSaid, isExecBrief, type BriefInput, type BriefReply, type Row } from '../src/services/meetingPipeline/execBrief';
import { agendaSummary, renderBriefBody } from '../src/services/meetingPipeline/execBriefRender';
import { clausePoint } from '../src/services/meetingPipeline/meetingFunctions';
import type { Figure } from '../src/services/meetingPipeline/glanceSections';

const input = (rows: Row[], over: Partial<BriefInput> = {}): BriefInput => ({
    rows, later: [], agenda: [], header: { attendees: [], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Louis'], ...over,
});
const reply = (over: Partial<BriefReply> = {}): BriefReply => ({ bullets: [], worth: [], figures: [], options: [], dropped: 0, ...over });
const fig = (label: string, value: string): Figure => ({ label, value, at: '01:00' });
const brief = (i: BriefInput, r: BriefReply | null) => {
    const made = buildBrief(i, r);
    if (!made.ok) throw new Error(made.error);
    expect(isExecBrief(made.value.brief)).toBe(true);
    return made.value.brief;
};
const points = (n: number): Row[] => Array.from({ length: n }, (_, i): Row => ({ id: `N${i + 1}`, kind: 'inform-point', text: `Point ${i + 1} on the plant upgrade` }));

describe('rule 1: figures count inside Worth knowing, and a figure already said is dropped', () => {
    it('five picked points leave no room: the figures go to Also discussed', () => {
        const b = brief(input(points(5)), reply({ worth: ['N1', 'N2', 'N3', 'N4', 'N5'], figures: [fig('Budget', '2 million'), fig('Headcount', '40 people')] }));
        expect(b.sections.worth).toHaveLength(BRIEF_BOUNDS.worth);
        expect(b.sections.worth.every((l) => l.id !== undefined)).toBe(true);
        expect(b.detail.alsoDiscussed.map((l) => l.label ?? l.id)).toEqual(['Budget', 'Headcount']);
    });
    it('three points and three figures: five shown, the last figure goes to Also discussed', () => {
        const b = brief(input(points(3)), reply({ worth: ['N1', 'N2', 'N3'], figures: [fig('Budget', '2 million'), fig('Headcount', '40 people'), fig('Sites', '7 sites')] }));
        expect(b.sections.worth.map((l) => l.id ?? l.label)).toEqual(['N1', 'N2', 'N3', 'Budget', 'Headcount']);
        expect(b.detail.alsoDiscussed.map((l) => l.label)).toEqual(['Sites']);
    });
    it('a figure whose value another shown line already holds is dropped, wherever that line stands', () => {
        const rows: Row[] = [
            { id: 'D1', kind: 'decision', text: 'A price rise of about 3% from January' },
            { id: 'Q1', kind: 'question', text: 'Can the margin hold at 18%?' },
            { id: 'N1', kind: 'inform-point', text: 'The target stays 140 MW by 2030.' },
            { id: 'W1', kind: 'next', text: 'Next meeting on the 22nd' },
        ];
        const b = brief(input(rows), reply({ worth: ['N1'], figures: [fig('Price rise', 'about 3%'), fig('Margin', '18%'), fig('Target', '140 MW by 2030'), fig('Next', 'the 22nd'), fig('Budget', '2 million')] }));
        const figures = [...b.sections.worth, ...b.detail.alsoDiscussed].filter((l) => l.id === undefined);
        expect(figures.map((l) => l.label)).toEqual(['Budget']);
    });
    it('a value inside a longer number is not the same figure', () => {
        const b = brief(input([{ id: 'D1', kind: 'decision', text: 'The fee is 180 euros' }]), reply({ figures: [fig('Share', '18')] }));
        expect(b.sections.worth.map((l) => l.label)).toEqual(['Share']);
    });
});

describe('rule 2: a Bottom line bullet that repeats a shown line is dropped', () => {
    const rows: Row[] = [
        { id: 'D1', kind: 'decision', text: 'Sign the lease for the new office' },
        { id: 'R1', kind: 'risk', text: 'The landlord may not finish the fit-out before May.' },
    ];
    it('the same words with another case, punctuation and a "Risk:" label are a repeat', () => {
        const b = brief(input(rows), reply({ bullets: [
            { kind: 'upshot', text: 'The lease for the new office is signed', ids: ['D1'] },
            { kind: 'blocking', text: 'Risk: the landlord may not finish the fit-out before May', ids: ['R1'] },
        ] }));
        expect(b.bottom.map((x) => x.text)).toEqual(['The lease for the new office is signed']);
    });
    it('with every bullet a repeat, the code line stands alone', () => {
        const b = brief(input(rows), reply({ bullets: [{ kind: 'blocking', text: 'The landlord may not finish the fit-out before May!', ids: ['R1'] }] }));
        expect(b.bottom).toEqual([{ text: '1 decided · 1 still open', ids: [], by: 'code' }]);
    });
});

describe('rule 3: an announced decision has no "Already decided" label and stands after the decisions made here', () => {
    it('in Decided', () => {
        const b = brief(input([
            { id: 'D1', kind: 'announced', text: 'The board approved the budget' },
            { id: 'D2', kind: 'decision', text: 'Hire two engineers' },
            { id: 'D3', kind: 'announced', text: 'The office moves in June' },
        ]), null);
        expect(b.sections.decided.map((l) => l.id)).toEqual(['D2', 'D1', 'D3']);
        expect(b.sections.decided.every((l) => l.label === undefined)).toBe(true);
        const md = renderBriefBody({ kind: 'meeting', layout: 'brief', brief: b, actions: [] }, { writeId: 'w1' } as never);
        expect(md).not.toContain('Already decided');
    });
});

describe('rule 4: a long agenda point is shortened at a clause break or a whole word', () => {
    it('cuts at the first clause break that fits', () => {
        expect(clausePoint('Budget review; including the travel and the training lines for next year and beyond')).toBe('Budget review…');
        expect(clausePoint('Site safety - the new rules for contractors who work on the roof in winter months')).toBe('Site safety…');
        expect(clausePoint('Hiring: where we stand with the two open roles and the agency we used before them')).toBe('Hiring…');
    });
    it('without a clause break, at the last whole word, never inside one', () => {
        const out = clausePoint('Review of the quarterly numbers for the northern region and the plan for the next quarter');
        expect(out.length).toBeLessThanOrEqual(60);
        expect(out).toBe('Review of the quarterly numbers for the northern region and…');
    });
    it('a point that fits is left whole, with no "…"; a decimal or a time is no clause break', () => {
        expect(clausePoint('Pricing')).toBe('Pricing');
        expect(clausePoint('Version 2.5 rollout at 10:30 across all of the plants in the northern region today')).toBe('Version 2.5 rollout at 10:30 across all of the plants in…');
    });
    it('the brief uses it in Still to cover and Agenda by point', () => {
        const long = 'Budget review; including the travel and the training lines for next year and beyond';
        const b = brief(input([{ id: 'D1', kind: 'decision', text: 'Approve the plan', agenda: 1 }], { agenda: ['The plan', long] }), null);
        expect(b.agenda && agendaSummary(b.agenda)).toBe('Agenda: 1 of 2 covered · Still to cover: Budget review…');
        expect(b.detail.byPoint.map((l) => l.label)).toEqual(['The plan', 'Budget review…']);
    });
});

describe('rule 5: a later note that settles a shown open question or risk stands under it', () => {
    const rows: Row[] = [
        { id: 'Q1', kind: 'question', text: 'Which admin roles should the portal keep?' },
        { id: 'Q2', kind: 'question', text: 'Who pays for the extra licences?' },
        { id: 'R1', kind: 'risk', text: 'The supplier may miss the March delivery' },
    ];
    it('a note linked to nothing goes under the one open item it plainly answers; others stay in Added since the meeting', () => {
        const b = brief(input(rows, { later: [
            { text: 'Keep only admin and regional admin roles', day: '2026-12-18' },
            { text: 'Supplier confirmed the March delivery', day: '2026-12-18' },
            { text: 'Call the vendor', day: '' },
        ] }), null);
        expect(b.sections.open.find((l) => l.id === 'Q1')?.under).toEqual([{ label: 'Added 18 Dec', text: 'Keep only admin and regional admin roles' }]);
        expect(b.sections.open.find((l) => l.id === 'R1')?.under).toEqual([{ label: 'Added 18 Dec', text: 'Supplier confirmed the March delivery' }]);
        expect(b.sections.added).toEqual([{ label: 'Added by you', text: 'Call the vendor' }]);
    });
    it('a note that fits two items equally is not guessed', () => {
        const b = brief(input([
            { id: 'Q1', kind: 'question', text: 'Which admin roles stay?' },
            { id: 'Q2', kind: 'question', text: 'Which admin roles go?' },
        ], { later: [{ text: 'Admin roles decided by Anna', day: '2026-12-18' }] }), null);
        expect(b.sections.open.every((l) => l.under === undefined)).toBe(true);
        expect(b.sections.added).toHaveLength(1);
    });
});

describe('rule 6: what was put off reads "X (reason)"', () => {
    it('the reason in brackets, with no double colon', () => {
        const b = brief(input([{ id: 'P1', kind: 'later', text: 'Pricing for phase two: waiting on finance.', reason: 'waiting on finance.' }]), null);
        expect(b.sections.open[0]).toMatchObject({ label: 'Put off', text: 'Pricing for phase two (waiting on finance)' });
    });
    it('without a reason the words stay as they are', () => {
        const b = brief(input([{ id: 'P1', kind: 'later', text: 'Pricing: phase two' }]), null);
        expect(b.sections.open[0].text).toBe('Pricing: phase two');
    });
});

describe('audit R1: a figure is said only with its subject, a bullet repeats only in order and with the same negation', () => {
    const change = (label: string, from: string, to: string): Figure => ({ label, from, to, at: '01:00' });
    it('the same value about another subject is a figure of its own (H1)', () => {
        const b = brief(input([{ id: 'D1', kind: 'decision', text: 'Revenue increased by 3%' }]), reply({ figures: [fig('Cost increase', '3%')] }));
        expect(b.sections.worth.map((l) => l.label)).toEqual(['Cost increase']);
    });
    it('two figures with the same value and different labels both stand; the same value and label is one (H3)', () => {
        const b = brief(input([]), reply({ figures: [fig('Cost increase', '3%'), fig('Revenue growth', '3%'), fig('Cost increase', '3%')] }));
        expect(b.sections.worth.map((l) => l.label)).toEqual(['Cost increase', 'Revenue growth']);
    });
    it('a change is said only when the line holds both values and its subject (M2)', () => {
        const rows: Row[] = [{ id: 'D1', kind: 'decision', text: 'The headcount goes to 40' }];
        const b = brief(input(rows), reply({ figures: [change('Headcount', '32', '40'), change('Sites', '5', '7')] }));
        expect(b.sections.worth.map((l) => l.label)).toEqual(['Headcount', 'Sites']);
        const both = brief(input([{ id: 'D1', kind: 'decision', text: 'The headcount goes from 32 to 40' }]), reply({ figures: [change('Headcount', '32', '40')] }));
        expect(both.sections.worth).toHaveLength(0);
    });
    const two: Row[] = [{ id: 'D1', kind: 'decision', text: 'The buyer pays the seller' }, { id: 'Q1', kind: 'question', text: 'Will the bank approve the loan?' }];
    it('the same words in another order are no repeat (H2)', () => {
        const b = brief(input(two), reply({ bullets: [{ kind: 'upshot', text: 'The seller pays the buyer', ids: ['D1'] }] }));
        expect(b.bottom.map((x) => x.text)).toEqual(['The seller pays the buyer']);
    });
    it('a "not" the line does not have makes it no repeat (M3)', () => {
        const b = brief(input(two), reply({ bullets: [{ kind: 'upshot', text: 'The buyer does not pay the seller', ids: ['D1'] }] }));
        expect(b.bottom.map((x) => x.text)).toEqual(['The buyer does not pay the seller']);
        const line = 'The buyer pays the seller in full by the end of March';
        for (const said of ['The buyer pays the seller not in full by the end of March', 'The buyer never pays the seller in full by the end of March']) {
            const neg = brief(input([{ id: 'D1', kind: 'decision', text: line }]), reply({ bullets: [{ kind: 'upshot', text: said, ids: ['D1'] }] }));
            expect(neg.bottom[0].by).toBe('model');
        }
    });
    it('a bullet held whole and in order by a shown line is a repeat', () => {
        const b = brief(input(two), reply({ bullets: [{ kind: 'upshot', text: 'Buyer pays the seller.', ids: ['D1'] }] }));
        expect(b.bottom[0].by).toBe('code');
    });
    it('a first word longer than the limit is kept whole up to 20 more characters, else cut hard (M1)', () => {
        const word = 'Internationalisation'.repeat(3); // 60 characters
        expect(clausePoint(`${word}x of everything`)).toBe(`${word}x…`);
        const long = 'X'.repeat(90);
        expect(clausePoint(`${long} more`)).toBe(`${'X'.repeat(59)}…`);
        expect(clausePoint('Y'.repeat(70))).toBe('Y'.repeat(70));
    });
});

describe('audit R2: a figure is said only by the same number about the same subject', () => {
    it('18 is not said by 18.5, and 3% is not said by 0.3%', () => {
        expect(figureSaid({ label: 'Revenue', values: ['18'] }, ['Revenue reached 18.5'])).toBe(false);
        expect(figureSaid({ label: 'Cost increase', values: ['3%'] }, ['Cost increased by 0.3%'])).toBe(false);
        expect(figureSaid({ label: 'Cost increase', values: ['3%'] }, ['The cost increase was 3%.'])).toBe(true);
    });
    it('a line that names the subject as its label still says the figure', () => {
        expect(figureSaid({ label: 'Revenue', values: ['3%'] }, ['Revenue: 3%'])).toBe(true);
    });
});

describe('audit R3: one shared word is not the same subject', () => {
    it('"Revenue increase: 3%" does not say "Cost increase: 3%", in a line or as a figure', () => {
        expect(figureSaid({ label: 'Cost increase', values: ['3%'] }, ['Revenue increase: 3%'])).toBe(false);
        expect(figureSaid({ label: 'Cost increase', values: ['3%'] }, [], [{ label: 'Revenue increase', values: ['3%'] }])).toBe(false);
        expect(figureSaid({ label: 'Cost increase', values: ['3%'] }, [], [{ label: 'Cost increase', values: ['3%'] }])).toBe(true);
        expect(figureSaid({ label: 'Cost increase', values: ['3%'] }, ['The cost increase is 3%'])).toBe(true);
    });
});

describe('final gate C1: a bullet that adds to a shown line says more', () => {
    it('is kept; a bullet the line holds whole is still a repeat', async () => {
        const { repeatsLine } = await import('../src/services/meetingPipeline/execBrief');
        expect(repeatsLine('Hire two engineers in January, funded from the Q1 budget', 'Hire two engineers in January')).toBe(false);
        expect(repeatsLine('Hire two engineers', 'Hire two engineers in January')).toBe(true);
    });
});
