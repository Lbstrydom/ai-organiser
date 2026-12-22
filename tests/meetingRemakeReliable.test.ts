/**
 * A remake of a brief meeting note is reliable: what the note it replaces held comes back when the talk holds it, an agenda point the
 * meeting talked about is never "not clear", no agenda point is cut with "…", nothing stands twice, and two readings that each pass over a
 * different matter make one note with both. Every case failed before the fix. Invented meetings only.
 */
import { describe, expect, it } from 'vitest';
import { figureSaid, type Row } from '../src/services/meetingPipeline/execBrief';
import { BRIEF_STORE_KEEP, keepBriefIn, withStoredBrief } from '../src/services/meetingPipeline/execBriefFinish';
import { renderBriefBody } from '../src/services/meetingPipeline/execBriefRender';
import { heldAt, numbersWithUnits, plainWordsOf, unitsAgree } from '../src/services/meetingPipeline/heldTalk';
import type { ExecBriefV1 } from '../src/services/meetingPipeline/execBriefShape';
import { minutesRows } from '../src/services/meetingPipeline/leanMinutes';
import { clausePoint } from '../src/services/meetingPipeline/meetingFunctions';
import { agendaCheckLines, meetingAgendaPoints } from '../src/services/meetingPipeline/meetingDocs/agendaCheck';
import { carryForward, priorMattersOf, type PriorMatter } from '../src/services/meetingPipeline/priorMatters';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';
import { oneAtATimeByKey } from '../src/utils/smallHelpers';
import { AGENDA_POINTS_SECTION, getStyleSystemPrompt } from '../src/services/prompts/minutesPrompts';
import { briefReply as reply, briefInput as input, builtBrief as built } from './helpers/briefFixtures';

/** A club committee meeting about its boat shed. The shed and the crane come up again and again, as such matters do in a meeting. */
const LINES = [
    { at: 0, speaker: 'Speaker 1', text: 'Right, the boat shed first, then the crane, then the winter berths.' },
    { at: 30, speaker: 'Speaker 2', text: 'The boat shed roof leaks again near the slipway door.' },
    { at: 95, speaker: 'Speaker 1', text: 'For the crane we keep the old hook until spring, nobody wants to pay for the new one now.' },
    { at: 140, speaker: 'Speaker 3', text: 'The crane inspection is due anyway, the insurer asks for it every year.' },
    { at: 600, speaker: 'Speaker 2', text: 'The members group for the berths, it is not tied to one harbour, it covers all of them.' },
    { at: 640, speaker: 'Speaker 1', text: 'Fine, one members group across every harbour then.' },
    { at: 900, speaker: 'Speaker 3', text: 'Usage of the crane is tiny, maybe three percent of its hours.' },
    { at: 930, speaker: 'Speaker 1', text: 'Let us look at the crane hours again in a month or two, and when it reaches sixty or seventy percent we talk about a second crane.' },
    { at: 1500, speaker: 'Speaker 2', text: 'Back to the boat shed: the treasurer is away until January, so nothing gets paid before then.' },
    { at: 1530, speaker: 'Speaker 1', text: 'So the shed repair can slip into January if the treasurer cannot sign.' },
    { at: 2000, speaker: 'Speaker 2', text: 'The members group of every harbour meets at the harbour office, the members group covers the keys too.' },
    { at: 2100, speaker: 'Speaker 3', text: 'The treasurer pays every harbour in January, as every year.' },
    { at: 2400, speaker: 'Speaker 3', text: 'One more thing on the crane, the hook again: the old one stays.' },
];
const RAW = {
    metadata: { title: 'Boat shed', date: '2026-12-10' },
    participants: [{ name: 'Speaker 1' }, { name: 'Speaker 2' }, { name: 'Speaker 3' }],
    agenda: [], decisions: [], risks: [], notable_points: [], open_questions: [], deferred_items: [], actions: [],
};
const reading = (raw: object = {}) => settleEvidence({ ...RAW, ...raw }, LINES, { day: '2026-12-10' });

/** What an earlier reading found, in its own words: none of them as the talk said it */
const MEMBERS: PriorMatter = { kind: 'decision', text: 'The members group will not be tied to a harbour; it covers every harbour.' };
const SECOND_CRANE: PriorMatter = { kind: 'later', text: 'Review crane hours in a month or two and discuss a second crane once usage reaches 60-70%.' };
const TREASURER: PriorMatter = { kind: 'risk', text: 'The treasurer is away until January, so the shed repair may slip into January.' };
/** Never said in the meeting */
const MARINA: PriorMatter = { kind: 'risk', text: 'The marina owner plans to raise the mooring fees next season.' };

describe('failure (a): carry-forward brings back what the earlier note held, in its own words, when the talk holds it', () => {
    it('a line in other words than the talk, about matters the meeting came back to, is carried; one never said is dropped', () => {
        const out = carryForward(reading(), [MEMBERS, SECOND_CRANE, TREASURER, MARINA], LINES, { talkChanged: true });
        expect(out.carried).toEqual([MEMBERS, SECOND_CRANE, TREASURER]);
        expect(out.dropped).toEqual([MARINA]);
        const rows = minutesRows(out.settled);
        expect(rows.find((r) => r.text === MEMBERS.text)).toMatchObject({ kind: 'decision', at: '10:00' });
        expect(rows.find((r) => r.text === TREASURER.text)).toMatchObject({ kind: 'risk', at: '25:00' });
    });

    it('a number said in words counts as the number ("sixty or seventy" is 60-70%), and a number never said keeps a line out', () => {
        expect(carryForward(reading(), [SECOND_CRANE], LINES, { talkChanged: true }).carried).toEqual([SECOND_CRANE]);
        const wrong: PriorMatter = { kind: 'later', text: 'Review crane hours in a month or two and discuss a second crane once usage reaches 80-90%.' };
        expect(carryForward(reading(), [wrong], LINES, { talkChanged: true }).carried).toEqual([]);
    });

    it('the brief store keeps the brief of a note several remakes back, so its matters can still be carried', () => {
        const b = { v: 1 } as unknown as ExecBriefV1;
        let store = withStoredBrief(null, 'm1', 'w0', b);
        for (let i = 1; i <= 5; i++) store = withStoredBrief(store, 'm1', `w${i}`, b);
        expect(BRIEF_STORE_KEEP).toBeGreaterThanOrEqual(6);
        expect(store.briefs.map((x) => x.writeId)).toContain('w0');
    });
});

describe('failure (d): two readings that each pass over a different matter make one note with both', () => {
    it('the second remake carries what the first reading had and the second did not; what the second has stays its own', () => {
        const first = reading({ decisions: [{ text: 'One members group covers every harbour.', quote: 'one members group across every harbour', source_timecodes: ['10:40'], state: 'agreed', made: 'here' }] });
        const second = reading({ risks: [{ text: 'The shed repair may slip into January while the treasurer is away.' }] });
        // The note of the first reading showed its decision; the second reading lacks it
        const prior = minutesRows(first).filter((r) => r.kind === 'decision').map((r): PriorMatter => ({ kind: 'decision', text: r.text }));
        const out = carryForward(second, prior, LINES);
        const kinds = minutesRows(out.settled).map((r) => [r.kind, r.text]);
        expect(kinds).toEqual(expect.arrayContaining([['decision', 'One members group covers every harbour.'], ['risk', 'The shed repair may slip into January while the treasurer is away.']]));
        // The same matter is never told twice: of other talk, the second reading's wording; of the same talk, the earlier line as it was
        expect(carryForward(second, [TREASURER], LINES, { talkChanged: true }).carried).toEqual([]);
        const same = carryForward(second, [TREASURER], LINES);
        expect(same).toMatchObject({ carried: [TREASURER], replaced: 1 });
        expect(minutesRows(same.settled).filter((r) => r.kind === 'risk' && r.text !== '').map((r) => r.text)).toEqual([TREASURER.text]);
    });

    it('only Decided and Still open are carried, each from its own section of the note', () => {
        const brief = {
            sections: {
                decided: [{ id: 'D1', text: 'One members group covers every harbour.' }],
                open: [{ id: 'R1', text: 'The shed repair may slip into January.' }],
                worth: [{ id: 'N1', text: 'Crane usage is about three percent of its hours.' }],
            },
        } as unknown as ExecBriefV1;
        const note = ['## Decided', '- One members group covers every harbour.', '## Still open', '- The shed repair may slip into January.', '## Worth knowing', '- Crane usage is about three percent of its hours.'].join('\n');
        expect(priorMattersOf(brief, note)).toEqual([{ kind: 'decision', text: 'One members group covers every harbour.' }, { kind: 'risk', text: 'The shed repair may slip into January.' }]);
        // Moved by the person from Still open to Decided: it is theirs now, and carried where they put it, never as the risk it was
        const moved = ['## Decided', '- One members group covers every harbour.', '- The shed repair may slip into January.', '## Still open'].join('\n');
        expect(priorMattersOf(brief, moved)).toEqual([{ kind: 'decision', text: 'One members group covers every harbour.' }, { kind: 'decision', text: 'The shed repair may slip into January.' }]);
    });
});

const AGENDA = [
    'Boat shed',
    'Crane',
    'Agree the replacement of the slipway door seal before the winter storms, including the quote from the second supplier',
    'Confirm the berth allocation rules for visiting boats',
    'Review the club insurance renewal',
];

describe('failure (b): the Agenda check says what became of each point from the reading itself', () => {
    it('a point no item names, that the reading says the meeting talked about, is "discussed" with its time, never "not clear"', () => {
        const points = meetingAgendaPoints(AGENDA, [{ kind: 'decision', agenda: 1 }, { kind: 'later', agenda: 2 }], [
            { point: 3, discussed: true, at: '00:30' }, { point: 4, discussed: false },
        ]);
        expect(points.map((p) => p.state)).toEqual(['settled', 'open', 'discussed', 'not-discussed', 'unsure']);
        expect(agendaCheckLines(points, [])).toEqual([
            '1 of 5 agenda points settled',
            '- Crane: not agreed',
            '- Agree the replacement of the slipway door seal before the winter storms: discussed, nothing recorded (00:30)',
            '- Confirm the berth allocation rules for visiting boats: not discussed',
            '- Review the club insurance renewal: not clear',
        ]);
    });

    it('the reading is asked of every agenda point only where the check uses it, and its answer is kept only where it can be checked', () => {
        const base = { minutesStyle: 'standard', outputLanguage: 'English', useGTD: false, meetingContext: 'internal', outputAudience: 'internal', evidence: true, functions: true } as const;
        const asked = getStyleSystemPrompt({ ...base, agendaPoints: true } as never);
        expect(asked).toContain('"agenda_points"');
        expect(asked).toContain('give the most specific point the item is about');
        const settled = settleEvidence({ ...RAW, agenda: AGENDA, agenda_points: [
            { point: 3, discussed: true, at: '00:30' },
            { point: 4, discussed: false, at: '' },
            // Not a time of the transcript, a point that is not there, and a second answer for point 3: all left out
            { point: 5, discussed: true, at: '07:07' }, { point: 9, discussed: false, at: '' }, { point: 3, discussed: false, at: '' },
        ] }, LINES, { day: '2026-12-10', agendaPoints: AGENDA.length });
        expect((settled as { agendaSaid?: unknown }).agendaSaid).toEqual([{ point: 3, discussed: true, at: '00:30' }, { point: 4, discussed: false }]);
    });

    it('an agenda point is shortened to a label that ends at a word, never with "…"', () => {
        expect(clausePoint(AGENDA[2], 80)).toBe('Agree the replacement of the slipway door seal before the winter storms');
        expect(clausePoint('Prepare the berth plan for the visiting season after the harbour master and the club board have agreed it', 80))
            .toBe('Prepare the berth plan for the visiting season after the harbour master');
        expect(clausePoint(AGENDA[2])).not.toContain('…');
    });
});


describe('failure (c): nothing stands twice', () => {
    it('a figure a line already says in other words (a number in words, a range) is not shown again', () => {
        const lines = ['The crane logs show two lifts per hour per open berth, most of them short.', 'The members group is expected to stay at 10-15 people across every harbour.'];
        expect(figureSaid({ label: 'Lifts per open berth', values: ['2 lifts per hour'] }, lines)).toBe(true);
        expect(figureSaid({ label: 'Expected members group size', values: ['10 people, maybe 15 max'] }, lines)).toBe(true);
        // Another number, or the same number about another subject, stays shown
        expect(figureSaid({ label: 'Expected members group size', values: ['20 people'] }, lines)).toBe(false);
        expect(figureSaid({ label: 'Visiting boats per weekend', values: ['2 boats'] }, lines)).toBe(false);
    });

    it('an option a Still open line already names is not shown again under Options weighed', () => {
        const rows: Row[] = [
            { id: 'O1', kind: 'proposed', text: 'Move the dinghies to the north shed with racks and a lock so the slipway stays clear.' },
            { id: 'O2', kind: 'proposed', text: 'Email members that they must clear the slipway by the 22nd.' },
        ];
        const b = built(input(rows), reply({ options: [
            { name: 'North shed with racks', pros: ['Clears the slipway'], cons: ['Costs a lock'] },
            { name: 'Email members by the 22nd', pros: ['Quick'], cons: [] },
        ] }));
        expect(b.sections.open.some((l) => l.label === 'Options weighed')).toBe(false);
    });

    it('a point whose matter a Still open line tells does not stand in Worth knowing as well', () => {
        const rows: Row[] = [
            { id: 'O1', kind: 'proposed', text: 'Move the dinghies to the north shed with racks and a lock.' },
            { id: 'N1', kind: 'inform-point', text: 'Speaker 2 suggested moving the dinghies to the north shed with racks and a lock instead of the slipway; Speaker 1 agreed but must first ask the landlord.' },
        ];
        const b = built(input(rows), reply({ worth: ['N1'] }));
        expect(b.sections.worth.map((l) => l.id)).not.toContain('N1');
        expect(b.detail.alsoDiscussed.map((l) => l.id)).toContain('N1');
    });
});

describe('brief notes have no "How it went" line', () => {
    it('a new brief stores none, and a brief stored with one renders without it', () => {
        const b = built(input([{ id: 'D1', kind: 'decision', text: 'One members group covers every harbour.' }], { shape: '**How it went:** updates 0–15 min · decisions 15–45 min' }), null);
        expect(b.detail.shape).toBe('');
        const old: ExecBriefV1 = { ...b, detail: { ...b.detail, shape: '**How it went:** updates 0–15 min' } };
        const md = renderBriefBody({ kind: 'meeting', layout: 'brief', brief: old, actions: [] }, { writeId: 'w1' } as never);
        expect(md).not.toContain('How it went');
    });
});

describe('audit round 1', () => {
    it('H1: two writes of one meeting that keep their briefs together both stay in the store', async () => {
        const disk = new Map<string, string>();
        const files = {
            exists: async (p: string) => p === 'dir' || disk.has(p),
            read: async (p: string) => { const t = disk.get(p) ?? ''; await new Promise((r) => setTimeout(r, 5)); return t; },
            write: async (p: string, t: string) => { disk.set(p, t); },
            mkdir: async () => undefined,
        };
        const b = built(input([{ id: 'D1', kind: 'decision', text: 'One members group covers every harbour.' }]), null);
        await Promise.all([keepBriefIn(files, 'dir', 'dir/m1.json', 'm1', 'wA', b), keepBriefIn(files, 'dir', 'dir/m1.json', 'm1', 'wB', b)]);
        const kept = JSON.parse(disk.get('dir/m1.json')!) as { briefs: Array<{ writeId: string }> };
        expect(kept.briefs.map((x) => x.writeId).sort()).toEqual(['wA', 'wB']);
    });

    it('H2: a point an item names keeps the point\'s own checked time when the item has none, and not when it has one', () => {
        const said = [{ point: 1, discussed: true, at: '00:30' }, { point: 2, discussed: true, at: '01:35' }];
        const points = meetingAgendaPoints(['Boat shed', 'Crane'], [{ kind: 'decision', agenda: 1 }, { kind: 'decision', agenda: 2, at: '02:20' }], said);
        expect(points[0]).toEqual({ words: 'Boat shed', state: 'settled', said: { at: 30, text: '' } });
        expect(points[1]).toEqual({ words: 'Crane', state: 'settled' });
    });

    it('H3: a clause needs all its numbers and three in five of its other words, each test apart', () => {
        const talk = [{ at: 0, speaker: 'Speaker 1', text: 'The crane hours at the shed were 60, 70 and 80 last month.' }];
        expect(heldAt('Crane hours at the shed were 60, 70 and 80', talk)).toBe(0);
        // Every number, but three of six words: the numbers do not make up for words the talk never said
        expect(heldAt('Crane hours shed members committee boatyard at 60, 70 and 80', talk)).toBeNull();
        // Every word, but a number never said
        expect(heldAt('Crane hours at the shed were 60, 70 and 90', talk)).toBeNull();
    });

    it('H4/H5/M5: number words are read as whole numbers, decimals as one, and ranges stay ranges', () => {
        expect(plainWordsOf('twenty-five boats')).toEqual(['25', 'boats']);
        expect(plainWordsOf('one hundred and five boats')).toEqual(['105', 'boats']);
        expect(plainWordsOf('two thousand euros')).toEqual(['2000', 'euros']);
        expect(plainWordsOf('a hundred boats')).toEqual(['a', '100', 'boats']);
        expect(plainWordsOf('1.5 million and 1,500 boats and 2.25')).toEqual(['1500000', 'and', '1500', 'boats', 'and', '2.25']);
        expect(plainWordsOf('million boats')).toEqual(['million', 'boats']);
        expect(plainWordsOf('ten fifteen people, sixty or seventy percent, 60-70%')).toEqual(['10', '15', 'people', '60', 'or', '70', 'percent', '60', '70']);
        // "twenty-one" is 21, never 20 and 1
        expect(figureSaid({ label: 'Crane lifts per week', values: ['20 lifts'] }, ['Crane lifts reached twenty-one per week.'])).toBe(false);
        expect(figureSaid({ label: 'Crane lifts per week', values: ['21 lifts'] }, ['Crane lifts reached twenty-one per week.'])).toBe(true);
    });

    it('M3: a number said with another unit is another figure', () => {
        expect(figureSaid({ label: 'Crane response time', values: ['200 ms'] }, ['The crane response time is 200 seconds.'])).toBe(false);
        expect(figureSaid({ label: 'Crane response time', values: ['200 ms'] }, ['The crane response time is 200 milliseconds.'])).toBe(true);
        expect(unitsAgree('%', '')).toBe(false);
        expect(unitsAgree('ms', 's')).toBe(false);
        expect(unitsAgree('', 's')).toBe(true);
        expect(numbersWithUnits('usage reaches 60-70%')).toEqual([{ n: '60', unit: '' }, { n: '70', unit: '%' }]);
    });

    it('M4: a line the talk says the other way round is not held', () => {
        const yes = [{ at: 0, speaker: 'Speaker 1', text: 'We keep the old crane hook until spring.' }];
        const no = [{ at: 0, speaker: 'Speaker 1', text: 'We do not keep the old crane hook until spring.' }];
        expect(heldAt('Keep the old crane hook until spring', yes)).toBe(0);
        expect(heldAt('Keep the old crane hook until spring', no)).toBeNull();
        // A line that opens with "no" answers what was said before it
        expect(heldAt('Keep the old crane hook until spring', [{ at: 0, speaker: 'Speaker 2', text: 'No, keep the old crane hook until spring.' }])).toBe(0);
    });

    it('M6: only the lines under a section\'s own heading are that section, never a callout elsewhere in the note', () => {
        const brief = { sections: { decided: [{ id: 'D1', text: 'One members group covers every harbour.' }], open: [], worth: [] } } as unknown as ExecBriefV1;
        const note = ['## Decided', '', '## Notes', '> [!aio-decision]', '> - One members group covers every harbour.'].join('\n');
        expect(priorMattersOf(brief, note)).toEqual([]);
    });
});

describe('audit round 2', () => {
    it('H1/M3: digits before a scale word are one number, the same as the words', () => {
        expect(plainWordsOf('2 million')).toEqual(plainWordsOf('two million'));
        expect(plainWordsOf('2 million')).toEqual(['2000000']);
        expect(numbersWithUnits('1.5 million euros')).toEqual([{ n: '1500000', unit: 'eur' }]);
        expect(numbersWithUnits('3 hundred ms')).toEqual([{ n: '300', unit: 'ms' }]);
        const talk = [{ at: 0, speaker: 'Speaker 1', text: 'The crane fund reached two million euros this year.' }];
        expect(heldAt('The crane fund reached 2 million euros', talk)).toBe(0);
    });

    it('M2: the talk must say a line the same way round, both ways', () => {
        const yes = [{ at: 0, speaker: 'Speaker 1', text: 'We keep the old crane hook until spring.' }];
        const no = [{ at: 0, speaker: 'Speaker 1', text: 'We will not keep the old crane hook until spring.' }];
        expect(heldAt('Do not keep the old crane hook until spring', no)).toBe(0);
        expect(heldAt('Do not keep the old crane hook until spring', yes)).toBeNull();
        expect(heldAt('Keep the old crane hook until spring', no)).toBeNull();
    });

    it('M4: a label that fits still never ends on a hanging word', () => {
        expect(clausePoint('Items to agree on')).toBe('Items to agree');
        expect(clausePoint('Budget for the')).toBe('Budget');
        expect(clausePoint('Version 2.5')).toBe('Version 2.5');
    });

    it('M5: one turn at a time per key, and keys do not wait for each other', async () => {
        const turns = oneAtATimeByKey();
        const order: string[] = [];
        const job = (name: string, ms: number) => () => new Promise<string>((done) => setTimeout(() => { order.push(name); done(name); }, ms));
        const failing = turns('a', () => Promise.reject(new Error('boom')));
        await Promise.all([turns('a', job('a1', 20)), turns('a', job('a2', 1)), turns('b', job('b1', 5)), failing.catch(() => 'failed')]);
        expect(order).toEqual(['b1', 'a1', 'a2']);
    });
});


describe('audit round 3', () => {
    it('H2: each option weighed that the note still shows is an earlier matter not agreed; a later note under a line is not', () => {
        const brief = { sections: { decided: [{ id: 'D1', text: 'One members group covers every harbour.', under: [{ label: 'Added Monday', text: 'The keys are with the harbour master.' }] }], open: [
            { label: 'Options weighed', text: '', under: [{ label: 'Buy a second crane', text: 'Pro: more lifts; Con: the cost' }, { label: 'Rent a mobile crane', text: 'Pro: no upkeep' }] },
        ], worth: [] } } as unknown as ExecBriefV1;
        const note = ['## Decided', '- One members group covers every harbour.', '  - Added Monday: The keys are with the harbour master.', '## Still open', '- Options weighed:',
            '  - Buy a second crane: Pro: more lifts; Con: the cost'].join('\n');
        // The option the person took out of the note is not brought back
        expect(priorMattersOf(brief, note)).toEqual([{ kind: 'decision', text: 'One members group covers every harbour.' }, { kind: 'proposed', text: 'Buy a second crane' }]);
    });

    it('M4: a number in the talk holds a line only with a unit that agrees', () => {
        const said = (text: string) => [{ at: 0, speaker: 'Speaker 1', text }];
        expect(heldAt('The crane hours reached 40 hours', said('The crane hours reached 40 hours this winter.'))).toBe(0);
        expect(heldAt('The crane hours reached 40 hours', said('The crane hours reached 40 this winter.'))).toBe(0);
        expect(heldAt('The crane hours reached 40 hours', said('The crane hours reached 40 euros this winter.'))).toBeNull();
        expect(heldAt('Crane usage reached 3% of hours', said('Crane usage reached 3 of the hours.'))).toBeNull();
        expect(heldAt('Crane usage reached 3% of hours', said('Crane usage reached three percent of the hours.'))).toBe(0);
    });

    it('C2: a label never loses a word that carries its matter', () => {
        expect(clausePoint('Budget for May')).toBe('Budget for May');
        expect(clausePoint('Crane hand over')).toBe('Crane hand over');
        expect(clausePoint('What the members like')).toBe('What the members like');
        expect(clausePoint('Budget for the')).toBe('Budget');
    });

    it('C3: a negation turns a line around only in a line of the talk that says it', () => {
        const talk = [
            { at: 0, speaker: 'Speaker 1', text: 'We keep the old crane hook until spring.' },
            { at: 20, speaker: 'Speaker 2', text: 'Not spring weather yet, it is cold in the shed.' },
        ];
        expect(heldAt('Keep the old crane hook until spring', talk)).toBe(0);
        expect(heldAt('Do not keep the old crane hook until spring', talk)).toBeNull();
    });

    it('C4/C5: the agenda points are the meeting\'s own, and the first answer for a point is its answer', () => {
        const settle = (agenda: string[], answers: object[]) => settleEvidence({ ...RAW, agenda, agenda_points: answers }, LINES, { day: '2026-12-10', agendaPoints: 2 }).agendaSaid ?? [];
        // A reply that echoes a longer agenda does not make its third point one of the meeting
        expect(settle(AGENDA, [{ point: 3, discussed: false, at: '' }, { point: 2, discussed: false, at: '' }])).toEqual([{ point: 2, discussed: false }]);
        // A reply that echoes no agenda still has the meeting's points
        expect(settle([], [{ point: 1, discussed: true, at: '00:30' }])).toEqual([{ point: 1, discussed: true, at: '00:30' }]);
        // A first answer that cannot be checked is still the answer: a second one does not stand in for it
        expect(settle([], [{ point: 1, discussed: true, at: '07:07' }, { point: 1, discussed: true, at: '00:30' }, { point: 2, discussed: 'yes' }, { point: 2, discussed: false }])).toEqual([]);
    });

    it('C8: with the Agenda check off, the prompt is byte for byte what it was', () => {
        const base = { minutesStyle: 'standard', outputLanguage: 'English', useGTD: false, meetingContext: 'internal', outputAudience: 'internal', evidence: true, functions: true } as const;
        const off = getStyleSystemPrompt(base as never);
        const on = getStyleSystemPrompt({ ...base, agendaPoints: true } as never);
        expect(off).not.toContain('agenda_points');
        // The only difference is the section and its schema line
        expect(on.replace(`\n\n${AGENDA_POINTS_SECTION}`, '').replace('\n  "agenda_points": [{ "point": 1, "discussed": true, "at": "" }],', '')).toBe(off);
        // Without functions the option asks nothing
        const plain = { ...base, functions: undefined };
        expect(getStyleSystemPrompt({ ...plain, agendaPoints: true } as never)).toBe(getStyleSystemPrompt(plain as never));
    });

    it('C10: the brief store keeps the ten newest briefs of a meeting and lets the oldest go', async () => {
        expect(BRIEF_STORE_KEEP).toBe(10);
        const disk = new Map<string, string>();
        const files = {
            exists: async (p: string) => p === 'dir' || disk.has(p),
            read: async (p: string) => disk.get(p) ?? '',
            write: async (p: string, t: string) => { disk.set(p, t); },
            mkdir: async () => undefined,
        };
        const b = built(input([{ id: 'D1', kind: 'decision', text: 'One members group covers every harbour.' }]), null);
        for (let i = 0; i <= BRIEF_STORE_KEEP; i++) await keepBriefIn(files, 'dir', 'dir/m1.json', 'm1', `w${i}`, b);
        const kept = (JSON.parse(disk.get('dir/m1.json')!) as { briefs: Array<{ writeId: string }> }).briefs.map((x) => x.writeId);
        expect(kept).toHaveLength(10);
        expect(kept[0]).toBe('w10');
        expect(kept).not.toContain('w0');
        expect(kept).toContain('w1');
    });
});
