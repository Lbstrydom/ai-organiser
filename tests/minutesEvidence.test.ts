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
        expect(s.apart).toEqual({ small: [], proposed: [{ text: 'Idea', at: '01:05' }], dropped: [{ text: 'Off', owner: 'Ben', at: '01:05' }] });
    });

    it('small only when it says small and serves nothing', () => {
        for (const [a, small] of [
            [{ weight: 'small', serves: '' }, true], [{ weight: 'small', serves: [] }, true], [{ weight: 'small', serves: 'S1' }, false], [{ weight: 'small', serves: 'S77' }, false],
            [{ weight: 'small' }, false], [{ weight: 'small', serves: null }, false], [{ weight: 'Small ', serves: '' }, false], [{ serves: '' }, false], [{}, false],
        ] as Array<[Record<string, unknown>, boolean]>) expect(isSmall(a), JSON.stringify(a)).toBe(small);
        const s = settle([action({ text: 'Share the slides', weight: 'small', serves: '' }), action()]);
        expect(s.json.actions.map((a) => a.text)).toEqual(['Order the hedge plants']);
        expect(s.apart.small).toEqual([{ text: 'Share the slides', owner: 'Ben', at: '01:05' }]);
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
        const small = action({ weight: 'small', serves: '' });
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

    it('a first name is enough only when one person has it', () => {
        expect(ground("I'll order it.", 'Ben', 'Ben Vale', true, ['Ben Vale', 'Anna'])).toBe('promised');
        expect(ground("I'll order it.", 'Ben', 'Ben Vale', true, ['Ben Vale', 'Ben Moor'])).toBe('unclear');
        expect(ground("I'll order it.", 'Ben Moor', 'Ben Vale', true, ['Ben Vale', 'Ben Moor'])).toBe('unclear');
    });

    it('odd names do not break it', () => {
        expect(ground('A+ (x), can you go?', 'A+ (x)', 'Anna', true, ['A+ (x)'])).toBe('asked');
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
