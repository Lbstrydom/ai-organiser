/** What a note in levels may claim: no proposal as decided, no wish as a task, no figure lost, no task twice. Invented meetings. */
import { describe, expect, it } from 'vitest';
import { applyCheck, decodeCheck, type CheckReply } from '../src/services/minutes/secondCheck';
import { settleEvidence, type SettledMinutes } from '../src/services/minutes/minutesEvidence';
import { actionLine } from '../src/services/meetingPipeline/meetingNoteFormat';
import { buildCheckPrompt } from '../src/services/prompts/meetingCheckPrompts';

const LINES = [
    { at: 10, speaker: 'Anna', text: 'The hedge will be planted in spring, that is agreed.' },
    { at: 100, speaker: 'Ben', text: 'I would not push the pond idea this year, honestly.' },
    { at: 200, speaker: 'Anna', text: 'It would be nice if I could see a garden plan from each of you.' },
    { at: 300, speaker: 'Anna', text: 'The seed budget I would propose is 400 euros, plus or minus 10 percent.' },
    { at: 400, speaker: 'Carla', text: 'Together with the school we need a better measure of how the beds are doing.' },
    { at: 440, speaker: 'Carla', text: 'Maybe I could set up a short meeting on measuring how the beds are doing.' },
];
const OPTS = { participants: ['Anna', 'Ben', 'Carla'], confirmedSpeakers: new Set(['Anna', 'Ben', 'Carla']), day: '2026-03-04' };
const action = (over: Record<string, unknown>) => ({ text: '', owner: '', quote: '', source_timecodes: ['0:10'], state: 'agreed', ...over });
const settle = (parts: Record<string, unknown[]>, levels = true): SettledMinutes => settleEvidence({
    metadata: {}, participants: [], agenda: [], risks: [], notable_points: [], deferred_items: [], decisions: [], actions: [], open_questions: [], ...parts,
}, LINES, { ...OPTS, ...(levels ? { levels: true as const } : {}) });
const decision = (text: string, quote: string, at: string) => ({ text, quote, source_timecodes: [at], state: 'agreed' });
const check = (first: SettledMinutes, reply: Partial<CheckReply>): SettledMinutes => applyCheck(first, { fix: [], missed: [], ...reply }, LINES, { ...OPTS, levels: true });
const hedge = decision('The hedge is planted in spring', 'The hedge will be planted in spring', '0:10');

describe('a proposal is not a decision', () => {
    const pond = decision('Do not push the pond idea this year', 'I would not push the pond idea this year', '1:40');
    it('moves to what was proposed when the check drops it', () => {
        const after = check(settle({ decisions: [hedge, pond] }), { drop: [{ id: 'D2', state: 'proposed' }] });
        expect(after.json.decisions.map((d) => d.id)).toEqual(['D1']);
        expect(after.apart.proposed.map((p) => p.text)).toEqual(['Do not push the pond idea this year']);
    });
    it('moves when a fix words it as a proposal', () => {
        const after = check(settle({ decisions: [hedge, pond] }), { fix: [{ id: 'D2', text: 'It was proposed not to push the pond idea this year', owner: '', due: '', quote: 'I would not push the pond idea this year', at: '1:40' }] });
        expect(after.json.decisions.map((d) => d.id)).toEqual(['D1']);
        expect(after.apart.proposed).toHaveLength(1);
    });
    it('is read so from the start, and stays when the words say it was agreed', () => {
        expect(settle({ decisions: [decision('Ben proposed to wait with the pond', 'I would not push the pond idea this year', '1:40')] }).json.decisions).toEqual([]);
        expect(settle({ decisions: [decision('It was proposed and agreed to plant the hedge in spring', 'The hedge will be planted in spring', '0:10')] }).json.decisions).toHaveLength(1);
    });
    it('is left as before without the layout', () => {
        expect(settle({ decisions: [decision('Ben proposed to wait with the pond', 'I would not push the pond idea this year', '1:40')] }, false).json.decisions).toHaveLength(1);
    });
});

describe('a wish is not a task', () => {
    const wish = action({ text: 'Each member prepares a garden plan', quote: 'It would be nice if I could see a garden plan from each of you', source_timecodes: ['3:20'], state: 'unowned' });
    it('is told as proposed', () => {
        const read = settle({ actions: [wish] });
        expect(read.json.actions).toEqual([]);
        expect(read.apart.proposed.map((p) => p.text)).toEqual(['Each member prepares a garden plan']);
        expect(settle({ actions: [wish] }, false).json.actions).toHaveLength(1);
    });
});

describe('what the audit found', () => {
    it('takes a dated wish as proposed, and keeps a proposal that says it was not agreed out of Decided', () => {
        const dated = action({ text: 'Show a garden plan', quote: 'It would be nice if I could see a garden plan from each of you', source_timecodes: ['3:20'], due: '2026-03-06', state: 'agreed' });
        expect(settle({ actions: [dated] }).json.actions).toEqual([]);
        expect(settle({ decisions: [decision('Use the nursery Ben recommended to replace the hedge', 'The hedge will be planted in spring', '0:10')] }).json.decisions).toHaveLength(1);
        expect(settle({ decisions: [decision('It was proposed to wait with the pond, but it was not agreed', 'I would not push the pond idea this year', '1:40')] }).json.decisions).toEqual([]);
    });
    it('keeps a figure whose number an unrelated line holds', () => {
        const first = settle({ actions: [action({ text: 'Interview 400 visitors', quote: 'Together with the school', source_timecodes: ['6:40'] })] });
        const after = check(first, { figures: [{ text: 'A seed budget of 400 euros was proposed', quote: 'The seed budget I would propose is 400 euros', at: '5:00' }] });
        expect(after.json.notable_points).toHaveLength(1);
    });
});

describe('a figure no entry has', () => {
    const figure = { text: 'A seed budget of 400 euros, plus or minus 10 percent, was proposed', quote: 'The seed budget I would propose is 400 euros, plus or minus 10 percent', at: '5:00' };
    it('is read from the reply and added as a point, once', () => {
        expect(decodeCheck({ figures: [figure, { text: 'no number here' }] })?.figures).toEqual([figure]);
        const after = check(settle({ decisions: [hedge] }), { figures: [figure] });
        expect(after.json.notable_points.map((n) => n.text)).toEqual([figure.text]);
        expect(check(after, { figures: [figure] }).json.notable_points).toHaveLength(1);
    });
    it('is left out when its numbers or words were not said', () => {
        expect(check(settle({ decisions: [hedge] }), { figures: [{ ...figure, text: 'A budget of 900 euros' }] }).json.notable_points).toEqual([]);
        expect(check(settle({ decisions: [hedge] }), { figures: [{ ...figure, quote: 'we will spend it all on roses' }] }).json.notable_points).toEqual([]);
    });
    it('is asked for', () => {
        const { system } = buildCheckPrompt({ language: 'English', date: '2026-03-04', firstReading: '', transcript: '' });
        expect(system).toContain('"figures"');
    });
});

describe('one task is listed once', () => {
    it('is not added again in other words by the same person a moment later', () => {
        const first = settle({ actions: [action({ text: 'Set up a short meeting on measuring how the beds are doing', owner: 'Carla', quote: 'I could set up a short meeting on measuring how the beds are doing', source_timecodes: ['7:20'] })] });
        const after = check(first, { missed: [{ kind: 'action', state: 'agreed', text: 'Find with the school a better measure of how the beds are doing', owner: 'Carla', due: '', quote: 'we need a better measure of how the beds are doing', at: '6:40' }] });
        expect(after.json.actions).toHaveLength(1);
    });
});

describe('the reader\'s own spellings', () => {
    it('go to the check as a block of their own, and nothing is added without them', () => {
        const base = { language: 'English', date: '2026-03-04', firstReading: '', transcript: '' };
        expect(buildCheckPrompt({ ...base, knownTerms: ['NGO', '<x>'] }).user).toContain('<known_terms>\nNGO\n x \n</known_terms>');
        expect(buildCheckPrompt(base).user).not.toContain('<known_terms>');
    });
});

describe('a time in the words is a date given', () => {
    it.each(['Finish the plan in the first week of January', 'Finish the plan in early March'])('%s asks for no date', (text) => {
        expect(actionLine({ text, owner: '', awaited: true }, 'aaaaaa', 'levels')).not.toContain('[due:: needed]');
    });
    it('still asks where the words give none', () => {
        expect(actionLine({ text: 'Finish the plan', owner: '', awaited: true }, 'aaaaaa', 'levels')).toContain('[due:: needed]');
    });
});
