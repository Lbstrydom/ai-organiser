/** Faults in what a meeting note says, each with a general rule. Invented data. */
import { describe, expect, it } from 'vitest';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';
import { decodeWholeJson } from '../src/services/minutes/wholeReading';
import { buildLevels, type LevelsInput } from '../src/services/meetingPipeline/levelsBuild';

const LINES = [
    { at: 60, speaker: 'Anna', text: 'Can you send me a picture of the label list?' },
    { at: 62, speaker: 'Ben', text: "Yeah, I'll do it immediately now." },
    { at: 70, speaker: 'Ben', text: "I can't do it immediately" },
    { at: 75, speaker: 'Ben', text: "I'll do it immediately after the call" },
    { at: 80, speaker: 'Ben', text: "I'll send it right after this one" },
    { at: 90, speaker: 'Ben', text: "I'll do it immediately following the call" },
    { at: 85, speaker: 'Ben', text: "I will do it right now as soon as we hang up" },
    { at: 100, speaker: 'Anna', text: 'I will post the link to the plan after the call ends today.' },
    { at: 200, speaker: 'Cara', text: 'So in Q4 we will take part in the garden fair with a stand.' },
    { at: 300, speaker: 'Cara', text: 'So let us make that selection and make a bigger analysis out of it.' },
    { at: 310, speaker: 'Cara', text: 'So at the end of today we agree, I guess in January.' },
    { at: 400, speaker: 'Cara', text: 'We are ready by the end of February with the hedge model.' },
    { at: 500, speaker: 'Cara', text: 'So we will do two studies.' },
    { at: 502, speaker: 'Cara', text: 'Dora will do' },
    { at: 503, speaker: 'Cara', text: 'the north bed.' },
    { at: 600, speaker: 'Ben', text: 'I am talking to the grower because otherwise HQS will close the ticket and it hangs in the mail.' },
];
const act = (text: string, owner: string, quote: string, at: string, over: Record<string, unknown> = {}) => ({ text, owner, quote, source_timecodes: [at], state: 'agreed', weight: 'main', ...over });
const settle = (actions: object[]) => settleEvidence({ actions }, LINES, { levels: true, day: '2026-12-10' });
const one = (a: object) => settle([a]);

describe('what was done while the meeting sat', () => {
    const shot = (over: object = {}) => act('Send Anna a picture of the label list', 'Ben', "Yeah, I'll do it immediately now.", '01:02', { state: 'done', weight: 'small', due_date: '2026-12-10', ...over });
    it('is no task when it was small and the words say it is done there and then', () => { expect(one(shot()).json.actions).toEqual([]); });
    it('stays a task when the words put it after something', () => {
        for (const [quote, at] of [["I'll do it immediately after the call", '01:15'], ["I'll send it right after this one", '01:20'], ['I will do it right now as soon as we hang up', '01:25'], ["I'll do it immediately following the call", '01:30']]) {
            expect(one(shot({ quote, source_timecodes: [at] })).json.actions, quote).toHaveLength(1);
        }
    });
    it('stays a task with a later day, without those words, or when it matters', () => {
        expect(one(shot({ due_date: '2026-12-12' })).json.actions).toHaveLength(1);
        expect(one(shot({ weight: 'main' })).json.actions).toHaveLength(1);
        expect(one(shot({ quote: "I can't do it immediately" })).json.actions).toHaveLength(1);
    });
});

describe('a period is never turned into a day', () => {
    const due = (quote: string, at: string, day: string) => one(act('Do the invented thing', 'Cara', quote, at, { due_date: day })).json.actions[0].due_date;
    it('keeps no day for a quarter, nor for the first or last of a month nobody named', () => {
        expect(due('in Q4 we will take part in the garden fair', '03:20', '2026-12-31')).toBe('TBC');
        expect(due('make that selection and make a bigger analysis', '05:00', '2027-04-01')).toBe('TBC');
        expect(one(act('Write the first draft', 'Cara', 'make that selection and make a bigger analysis', '05:00', { due_date: '2027-04-01' })).json.actions[0].due_date).toBe('TBC');
    });
    it('is not fixed by "at the end of today"', () => {
        expect(due('So at the end of today we agree, I guess in January', '05:00', '2027-01-31')).toBe('TBC');
    });
    it('keeps a day the words give', () => {
        expect(due('We are ready by the end of February with the hedge model', '06:40', '2027-02-28')).toBe('2027-02-28');
        expect(due('make that selection and make a bigger analysis', '05:00', '2027-04-07')).toBe('2027-04-07');
    });
});

describe('the lines under Check these', () => {
    it('finds three words that name the owner, though the sentence runs on', () => {
        const s = one(act('Study the north bed', 'Dora', 'Dora will do', '08:22'));
        expect(s.unproven).toEqual([]);
    });
    it('does not take three words that name nobody', () => {
        expect(one(act('Study the north bed', 'Ben', 'Dora will do', '08:22')).unproven).toHaveLength(1);
    });
    it('never takes a department in capitals for the person who promised', () => {
        const s = one(act('Agree a follow-up with the grower', 'Ben', 'I am talking to the grower because otherwise HQS will close the ticket', '10:00'));
        expect([s.ownerOpen, s.json.actions[0].owner]).toEqual([[], 'Ben']);
    });
});

describe('a risk on the short page', () => {
    const talk = [{ at: 60, speaker: 'Anna', text: 'The hedge may die in frost, so we cover it with fleece in November.' }];
    const open = (mitigation: string) => {
        const x: LevelsInput = {
            input: { rows: [{ id: 'R1', kind: 'risk', text: 'The hedge may die in frost', at: '1:00' }], later: [], agenda: [], header: { attendees: [], apologies: [], documents: [] }, checks: '', shape: '', reader: [] },
            source: { actionIds: [], unsure: [], briefParts: [], mitigations: { R1: mitigation } }, actions: [], lines: talk as never, day: '2026-12-10',
        };
        const r = buildLevels(x, null);
        return r.ok ? r.value.brief.sections.open.map((l) => l.text) : [];
    };
    it('says what is done about it, in its own line, when that was said', () => {
        expect(open('Cover it with fleece in November')).toEqual(['The hedge may die in frost. Mitigation: Cover it with fleece in November']);
    });
    it('adds nothing that was not said', () => { expect(open('Buy a heated greenhouse for the roses')).toEqual(['The hedge may die in frost']); });
});

describe('a reply with an empty object first', () => {
    it('is read from the one that holds something', () => {
        expect(decodeWholeJson('{}\n\n{"topics":[1]}')).toEqual({ value: { topics: [1] } });
        expect(decodeWholeJson('{"topics":[]} trailing')).toEqual({ value: { topics: [] } });
        expect(decodeWholeJson('{}')).toEqual({ value: {} });
    });
});
