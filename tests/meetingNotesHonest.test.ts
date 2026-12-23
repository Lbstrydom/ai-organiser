// @vitest-environment happy-dom
/** A note claims only what the talk bears out: what is an action, loose times, one name a person, one line a matter. Invented. */
import { getStyleSystemPrompt } from '../src/services/prompts/minutesPrompts';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => {
    const actual = await vi.importActual('./mocks/obsidian');
    return { ...actual, Notice: class { /* silent */ } };
});

import { looseTimeOf } from '../src/services/minutes/looseTime';
import { settleEvidence, type SettledMinutes } from '../src/services/minutes/minutesEvidence';
import { applyCheck, decodeCheck } from '../src/services/minutes/secondCheck';
import type { BriefInput, Row } from '../src/services/meetingPipeline/execBrief';
import { fullNameMap, inFull, wholeInText, wholeName } from '../src/services/meetingPipeline/fullNames';
import { buildLevels } from '../src/services/meetingPipeline/levelsBuild';

const LINES = [
    { at: 10, speaker: 'Anna', text: "I'll order the hedge plants in January, that is settled." },
    { at: 60, speaker: 'Ben', text: 'We have to make sure that the pond does not leak.' },
    { at: 120, speaker: 'Anna', text: 'The painting of the shed is being done right now by the club.' },
    { at: 180, speaker: 'Ben', text: 'Somebody could perhaps build a bench one day.' },
    { at: 240, speaker: 'Anna', text: 'Ben, can you book the village hall tomorrow?' },
];
const OPTS = { participants: ['Anna', 'Ben'], confirmedSpeakers: new Set(['Anna', 'Ben']), day: '2026-12-10' };
const action = (text: string, owner: string, quote: string, at: string, over: Record<string, unknown> = {}) =>
    ({ text, owner, quote, source_timecodes: [at], state: 'agreed', ...over });
const settle = (actions: unknown[]): SettledMinutes => settleEvidence({ actions }, LINES, OPTS);

const HEDGE = action('Order the hedge plants', 'Anna', "I'll order the hedge plants in January", '0:10', { due_date: '2027-01-31' });
const POND = action('Make sure the pond does not leak', 'Ben', 'We have to make sure that the pond does not leak', '1:00');
const SHED = action('Paint the shed', '', 'The painting of the shed is being done right now', '2:00');
const BENCH = action('Build a bench', 'Ben', 'Somebody could perhaps build a bench one day', '3:00');
const HALL = action('Book the village hall', 'Ben', 'Ben, can you book the village hall tomorrow', '4:00', { due_date: '2026-12-11' });

describe('a loose time stays loose', () => {
    it.each([["I'll do it in January", 'in January'], ['maybe next week then', 'next week'], ['some time in early March', 'in early March'], ["I'll deliver it next May", 'next May']])('%s', (said, words) => {
        expect(looseTimeOf(said)).toBe(words);
    });
    it.each(['by the end of January', 'on 12 January', 'tomorrow, for next week', 'by Friday next week', 'you may send it', 'the fifth of January', 'January twenty first'])('fixes a day or no time: %s', (said) => {
        expect(looseTimeOf(said)).toBe('');
    });
    it('keeps the words and takes no day the reading picked', () => {
        const s = settle([HEDGE, HALL]);
        expect(s.json.actions.map((a) => [a.due_date, a.text])).toEqual([['TBC', 'Order the hedge plants (in January)'], ['2026-12-11', 'Book the village hall']]);
    });
});

describe('only what somebody takes on, is asked or agrees is an action', () => {
    it('work already under way is told among the points', () => {
        const s = settle([{ ...SHED, state: 'underway' }]);
        expect([s.json.actions, s.json.notable_points.map((n) => n.text)]).toEqual([[], ['Under way: Paint the shed']]);
    });
    it('the second check takes a worry and a status off the list, and never a promise or a request', () => {
        const reply = decodeCheck({ drop: [{ id: 'A1', state: 'proposed' }, { id: 'A2', state: 'proposed' }, { id: 'A3', state: 'underway' }, { id: 'A4', state: 'proposed' }, { id: 'A9', state: 'proposed' }, { id: 'A2', state: 'gone' }] })!;
        const out = applyCheck(settle([HEDGE, POND, SHED, HALL]), reply, LINES, OPTS);
        expect(out.json.actions.map((a) => a.id)).toEqual(['A1', 'A4']);
        expect(out.apart.proposed.map((p) => p.text)).toEqual(['Make sure the pond does not leak']);
        expect(out.json.notable_points.map((n) => n.text)).toEqual(['Under way: Paint the shed']);
        expect(Object.keys(out.evidence)).toEqual(['A1', 'A4']);
    });
    it('a reply that drops nearly everything drops at most half', () => {
        const reply = decodeCheck({ drop: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'].map((id) => ({ id, state: 'proposed' })) })!;
        const out = applyCheck(settle([POND, SHED, BENCH, { ...POND, text: 'B' }, { ...SHED, text: 'C' }, { ...BENCH, text: 'D' }]), reply, LINES, OPTS);
        expect(out.json.actions).toHaveLength(3);
    });
});

describe('one person, one name', () => {
    const map = fullNameMap(['Anna Berg', 'Ben Holt', 'Ben Larsen', 'May Smith', 'Carla']);
    it('folds a first name only when one person has it', () => {
        expect([wholeName('Anna, Ben and Carla', map), wholeName('Anna Berg', map)]).toEqual(['Anna Berg, Ben and Carla', 'Anna Berg']);
    });
    it('leaves another surname, an ordinary word and a quotation alone', () => {
        expect(wholeInText('Anna asks Anna Lind in May about "Anna says so"', map)).toBe('Anna Berg asks Anna Lind in May about "Anna says so"');
    });
    it.each(['Send it to Anna@example.com', 'See anna.berg/Anna for it', 'Ask Anna van Dijk', '[page](https://example.test/?user=Anna)', 'See https://example.test/q=Anna', 'Write to Anna+news@example.com', 'Write to o.Anna@example.com', 'See www.example.test?u=Anna', 'Open Anna notes.docx', 'Open the file Anna.pptx', 'The folder C:\\Shared\\Anna\\plan', 'Run `Anna` first'])('leaves an address or a surname with a particle: %s', (text) => {
        expect(wholeInText(text, map)).toBe(text);
    });
    it.each(['Anna will send the budget.xlsx', 'Anna to update plan.docx'])('names the person in a sentence that ends in a file: %s', (text) => {
        expect(wholeInText(text, map)).toBe(text.replace('Anna', 'Anna Berg'));
    });
    it('lists a person once, and takes the people list only for someone who was there', () => {
        expect(inFull('Peter\nPeter Ferry\nNora', [], ['Nora Vale', 'Peter Other', 'Tom Jones'])).toBe('Peter Ferry\nNora Vale');
        expect(inFull('Nora', null, ['Nora Vale'])).toBe('Nora');
    });
});

describe('a matter told once in the note in levels', () => {
    const rows: Row[] = [];
    const input: BriefInput = { rows, later: [], agenda: [], header: { attendees: ['Anna', 'Ben'], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Carla'] };
    const bullet = (text: string, ids: string[] = []) => ({ lead: '', text, at: '1:00', ids });
    const made = (topics: unknown) => {
        const m = buildLevels({ input, actions: [], source: { actionIds: [], unsure: [], briefParts: [] }, lines: LINES, day: '2026-12-10', kind: 'levels' }, { topics });
        if (!m.ok) throw new Error(m.error);
        return m.value.brief.levels!;
    };
    it('keeps two lines that name the same people the other way round', () => {
        const levels = made([
            { title: 'Pond', at: '1:00', bullets: [bullet('Ben says that Anna approved the new pond liner')] },
            { title: 'Water', at: '1:00', bullets: [bullet('Anna says that Ben approved the new pond liner')] },
        ]);
        expect(levels.topics).toHaveLength(2);
    });
    it('a second bullet that says the same is left out', () => {
        const levels = made([
            { title: 'Pond', at: '1:00', bullets: [bullet('Ben wants to make sure the pond does not leak')] },
            { title: 'Water', at: '1:00', bullets: [bullet('Make sure the pond does not leak')] },
        ]);
        expect(levels.topics.map((t) => t.title)).toEqual(['Pond']);
    });
});

describe('what the second check says was missed', () => {
    const missed = (over: Record<string, unknown>) => ({ kind: 'action', text: 'Book the village hall', owner: 'Ben', due: '', quote: 'can you book the village hall tomorrow', at: '4:00', ...over });
    const add = (over: Record<string, unknown>) => applyCheck(settle([HEDGE]), decodeCheck({ missed: [missed(over)] })!, LINES, OPTS);
    it.each(['agreed', 'unowned', ''])('is an action when its state is "%s"', (state) => {
        expect(add({ state }).json.actions).toHaveLength(2);
    });
    it('is no action when the check calls it an idea, and is named as not agreed', () => {
        const out = add({ state: 'proposed' });
        expect([out.json.actions.length, out.apart.proposed.map((p) => p.text)]).toEqual([1, ['Book the village hall']]);
    });
    it('is no action when the check says it is already under way', () => {
        expect(add({ state: 'underway' }).json.actions).toHaveLength(1);
    });
    it('may name the meeting year or the next, which the date gives', () => {
        expect(add({ text: 'Book the village hall for the 2027 open day' }).json.actions).toHaveLength(2);
        expect(add({ text: 'Book the village hall for 80 people' }).json.actions).toHaveLength(1);
    });
});

describe('the stricter reading rules', () => {
    const system = (levels: boolean) => getStyleSystemPrompt({ minutesStyle: 'standard', outputLanguage: 'English', evidence: true, ...(levels ? { levels: true } : {}) } as never);
    it('go to a note in levels only, which has a second check behind it', () => {
        for (const rule of ['A loose time stays loose', 'An action needs someone who takes it on', '"underway" (work already being done']) {
            expect([system(true).includes(rule), system(false).includes(rule)]).toEqual([true, false]);
        }
    });
});

describe('a task that only resembles a listed one', () => {
    it('stays when another person has it at another time', () => {
        const out = applyCheck(settle([HEDGE]), decodeCheck({ missed: [{ kind: 'action', state: 'agreed', text: HEDGE.text.replace(/\b(\w+)$/, 'for the second site'), owner: 'Priya', due: '', quote: 'can you book the village hall tomorrow', at: '4:00' }] })!, LINES, OPTS);
        expect(out.json.actions).toHaveLength(2);
    });
});
