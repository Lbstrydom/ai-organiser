import { isSmall, ownerGround, rejoinEvidence, settleEvidence, withDecisionTimes } from '../src/services/minutes/minutesEvidence';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';

// An invented meeting about a garden.
const LINES: TranscriptLine[] = [
    { at: 5, speaker: 'Anna', text: 'Good morning, let us talk about the hedge.' },
    { at: 65, speaker: 'Ben', text: "I'll order the hedge plants from the nursery this week." },
    { at: 130, speaker: 'Anna', text: 'Carla, can you water the new lawn every evening?' },
    { at: 140, speaker: 'Carla', text: 'Yes, of course.' },
    { at: 200, speaker: 'Ben', text: 'We start on Monday with the fence and then' },
    { at: 204, speaker: 'Ben', text: 'we paint it green before the summer.' },
    { at: 900, speaker: 'Anna', text: 'We start on Monday with the fence, as I said.' },
    { at: 1000, speaker: 'Speaker 4', text: 'Die Müllabfuhr kommt am nächsten Dienstag wieder.' },
    { at: 1100, speaker: 'Dai', text: '来週の会議までに見積もりを送ります。' },
];
const action = (over: Record<string, unknown> = {}) => ({ id: 'A9', text: 'Order the hedge plants', owner: 'Ben', due_date: '2026-03-20', confidence: 'high', state: 'agreed', quote: "I'll order the hedge plants from the nursery", source_timecodes: ['01:05'], ...over });
const answer = (over: Record<string, unknown> = {}) => ({ metadata: { title: 'Garden' }, participants: [], agenda: [], actions: [], decisions: [], risks: [], notable_points: [], open_questions: [], deferred_items: [], ...over });
const settle = (actions: unknown[], lines: readonly TranscriptLine[] = LINES, confirmed = ['Anna', 'Ben', 'Carla']) =>
    settleEvidence(answer({ actions }), lines, { confirmedSpeakers: new Set(confirmed), participants: ['Anna', 'Ben', 'Carla'] });
const one = (over: Record<string, unknown>) => settle([action(over)]).evidence.A1;

describe('finding the words', () => {
    it('keeps the transcript\'s own words, time and speaker', () => {
        expect(one({ quote: 'ILL ORDER the hedge, plants — from the nursery' })).toMatchObject({ quote: "I'll order the hedge plants from the nursery", at: '01:05', speaker: 'Ben', speakerConfirmed: true });
    });

    it('corrects a wrong time, and does without one', () => {
        expect(one({ source_timecodes: ['12:00'] }).at).toBe('01:05');
        expect(one({ source_timecodes: undefined }).at).toBe('01:05');
        expect(one({ source_timecodes: '[01:05]' }).at).toBe('01:05');
        expect(one({ source_timecodes: [{}, 'soon'] }).at).toBe('01:05');
    });

    it('finds words that run over two lines', () => {
        expect(one({ quote: 'with the fence and then we paint it green' })).toMatchObject({ at: '03:20', quote: 'with the fence and then we paint it green' });
    });

    it('a quote with a gap is found in order, close together', () => {
        expect(one({ quote: 'I\'ll order the hedge … from the nursery' })).toMatchObject({ at: '01:05', quote: "I'll order the hedge … from the nursery" });
        expect(one({ quote: 'from the nursery … I\'ll order the hedge' }).quote).toBeUndefined();
        expect(one({ quote: 'talk about the hedge … we paint it green' }).quote).toBeUndefined();
    });

    it('said twice: the place nearest to the stated time, else the first', () => {
        expect(one({ quote: 'We start on Monday with the fence', source_timecodes: ['15:10'] }).at).toBe('15:00');
        expect(one({ quote: 'We start on Monday with the fence', source_timecodes: ['03:30'] }).at).toBe('03:20');
        expect(one({ quote: 'We start on Monday with the fence', source_timecodes: [] }).at).toBe('03:20');
    });

    it('a stamp or a speaker copied with the words is not part of them', () => {
        expect(one({ quote: "[01:05] Ben: I'll order the hedge plants" }).at).toBe('01:05');
    });

    it('accents and a script without spaces', () => {
        expect(one({ quote: 'müllabfuhr kommt am NÄCHSTEN Dienstag'.normalize('NFD') })).toMatchObject({ at: '16:40', quote: 'Müllabfuhr kommt am nächsten Dienstag' });
        expect(one({ quote: '会議までに見積もりを送ります' })).toMatchObject({ at: '18:20', quote: '会議までに見積もりを送ります' });
    });

    describe('a short answer', () => {
        const TALK: TranscriptLine[] = [
            { at: 10, speaker: 'Anna', text: 'I will. No, wait.' },
            { at: 6266, speaker: 'Ben', text: "But I'm pushing." },
            { at: 6269, speaker: 'Ben', text: "I'm pushing." },
            { at: 6270, speaker: 'Ben', text: 'Please send along the extra e-mail.' },
            { at: 6276, speaker: 'Anna', text: 'I will.' },
            { at: 6280, speaker: 'Anna', text: 'I will think about the rest' },
            { at: 6300, speaker: 'Carla', text: 'Next board meeting' },
        ];
        const short = (quote: string, time?: string) => settle([action({ quote, source_timecodes: time === undefined ? [] : [time], owner: 'Anna' })], TALK).evidence.A1;

        it('is found when it is a whole sentence at the stated time', () => {
            expect(short('I will.', '1:44:36')).toEqual({ state: 'agreed', ownerGround: 'unclear', quote: 'I will', at: '1:44:36', speaker: 'Anna', speakerConfirmed: true });
            expect(short('Next board meeting.', '1:45:00')).toMatchObject({ at: '1:45:00', speaker: 'Carla' });
            // The nearest whole sentence, not the same words inside a longer one that stands nearer
            expect(short("I'm pushing", '1:44:26').at).toBe('1:44:29');
        });

        it('is not found without a time, at another time, as part of a sentence or as one word', () => {
            expect(short('I will.').quote).toBeUndefined();
            expect(short('I will.', '1:50:00').quote).toBeUndefined();
            expect(short('Please send along', '1:44:30').quote).toBeUndefined();
            expect(short('wait', '00:10').quote).toBeUndefined();
        });

        it('a sentence that runs on into the next line is no short answer', () => {
            const on = (lines: TranscriptLine[], quote = 'I will') => settle([action({ quote, source_timecodes: ['12:00'] })], lines).evidence.A1.quote;
            const said = (speaker: string, text: string, at = 722): TranscriptLine => ({ at, speaker, text });
            expect(on([said('Ben', 'I will', 720), said('Ben', 'not take this on.')])).toBeUndefined();
            expect(on([said('Ben', 'Nobody thinks that', 718), said('Ben', 'I will.', 720)])).toBeUndefined();
            expect(on([said('Ben', 'I will', 720), said('Anna', 'Thank you.')])).toBe('I will');
            expect(on([said('Ben', 'I will.', 720), said('Ben', 'Not today, though.')])).toBe('I will');
            expect(on([said('Ben', 'So be it.', 718), said('Ben', 'I will', 720)])).toBe('I will');
        });

        describe('said by more than one person', () => {
            const said = (at: number, speaker: string, text = 'I will.'): TranscriptLine => ({ at, speaker, text });
            const find = (lines: TranscriptLine[], time: string) => settle([action({ quote: 'I will.', source_timecodes: [time], owner: 'Anna' })], lines).evidence.A1;

            it('the one at the very time counts, else neither', () => {
                const both = [said(600, 'Anna'), said(603, 'Ben')];
                expect(find(both, '10:00')).toMatchObject({ speaker: 'Anna', at: '10:00' });
                expect(find(both, '10:03')).toMatchObject({ speaker: 'Ben', at: '10:03' });
                expect(find(both, '10:01')).toEqual({ state: 'agreed', ownerGround: 'unclear' });
                expect(find([said(600, 'Anna'), said(600, 'Ben')], '10:00').quote).toBeUndefined();
            });

            it('twice in one line is one place: the same person at the same time', () => {
                expect(find([said(600, 'Anna', 'I will. I will.')], '10:00')).toMatchObject({ speaker: 'Anna', at: '10:00', quote: 'I will' });
            });

            it('far apart, each time finds its own', () => {
                const far = [said(600, 'Anna'), said(900, 'Ben'), said(4500, 'Carla')];
                expect(find(far, '15:00').speaker).toBe('Ben');
                expect(find(far, '15:02').speaker).toBe('Ben');
                expect(find(far, '1:15:00').speaker).toBe('Carla');
            });

            it('unclear in its own hour is not looked for in another', () => {
                expect(find([said(600, 'Anna'), said(602, 'Ben'), said(4201, 'Carla')], '10:01').quote).toBeUndefined();
            });

            it('words of two people are nobody\'s answer; one person may run over two lines', () => {
                expect(find([said(600, 'Anna', 'I'), said(601, 'Ben', 'will.')], '10:00').quote).toBeUndefined();
                expect(find([said(600, 'Anna', 'I'), said(601, 'Anna', 'will.')], '10:00')).toMatchObject({ quote: 'I will', speaker: 'Anna' });
            });
        });

        it('a time that lost its hour is found, when only one place fits', () => {
            expect(short('I will.', '44:36').at).toBe('1:44:36');
            const twice = [...TALK, { at: 3 * 3600 - 924, speaker: 'Anna', text: 'I will.' }];
            expect(settle([action({ quote: 'I will.', source_timecodes: ['44:36'] })], twice).evidence.A1.quote).toBeUndefined();
        });

        it('a time in minutes only is understood', () => {
            expect(short('I will.', '104:36').at).toBe('1:44:36');
            expect(short('I will.', '[104:36]').at).toBe('1:44:36');
        });
    });

    it.each([
        ['invented', 'I will sell the whole garden tomorrow'], ['too short', 'the hedge plants'], ['half a word', 'rder the hedge plants from'],
        ['too long', 'order the hedge plants '.repeat(20)], ['not text', 42], ['absent', undefined], ['empty', ''], ['only dots', '… …'],
    ])('%s: the action stays, without time, words or speaker', (_n, quote) => {
        const s = settle([action({ quote })]);
        expect(s.json.actions).toHaveLength(1);
        expect(s.json.actions[0].source_timecodes).toEqual([]);
        expect(s.evidence.A1).toEqual({ state: 'agreed', ownerGround: 'unclear' });
        expect(s.unproven).toEqual(['A1']);
    });

    it('an empty transcript and a malformed answer do not throw', () => {
        expect(settle([action()], []).unproven).toEqual(['A1']);
        for (const raw of [null, 7, 'x', [], { actions: 'no', decisions: {}, understanding: 3, metadata: [] }]) {
            expect(settleEvidence(raw, LINES).json).toMatchObject({ actions: [], decisions: [], risks: [] });
        }
        const s = settle([null, 'x', {}, { text: '  ' }, { text: 5 }, { text: 'Cut the grass', owner: 3, due_date: {}, agenda_item_ref: 'x', confidence: 'sure' }]);
        expect(s.json.actions).toEqual([{ id: 'A1', agenda_item_ref: null, text: 'Cut the grass', owner: 'TBC', due_date: 'TBC', status: 'new', confidence: 'medium', source_timecodes: [] }]);
        expect(s.counts).toMatchObject({ read: 6, main: 1, unusable: 5 });
    });

    it('text where the validator and the renderer expect text', () => {
        const s = settleEvidence(answer({ risks: [null, { text: 'Frost', owner: 4 }], notable_points: ['x', { id: 3, text: 'Dry soil' }], participants: [{ name: 'Anna', role: 5 }, {}] }), LINES);
        expect(s.json.risks).toEqual([{ text: 'Frost', owner: '4' }]);
        expect(s.json.notable_points).toEqual([{ id: '3', text: 'Dry soil' }]);
        expect(s.json.participants).toEqual([{ name: 'Anna', role: '5' }]);
        expect(s.json.metadata).toMatchObject({ title: 'Garden', date: '', chair: '' });
    });

    it('is quick on a very long meeting', () => {
        const lines = Array.from({ length: 5000 }, (_, i) => ({ at: i * 3, speaker: i % 2 ? 'Anna' : 'Ben', text: `Invented sentence ${i} about the hedge, the lawn and the fence in the garden.` }));
        const actions = Array.from({ length: 100 }, (_, i) => action({ text: `Task ${i}`, quote: i % 3 ? `Invented sentence ${i * 40} about the hedge` : `Nobody ever said number ${i} here`, source_timecodes: ['10:00'] }));
        const t = performance.now();
        const s = settle(actions, lines);
        const ms = performance.now() - t;
        expect(s.counts).toMatchObject({ main: 100, unproven: 34 });
        // The aim is under 100 ms; the bound is loose because test machines are busy.
        expect(ms).toBeLessThan(1500);
    });
});

describe('where an item goes', () => {
    it('proposed and withdrawn leave the actions, waiting and unknown stay, ids follow', () => {
        const s = settle([action({ text: 'Idea', state: 'proposed', owner: 'TBC' }), action({ text: 'Off', state: 'withdrawn' }), action({ text: 'Wait', state: 'waiting' }), action({ text: 'Odd', state: 'whatever' })]);
        expect(s.json.actions.map((a) => [a.id, a.text])).toEqual([['A1', 'Wait'], ['A2', 'Odd']]);
        expect([s.evidence.A1.state, s.evidence.A2.state]).toEqual(['waiting', 'agreed']);
        expect(s.evidence.A1.ownerGround).toBe('unclear');
        expect(s.unstated).toEqual(['A2']);
        expect(s.apart).toEqual({ small: [], proposed: [{ text: 'Idea', at: '01:05' }], dropped: [{ text: 'Off', owner: 'Ben', at: '01:05' }], open: [], later: [] });
    });

    it('small only when it says small and serves nothing', () => {
        for (const [a, small] of [
            [{ weight: 'small', serves: '' }, true], [{ weight: 'small', serves: [] }, true], [{ weight: 'small', serves: 'S1' }, false], [{ weight: 'small', serves: 'S77' }, false],
            [{ weight: 'small' }, false], [{ weight: 'small', serves: null }, false], [{ weight: 'Small ', serves: '' }, false], [{ serves: '' }, false], [{}, false],
        ] as Array<[Record<string, unknown>, boolean]>) expect(isSmall(a, 'Ben', ''), JSON.stringify(a)).toBe(small);
        const s = settle([action({ text: 'Share the slides', weight: 'small', serves: '', due_date: 'TBC' }), action()]);
        expect(s.json.actions.map((a) => a.text)).toEqual(['Order the hedge plants']);
        expect(s.apart.small).toEqual([{ text: 'Share the slides', owner: 'Ben', at: '01:05' }]);
    });

    it('a promise with a day, my own task and work without a person stay actions, however small they are called', () => {
        const small = { weight: 'small', serves: '', due_date: 'TBC' };
        const mine = (over: Record<string, unknown>, myNames = ['Ben']) => settleEvidence(answer({ actions: [action({ ...small, ...over })] }), LINES, { participants: ['Anna', 'Ben', 'Carla'], myNames }).json.actions.length;
        expect(mine({ owner: 'Ben' })).toBe(1);
        expect(mine({ owner: 'Ben (Speaker 2)' })).toBe(1);
        expect(mine({ owner: 'Ben' }, ['Ben Vos'])).toBe(1);
        expect(mine({ owner: 'Anna', due_date: '2026-03-21' })).toBe(1);
        // A time that was said counts, also when it is no day we can store
        for (const due_date of ['Saturday (date TBC)', '2026-03-20 or 2026-03-27', 'next week']) expect(mine({ owner: 'Anna', due_date }), due_date).toBe(1);
        for (const owner of ['TBC', '', 'Speaker 4']) expect(mine({ owner }), owner).toBe(1);
        // Somebody else's, without a day
        expect(mine({ owner: 'Anna' })).toBe(0);
        expect(mine({ owner: 'Anna' }, [])).toBe(0);
    });

    it('what must be done and nobody took on is an action without an owner', () => {
        const s = settle([action({ text: 'Repair the gate', state: 'unowned', owner: 'Anna', weight: 'small', serves: '', due_date: 'TBC' })]);
        expect(s.json.actions).toMatchObject([{ text: 'Repair the gate', owner: 'TBC' }]);
        // What is stored about it is a state that every reader knows
        expect(s.evidence.A1).toMatchObject({ state: 'agreed', ownerGround: 'unclear' });
        expect([s.unstated, s.apart.proposed]).toEqual([[], []]);
        // The same words as an idea and as work to do: it is work to do. Taken on: it is agreed.
        for (const [x, y, owner] of [['proposed', 'unowned', 'TBC'], ['unowned', 'withdrawn', null]] as const) {
            const both = [action({ state: x, owner: '' }), action({ state: y, owner: '' })];
            for (const list of [both, [...both].reverse()]) expect(settle(list).json.actions.map((a) => a.owner)).toEqual(owner === null ? [] : [owner]);
        }
        const d = settleEvidence(answer({ decisions: [{ text: 'Keep it', state: 'unowned' }] }), LINES);
        expect([d.json.decisions.length, d.unstated]).toEqual([1, ['D1']]);
    });

    it('called an idea, but promised in the owner\'s own words: it stays and is named as not clearly agreed', () => {
        const s = settle([action({ state: 'proposed' })]);
        expect([s.json.actions.length, s.evidence.A1.state, s.evidence.A1.ownerGround, s.unstated]).toEqual([1, 'agreed', 'promised', ['A1']]);
        // Not sure who spoke, or somebody else's words: an idea
        expect(settle([action({ state: 'proposed' })], LINES, []).apart.proposed).toHaveLength(1);
        expect(settle([action({ state: 'proposed', owner: 'Carla' })]).apart.proposed).toHaveLength(1);
    });

    it('a day in other words is found, and a time that is no day goes behind the text', () => {
        const due = (due_date: unknown, text = 'Send the plan') => { const [a] = settle([action({ text, due_date })]).json.actions; return [a.due_date, a.text]; };
        expect(due('2026-03-20')).toEqual(['2026-03-20', 'Send the plan']);
        expect(due('2026-03-21 (Saturday)')).toEqual(['2026-03-21', 'Send the plan']);
        expect(due('Saturday (date TBC)', 'Send the plan.')).toEqual(['TBC', 'Send the plan (Saturday)']);
        expect(due('Saturday', 'Send the plan on Saturday')).toEqual(['TBC', 'Send the plan on Saturday']);
        expect(due('2026-03-20 or 2026-03-27')).toEqual(['TBC', 'Send the plan (2026-03-20 or 2026-03-27)']);
        expect(due('2026-02-31')).toEqual(['TBC', 'Send the plan (2026-02-31)']);
        const on = (due_date: unknown, day = '2026-12-17') => { const s = settleEvidence(answer({ actions: [action({ text: 'Send the plan', due_date })], decisions: [{ text: 'Keep it', state: 'agreed', due_date }] }), LINES, { day }).json; return [s.actions[0].due_date, s.actions[0].text, s.decisions[0].due_date, s.decisions[0].text]; };
        // The right day with a wrong year; also over the turn of the year.
        expect(on('2020-12-19')).toEqual(['2026-12-19', 'Send the plan', '2026-12-19', 'Keep it']);
        expect(on('2020-12-17')[0]).toBe('2026-12-17');
        expect(on('2026-01-08')[0]).toBe('2027-01-08');
        // Late already, or years ahead: both can be meant.
        expect([on('2026-12-11')[0], on('2028-06-30')[0]]).toEqual(['2026-12-11', '2028-06-30']);
        // No such day near the meeting: not a due day, and the words are kept.
        expect(on('2020-09-01')).toEqual(['TBC', 'Send the plan (2020-09-01)', '', 'Keep it (2020-09-01)']);
        expect(on('next week').slice(2)).toEqual(['next week', 'Keep it']);
        expect(on('2020-12-19', '')[0]).toBe('2020-12-19');
        for (const none of ['TBC', 'tbd', '', undefined, null, 7, 'unknown', 'n/a', '(TBC)', '-']) expect(due(none), String(none)).toEqual(['TBC', 'Send the plan']);
        // The same day written in two ways is no second action
        expect(settle([action({ due_date: '2026-03-20' }), action({ due_date: '2026-03-20 (Friday)' })]).json.actions).toHaveLength(1);
    });

    it('open questions with their time, and what was put off', () => {
        const s = settleEvidence(answer({
            open_questions: [{ id: 'Q1', text: 'When do we paint?', quote: 'we paint it green before the summer', source_timecodes: ['01:00'] }, { text: 'Who knows?', quote: 'words nobody ever said here' }, { text: '' }, 'odd'],
            deferred_items: [{ text: 'The pond.', reason: 'No money' }, { text: 'The shed' }],
        }), LINES);
        expect(s.apart.open).toEqual([{ text: 'When do we paint?', at: '03:24' }, { text: 'Who knows?' }]);
        expect(s.apart.later).toEqual([{ text: 'The pond: No money' }, { text: 'The shed' }]);
    });

    it('the subject is kept only when the meeting has it', () => {
        const raw = answer({ understanding: { purpose: 'Plan the garden', subjects: [{ id: 'S1', title: 'Hedge', kind: 'goal', ended: 'Plants are ordered' }, { id: 'S1', title: 'Twice' }, { title: 'No id' }] }, actions: [action({ serves: 'S1', result: 'Plants are here' }), action({ text: 'Other', serves: 'S9' })] });
        const s = settleEvidence(raw, LINES);
        expect(s.purpose).toBe('Plan the garden');
        expect(s.subjects).toEqual([{ id: 'S1', title: 'Hedge', kind: 'goal', ended: 'Plants are ordered' }]);
        expect(s.evidence.A1).toMatchObject({ subject: 'S1', result: 'Plants are here' });
        expect(s.evidence.A2.subject).toBeUndefined();
    });

    it('the same action twice is one; another person or other words is not', () => {
        const s = settle([action(), action({ text: 'order the hedge plants.' }), action({ owner: 'Anna' }), action({ quote: undefined }), action({ quote: undefined })]);
        expect(s.json.actions).toHaveLength(4);
        expect(s.counts.joined).toBe(1);
    });

    it.each([
        ['agreed', 'withdrawn', 'dropped'], ['proposed', 'agreed', 'main'], ['agreed', 'waiting', 'waiting'], ['proposed', 'withdrawn', 'dropped'],
    ])('the same action as %s and as %s is one, in either order: %s', (x, y, where) => {
        for (const states of [[x, y], [y, x]]) {
            const s = settle(states.map((state) => action({ state })));
            expect(s.counts.joined).toBe(1);
            expect([s.json.actions.length, s.apart.dropped.length, s.apart.proposed.length]).toEqual(where === 'dropped' ? [0, 1, 0] : [1, 0, 0]);
            if (where !== 'dropped') expect(s.evidence.A1.state).toBe(where === 'waiting' ? 'waiting' : 'agreed');
            const d = settleEvidence(answer({ decisions: states.map((state) => action({ state })) }), LINES);
            expect([d.json.decisions.length, d.apart.dropped.length]).toEqual(where === 'dropped' ? [0, 1] : [1, 0]);
        }
    });

    it('the same action as small and as main is a main one, in either order', () => {
        const small = action({ weight: 'small', serves: '', due_date: 'TBC' });
        for (const both of [[small, action()], [action(), small]]) expect(settle(both).counts).toMatchObject({ main: 1, small: 0, joined: 1 });
    });

    it('decisions: their time, and proposed ones apart', () => {
        const s = settleEvidence(answer({ decisions: [{ text: 'Paint it green', quote: 'we paint it green before the summer', state: 'agreed' }, { text: 'Sell it', state: 'proposed' }, { text: 'Keep it' }] }), LINES);
        expect(s.json.decisions.map((d) => [d.id, d.text])).toEqual([['D1', 'Paint it green'], ['D2', 'Keep it']]);
        expect(s.decisionTimes).toEqual({ D1: '03:24' });
        expect(withDecisionTimes(s.json, s.decisionTimes).decisions.map((d) => d.text)).toEqual(['Paint it green (03:24)', 'Keep it']);
        expect(s.json.decisions[0].text).toBe('Paint it green');
    });
});

describe('who the words speak for', () => {
    const people = ['Anna', 'Ben', 'Carla'];
    const ground = (words: string, owner: string, speaker: string | undefined, confirmed = true, who = people) => ownerGround(words, owner, speaker, confirmed, who);

    it('a promise counts only in the person\'s own words, under a confirmed name', () => {
        expect(ground("I'll order the plants.", 'Ben', 'Ben')).toBe('promised');
        expect(ground('I will order the plants.', 'Ben', 'Ben (Speaker 2)')).toBe('promised');
        expect(ground("I'll order the plants.", 'Ben', 'Ben', false)).toBe('unclear');
        expect(ground("I'll order the plants.", 'Ben', 'Anna')).toBe('unclear');
        expect(ground("I'll order the plants.", 'Ben', 'Speaker 2')).toBe('unclear');
        expect(ground("I'll order the plants.", 'TBC', 'Ben')).toBe('unclear');
    });

    it.each(["I won't order the plants.", "I'll not order them.", "No, I'll order them later.", 'Maybe I will order them.', "If it rains I'll order them.", "Carla said I'll order them.", "I'll see.", "I'll be in Rome.", 'We will order the plants.', 'Ich bestelle die Pflanzen.'])('no promise: %s', (w) => {
        expect(ground(w, 'Ben', 'Ben')).toBe('unclear');
    });

    it('a question to the owner is asked, not promised', () => {
        expect(ground('Ben, can you order the plants?', 'Ben', 'Anna')).toBe('asked');
        expect(ground('Could you order the plants, Ben?', 'Ben', 'Anna')).toBe('asked');
        expect(ground('Thanks. So Ben, please order the plants.', 'Ben', 'Speaker 3')).toBe('asked');
    });

    it.each(['Ben asked Anna to order the plants.', 'Could you talk to Ben?', 'Ben, can you help Carla order the plants?', "I'm waiting for Ben.", 'Ben can you not order them?', 'Ben will order the plants.', 'Ben, can you'])('not asked: %s', (w) => {
        expect(ground(w, 'Ben', 'Anna')).toBe('unclear');
    });

    it('looks at the whole sentence, not only at the quoted part', () => {
        const lines = [{ at: 1, speaker: 'Ben', text: "I won't say it twice. I think I'll never order the hedge plants from them." }];
        expect(settle([action({ quote: 'order the hedge plants from them' })], lines).evidence.A1).toMatchObject({ at: '00:01', ownerGround: 'unclear' });
        expect(settle([action({ quote: 'order the hedge plants from the nursery' })]).evidence.A1.ownerGround).toBe('promised');
    });

    it('a promise by the next speaker is not the owner\'s, also across a gap', () => {
        const lines = [{ at: 1, speaker: 'Ben', text: 'The hedge plants are available and' }, { at: 4, speaker: 'Anna', text: "I'll order them from the nursery." }, { at: 9, speaker: 'Ben', text: "I'll paint the long fence" }, { at: 12, speaker: 'Ben', text: 'on Monday morning.' }];
        for (const quote of ["plants are available and I'll order them", "The hedge plants … I'll order them"]) {
            expect(settle([action({ quote })], lines).evidence.A1).toMatchObject({ at: '00:01', speaker: 'Ben', ownerGround: 'unclear' });
        }
        expect(settle([action({ quote: "I'll paint the long fence on Monday morning" })], lines).evidence.A1.ownerGround).toBe('promised');
    });

    it('a promise about one task does not make the speaker the owner of another', () => {
        const said = (text: string, quote: string) => settle([action({ quote })], [{ at: 1, speaker: 'Ben', text }]).evidence.A1.ownerGround;
        expect(said('I will reserve the room and Anna will send the report.', 'Anna will send the report')).toBe('unclear');
        expect(said('I will reserve the room and Dora will send the report.', 'Dora will send the report')).toBe('unclear');
        expect(said("I'll reserve the room and you will send the report.", 'send the report')).toBe('unclear');
        expect(said('I will reserve the room and Anna will send the report.', 'I will reserve the room')).toBe('promised');
    });

    it('a first name is enough only when one person has it', () => {
        expect(ground("I'll order it.", 'Ben', 'Ben Vale', true, ['Ben Vale', 'Anna'])).toBe('promised');
        expect(ground("I'll order it.", 'Ben', 'Ben Vale', true, ['Ben Vale', 'Ben Moor'])).toBe('unclear');
        expect(ground("I'll order it.", 'Ben Moor', 'Ben Vale', true, ['Ben Vale', 'Ben Moor'])).toBe('unclear');
    });

    it('odd names do not break it', () => {
        expect(ground('A+ (x), can you go?', 'A+ (x)', 'Anna', true, ['A+ (x)'])).toBe('asked');
    });
});

describe('a person named for the task', () => {
    /** The owner, and whether it is marked to check, for words said by `speaker` */
    const who = (text: string, owner: string, o: { speaker?: string; more?: string[]; people?: string[]; quote?: string; state?: string } = {}) => {
        const lines = [{ at: 10, speaker: o.speaker ?? 'Speaker 3', text }, ...(o.more ?? ['Right now, Viktor is busy with the pond.']).map((t, i) => ({ at: 20 + i, speaker: 'Speaker 3', text: t }))];
        const s = settleEvidence(answer({ actions: [action({ text: 'Draw the plan', owner, quote: o.quote ?? text, source_timecodes: ['00:10'], state: o.state ?? 'agreed' })] }), lines, { participants: o.people ?? ['Anna', 'Ben'] });
        return [s.json.actions[0]?.owner, s.ownerOpen.length > 0 ? 'check' : 'sure'];
    };
    const SAID = "Viktor will draw the plan and we'll go through.";

    it.each(['TBC', '', 'Speaker 3', 'Viktor'])('is the owner though not in the meeting, whatever the answer said: %s', (owner) => {
        expect(who(SAID, owner)).toEqual(['Viktor', 'sure']);
    });

    it.each(['So Viktor will draw the plan.', 'Viktor is going to draw the plan.', "Viktor'll draw the plan.", 'On Monday Viktor will draw the plan.'])('also as: %s', (text) => {
        expect(who(text, 'TBC')).toEqual(['Viktor', 'sure']);
    });

    it('work that the answer calls nobody\'s is theirs when the words say so', () => {
        expect(who(SAID, 'TBC', { state: 'unowned' })).toEqual(['Viktor', 'sure']);
        expect(who('The plan must be drawn, we will see who does it.', 'Viktor', { state: 'unowned' })).toEqual(['TBC', 'sure']);
    });

    it('is written as it was said, without a surname nobody said', () => {
        expect(who(SAID, 'Viktor Lund')).toEqual(['Viktor', 'sure']);
        expect(who('Viktor Lund will draw the plan.', 'TBC')).toEqual(['Viktor Lund', 'sure']);
        expect(who('The plan comes from Viktor before the summer.', 'Viktor Lund')).toEqual(['Viktor', 'sure']);
    });

    it('is someone of the meeting when only one has that name', () => {
        expect(who(SAID, 'TBC', { people: ['Anna', 'Viktor Lund'] })).toEqual(['Viktor Lund', 'sure']);
        for (const owner of ['Viktor Lund', 'Viktor']) expect(who(SAID, owner, { people: ['Anna', 'Viktor Lund'] })).toEqual(['Viktor Lund', 'sure']);
        expect(who(SAID, 'TBC', { people: ['Viktor Garcia Lund'], more: ['Yes, Viktor Garcia Lund is busy.'] })).toEqual(['Viktor Garcia Lund', 'sure']);
        // A label of the transcript stays with the name.
        expect(who(SAID, 'Viktor (Speaker 4)', { people: ['Anna', 'Viktor (Speaker 4)'] })).toEqual(['Viktor (Speaker 4)', 'sure']);
    });

    it('two people with that name: nobody, and marked to check', () => {
        expect(who(SAID, 'Viktor', { people: ['Viktor Berg', 'Viktor Lund'] })).toEqual(['TBC', 'check']);
        expect(who(SAID, 'TBC', { more: ['I met Viktor Lund there.', 'And Viktor Berg was late.'] })).toEqual(['TBC', 'check']);
        expect(who(SAID, 'TBC', { people: ['Viktor Berg'], more: ['I met Viktor Lund there.'] })).toEqual(['TBC', 'check']);
        for (const people of [['Viktor', 'Viktor Lund'], ['Viktor Lund', 'Viktor']]) expect(who(SAID, 'TBC', { people })).toEqual(['TBC', 'check']);
        // The whole name says which one.
        expect(who('Viktor Berg will draw the plan.', 'TBC', { people: ['Viktor Berg', 'Viktor Lund'] })).toEqual(['Viktor Berg', 'sure']);
    });

    it('stands against another person in the answer, and is marked to check', () => {
        expect(who(SAID, 'Anna')).toEqual(['Viktor', 'check']);
        expect(who(SAID, 'Viktor and Anna')).toEqual(['Viktor', 'check']);
        expect(who(SAID, 'Anna, Viktor')).toEqual(['Viktor', 'check']);
        expect(who('Viktor Berg will draw the plan.', 'Viktor Lund')).toEqual(['Viktor Berg', 'check']);
    });

    it.each([
        'We should ask Viktor about the plan.', "I'll ask Viktor to draw the plan.", 'Viktor said that the plan is nearly ready.', 'Let us check with Viktor how the plan looks.',
        'I asked Viktor to draw the plan, and Viktor said yes.',
    ])('words that only mention someone never change the answer: %s', (text) => {
        expect(who(text, 'Viktor')).toEqual(['Viktor', 'sure']);
        expect(who(text, 'TBC')).toEqual(['TBC', 'sure']);
        expect(who(text, 'Anna')).toEqual(['Anna', 'sure']);
    });

    it.each([
        'Viktor will not draw the plan.', 'Maybe Viktor will draw the plan.', 'If Viktor will draw the plan, good.', 'I hope Viktor will draw the plan.', 'Viktor will draw the plan?',
        'Anna told me Viktor will draw the plan.', 'Viktor will be happy with the plan.', "Viktor will send the map and I'll draw the plan.", 'Viktor will dig and Olga will draw the plan.',
        'When Viktor will draw the plan is open.', 'Viktor and Olga will draw the plan.', 'Viktor will probably draw the plan.',
    ])('no clear words, so the answer stands: %s', (text) => {
        const more = ['Right now, Viktor is busy.', 'And there, Olga is too.'];
        expect(who(text, 'TBC', { more })).toEqual(['TBC', 'sure']);
        expect(who(text, 'Anna', { more })).toEqual(['Anna', 'sure']);
    });

    it('a name that is also a month counts for someone of the meeting only', () => {
        expect(who('May will draw the plan.', 'Ben', { people: ['May', 'Ben'] })).toEqual(['May', 'check']);
        expect(who('May will show the plan.', 'Ben', { more: ['It was, May is warm.'] })).toEqual(['Ben', 'sure']);
    });

    it('a whole name that was said is kept, also when someone of the meeting has that first name', () => {
        for (const owner of ['TBC', 'Viktor Lund', 'Viktor']) expect(who('Viktor Lund will draw the plan.', owner, { people: ['Anna', 'Viktor'], more: ['There, Viktor Lund is busy.'] })).toEqual(['Viktor Lund', 'sure']);
    });

    it.each(['Monday will show the plan.', 'Prices will rise again.', 'The Board will draw the plan.', 'Nobody will draw the plan.'])('a word that is no name is nobody: %s', (text) => {
        expect(who(text, 'TBC', { more: ['We saw, Monday was bad and the prices went up, as the Board knows.'] })).toEqual(['TBC', 'sure']);
    });

    it('waiting for someone keeps them as the owner', () => {
        expect(who('We wait until we hear from Viktor, I asked Viktor for the plan.', 'Viktor', { state: 'waiting' })).toEqual(['Viktor', 'sure']);
    });

    it('another language is left as the answer has it', () => {
        expect(who('Viktor zeichnet den Plan bis Freitag.', 'Viktor')).toEqual(['Viktor', 'sure']);
        expect(who('Viktor zeichnet den Plan bis Freitag.', 'TBC')).toEqual(['TBC', 'sure']);
    });

    it('the mark follows its action through the audit, until somebody else is the owner', () => {
        const s = settleEvidence(answer({ actions: [action(), action({ text: 'Draw', owner: 'Anna', quote: SAID, source_timecodes: ['00:10'] })] }), [...LINES, { at: 2000, speaker: 'Anna', text: SAID }, { at: 2010, speaker: 'Anna', text: 'Now, Viktor is busy.' }]);
        expect(s.ownerOpen).toEqual(['A2']);
        const [, two] = s.json.actions;
        expect(rejoinEvidence({ ...s.json, actions: [{ ...two, id: 'A1' }] }, s).ownerOpen).toEqual(['A1']);
        expect(rejoinEvidence({ ...s.json, actions: [{ ...two, id: 'A1', owner: 'Ben' }] }, s).ownerOpen).toEqual([]);
    });
});

describe('items and words that repeat', () => {
    const CHANGED = [{ at: 1, speaker: 'Ben', text: 'Forget sending the report on Monday; I will send the report on Friday.' }];
    const old = action({ text: 'Send the report', state: 'withdrawn', due_date: '2026-03-02', quote: 'Forget sending the report on Monday', source_timecodes: ['00:01'] });
    const now = action({ text: 'Send the report', due_date: '2026-03-06', quote: 'I will send the report on Friday', source_timecodes: ['00:01'] });
    it.each([['the old one first', [old, now]], ['the new one first', [now, old]]])('taken back and promised anew in one line are two: %s', (_n, items) => {
        for (const list of [items, items.map((i) => ({ ...i, due_date: 'TBC' }))]) {
            const s = settle(list, CHANGED);
            expect(s.json.actions.map((a) => a.text)).toEqual(['Send the report']);
            expect(s.evidence.A1.quote).toBe('I will send the report on Friday');
            expect(s.apart.dropped).toHaveLength(1);
        }
    });

    it('one task promised for two dates in one sentence is two', () => {
        const quote = 'I will send the report on Monday and again on Friday';
        const twice = (a: string, b: string) => settle([a, b].map((due_date) => action({ text: 'Send the report', due_date, quote, source_timecodes: ['00:01'] })), [{ at: 1, speaker: 'Ben', text: `${quote}.` }]).json.actions.map((x) => x.due_date);
        expect(twice('2026-03-02', '2026-03-06')).toEqual(['2026-03-02', '2026-03-06']);
        expect(twice('2026-03-02', 'TBC')).toHaveLength(1);
    });

    it('the nearest place is found however often the words were said', () => {
        const many = Array.from({ length: 400 }, (_, i) => ({ at: i, speaker: 'Anna', text: 'We start on Monday with the fence.' }));
        const lines = [...many, { at: 700, speaker: 'Ben', text: 'We start on Monday with the fence.' }, { at: 9_000, speaker: 'Carla', text: 'Nothing.' }];
        expect(settle([action({ quote: 'start on Monday with the fence', source_timecodes: ['10:00'] })], lines).evidence.A1).toMatchObject({ at: '11:40', speaker: 'Ben' });
    });

    it('two items that read the same keep their own words, and get none when one of them is gone', () => {
        const quote = 'We start on Monday with the fence';
        const s = settle([action({ text: 'Fence', quote, source_timecodes: ['03:20'] }), action({ text: 'Fence', quote, source_timecodes: ['15:00'] })]);
        expect(s.json.actions).toHaveLength(2);
        const both = rejoinEvidence({ ...s.json, actions: s.json.actions.map((a, i) => ({ ...a, id: `A${i + 1}` })) }, s);
        expect([both.evidence.A1.at, both.evidence.A2.at]).toEqual(['03:20', '15:00']);
        const one = rejoinEvidence({ ...s.json, actions: [{ ...s.json.actions[1], id: 'A1' }] }, s);
        expect(one.evidence.A1.at).toBeUndefined();
    });
});

describe('evidence after the audit', () => {
    it('a state nobody gave is named, for actions and decisions, and stays with its item', () => {
        const s = settleEvidence(answer({ actions: [action({ text: 'One' }), action({ text: 'Two', state: undefined }), action({ text: 'Two', state: 7 })], decisions: [{ text: 'Keep it', state: 'tentative' }, { text: 'Paint it', state: 'agreed' }] }), LINES);
        expect(s.unstated).toEqual(['A2', 'D1']);
        const r = rejoinEvidence({ ...s.json, actions: [{ ...s.json.actions[1], id: 'A1' }], decisions: s.json.decisions }, s);
        expect(r.unstated).toEqual(['A1', 'D1']);
        expect(settle([action({ state: 'x' }), action()]).unstated).toEqual([]);
    });

    it('follows its item by text; a changed or new item has none', () => {
        const s = settle([action({ text: 'One' }), action({ text: 'Two' }), action({ text: 'Three' })]);
        const [, two, three] = s.json.actions;
        const r = rejoinEvidence({ ...s.json, actions: [{ ...two, id: 'A1' }, { ...three, id: 'A2', text: 'Three, changed', source_timecodes: ['99:99'] }] }, s);
        expect(r.evidence.A1).toEqual(s.evidence.A2);
        expect(r.evidence.A2).toEqual({ state: 'agreed', ownerGround: 'unclear' });
        expect(Object.keys(r.evidence)).toEqual(['A1', 'A2']);
        expect(r.json.actions.map((a) => a.source_timecodes)).toEqual([['01:05'], []]);
        expect(r.unproven).toEqual(['A2']);
    });

    it('changes nothing when nothing changed, and drops the ground with the owner', () => {
        const s = settle([action()]);
        expect(rejoinEvidence(s.json, s)).toEqual(s);
        expect(s.evidence.A1.ownerGround).toBe('promised');
        const r = rejoinEvidence({ ...s.json, actions: [{ ...s.json.actions[0], owner: 'Anna' }] }, s);
        expect(r.evidence.A1).toMatchObject({ at: '01:05', ownerGround: 'unclear' });
    });
});
