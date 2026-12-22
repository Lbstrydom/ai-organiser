// @vitest-environment happy-dom
import { vi } from 'vitest';

vi.mock('obsidian', async () => {
    const actual = await vi.importActual('./mocks/obsidian');
    return { ...actual, Notice: class { /* silent */ } };
});

import { MinutesService, type WholeMinutesRequest } from '../src/services/minutesService';
import { applyCheck, decodeCheck, firstReadingRows, type CheckReply } from '../src/services/minutes/secondCheck';
import { settleEvidence, type SettledMinutes } from '../src/services/minutes/minutesEvidence';
import { App } from './mocks/obsidian';

const LINES = [
    { at: 10, speaker: 'Anna', text: 'The hedge will be planted in spring, that is agreed.' },
    { at: 100, speaker: 'Ben', text: "I'll order the hedge plants from the nursery." },
    { at: 200, speaker: 'Anna', text: 'Carla can you get a price for the new fence by Friday?' },
    { at: 300, speaker: 'Ben', text: 'Somebody has to book the village hall for the open day.' },
    { at: 400, speaker: 'Anna', text: 'We still do not know who pays for the water supply.' },
    { at: 500, speaker: 'Ben', text: 'Dana will paint the old shed door.' },
    { at: 900, speaker: 'Anna', text: 'The plants cost 450 euros from the nursery.' },
];
const OPTS = { participants: ['Anna', 'Ben'], confirmedSpeakers: new Set(['Anna', 'Ben']), day: '2026-03-04' };
const FIRST = {
    metadata: {}, participants: [], agenda: [], risks: [], notable_points: [], deferred_items: [],
    decisions: [{ text: 'The hedge is planted in spring', quote: 'The hedge will be planted in spring', source_timecodes: ['0:10'], state: 'agreed' }],
    actions: [{ text: 'Order the hedge plants', owner: 'Ben', quote: "I'll order the hedge plants", source_timecodes: ['1:40'], state: 'agreed' }],
    open_questions: [],
};
const first = (): SettledMinutes => settleEvidence(FIRST, LINES, OPTS);
const run = (reply: Partial<CheckReply>): SettledMinutes => applyCheck(first(), { fix: [], missed: [], ...reply }, LINES, OPTS);
const missed = (over: Partial<CheckReply['missed'][number]>): CheckReply['missed'][number] =>
    ({ kind: 'action', text: 'Book the village hall for the open day', owner: '', due: '', quote: 'book the village hall for the open day', at: '5:00', ...over });
const fix = (over: Partial<CheckReply['fix'][number]>): CheckReply['fix'][number] =>
    ({ id: 'A1', text: '', owner: '', due: '', quote: "I'll order the hedge plants from the nursery", at: '1:40', ...over });

describe('what the check says was missed', () => {
    it('is added with its owner and time, and the first reading is left as it was', () => {
        const before = first();
        const after = applyCheck(before, { fix: [], missed: [missed({})] }, LINES, OPTS);
        expect(after.json.actions.map((a) => [a.id, a.text, a.owner])).toEqual([['A1', 'Order the hedge plants', 'Ben'], ['A2', 'Book the village hall for the open day', 'TBC']]);
        expect(after.evidence.A2).toMatchObject({ at: '05:00' });
        expect(after.checked).toBe(true);
        expect(before.json.actions).toHaveLength(1);
        expect(before.checked).toBeUndefined();
    });
    it.each([
        ['words nobody said', { quote: 'we promised to build a swimming pool' }],
        ['a number nobody said there', { text: 'Book the village hall for 80 people' }],
        ['a day where no time was said', { due: '2026-03-06' }],
        ['a matter the reading has already', { text: 'Order the hedge plants', quote: "I'll order the hedge plants", at: '1:40' }],
    ])('is left out with %s', (_why, over) => {
        expect(run({ missed: [missed(over)] }).json.actions).toHaveLength(1);
    });
    it('keeps a day whose words speak of it, and adds a question and a decision under the next id', () => {
        const after = run({ missed: [
            missed({ text: 'Get a price for the new fence', owner: 'Carla', due: '2026-03-06', quote: 'get a price for the new fence by Friday', at: '3:20' }),
            missed({ kind: 'question', text: 'Who pays for the water supply', quote: 'who pays for the water supply', at: '6:40' }),
            missed({ kind: 'decision', text: 'Dana paints the old shed door', quote: 'Dana will paint the old shed door', at: '8:20' }),
        ] });
        expect(after.json.actions[1]).toMatchObject({ id: 'A2', due_date: '2026-03-06', owner: 'Carla' });
        expect(after.apart.open).toEqual([{ text: 'Who pays for the water supply', at: '06:40' }]);
        expect(after.json.decisions.map((d) => d.id)).toEqual(['D1', 'D2']);
        expect(after.decisionTimes.D2).toBe('08:20');
    });
});

describe('a fix', () => {
    it.each([
        ['an unknown id', fix({ id: 'A9', text: 'Order the hedge plants from the nursery' })],
        ['a quote nobody said', fix({ text: 'Order the hedge plants from the nursery', quote: 'order them all from the city market' })],
        ['another matter', fix({ text: 'Repaint the club house walls' })],
        ['a number nobody said there', fix({ text: 'Order 70 hedge plants' })],
        ['a new owner over the old own promise', fix({ owner: 'Carla', quote: 'can you get a price for the new fence', at: '3:20' })],
        ['a day where no time was said', fix({ due: '2026-03-09' })],
    ])('with %s changes nothing', (_why, f) => {
        const after = run({ fix: [f] });
        expect(after.json.actions).toEqual(first().json.actions);
        expect(after.evidence).toEqual(first().evidence);
    });
    it('changes the words of a decision and of an action within the same matter', () => {
        const after = run({ fix: [
            fix({ text: 'Order the hedge plants from the nursery' }),
            fix({ id: 'D1', text: 'The hedge is planted in the spring of next year', quote: 'The hedge will be planted in spring', at: '0:10' }),
        ] });
        expect(after.json.actions[0].text).toBe('Order the hedge plants from the nursery');
        expect(after.json.decisions[0].text).toBe('The hedge is planted in the spring of next year');
    });
    it('is taken once for one id, and never for a line the person added', () => {
        const twice = run({ fix: [fix({ text: 'Order the hedge plants from the nursery' }), fix({ text: 'Order the nursery hedge plants now' })] });
        expect(twice.json.actions[0].text).toBe('Order the hedge plants from the nursery');
        const added = applyCheck({ ...first(), added: { A1: '' } }, { fix: [fix({ text: 'Order the hedge plants from the nursery' })], missed: [] }, LINES, OPTS);
        expect(added.json.actions[0].text).toBe('Order the hedge plants');
    });
});

describe('the reply', () => {
    it('is usable with either list; anything else is not', () => {
        expect(decodeCheck({ missed: [{ kind: 'idea', text: 'x' }, { kind: 'action', text: 'y' }] })?.missed.map((m) => m.text)).toEqual(['y']);
        expect(decodeCheck({ actions: [] })).toBeNull();
        expect(firstReadingRows(first())).toContain('A1 | Ben |  | Order the hedge plants');
    });
});

describe('in the minutes service', () => {
    const TEXT = LINES.map((l) => `[0${Math.floor(l.at / 60)}:${String(l.at % 60).padStart(2, '0')}] ${l.speaker}: ${l.text}`).join('\n');
    const REPLY = JSON.stringify({ fix: [], missed: [missed({})] });
    const run = async (check: () => { success: boolean; content?: string; error?: string }, over: Partial<WholeMinutesRequest> = {}, allowed?: () => boolean, labels: string[] = []) => {
        const kept: SettledMinutes[] = [];
        let failures = 0;
        const plugin = {
            app: new App(), busyStatusBarEl: null, t: { minutes: {}, settings: {}, messages: { aiProcessing: '', minutesValidationWarnings: '{count}' } },
            settings: { serviceType: 'cloud', cloudServiceType: 'azure-claude', cloudModel: 'claude-sonnet-5-5', summaryLanguage: '', minutesStyle: 'standard' },
            llmService: { summarizeText: async (_p: string, o: any) => { labels.push(o.label); return o.label === 'minutes-check' ? check() : { success: true, content: JSON.stringify(FIRST) }; } },
        } as any;
        const result = await new MinutesService(plugin).generateMinutesContent({
            metadata: { title: 'Garden', date: '2026-03-04', startTime: '', endTime: '', timezone: '', meetingContext: 'internal', outputAudience: 'internal', confidentialityLevel: 'internal', chair: '', location: '', agenda: [], dualOutput: false, obsidianTasksFormat: false, minuteTaker: '' },
            participantsRaw: 'Anna\nBen', transcript: TEXT, outputFolder: '',
        }, { notify: () => undefined, ...(allowed ? { allowed: async () => (allowed() ? { ok: true as const, value: undefined } : { ok: false as const, error: 'consent' }) } : {}), whole: {
            lines: LINES, meaning: true, thinking: 'low', levels: true, onCheckFailed: () => { failures++; },
            record: { take: async () => null, keep: async (_i, s) => { kept.push(s); } }, ...over,
        } });
        return { labels, kept, failures, settled: result.settled! };
    };

    it('asks whether it may send before each call, and sends nothing once it may not', async () => {
        let asked = 0;
        const reply = () => ({ success: true, content: REPLY });
        const both = await run(reply, {}, () => { asked++; return true; });
        expect([asked, both.labels]).toEqual([2, ['minutes-whole', 'minutes-check']]);
        let first = true;
        const once: string[] = [];
        await expect(run(reply, {}, () => { const now = first; first = false; return now; }, once)).rejects.toThrow('consent');
        expect(once).toEqual(['minutes-whole']);
        const none: string[] = [];
        await expect(run(reply, {}, () => false, none)).rejects.toThrow('consent');
        expect(none).toEqual([]);
    });
    it('asks once more after the reading and keeps both, the checked one last', async () => {
        const r = await run(() => ({ success: true, content: REPLY }));
        expect(r.labels).toEqual(['minutes-whole', 'minutes-check']);
        expect(r.settled.json.actions).toHaveLength(2);
        expect(r.kept.map((k) => k.checked === true)).toEqual([false, true]);
        expect(r.failures).toBe(0);
    });
    it('a failed check leaves the first reading, says so once, and keeps it unchecked', async () => {
        const r = await run(() => ({ success: false, error: 'API error: 500' }));
        expect(r.settled.json.actions).toHaveLength(1);
        expect(r.failures).toBe(1);
        expect(r.kept.map((k) => k.checked === true)).toEqual([false]);
    });
    it('a reading on file is only checked, and a checked one is not asked about again', async () => {
        const reply = () => ({ success: true, content: REPLY });
        const unchecked = await run(reply, { record: { take: async () => first(), keep: async () => undefined } });
        expect(unchecked.labels).toEqual(['minutes-check']);
        const checked = await run(reply, { record: { take: async () => ({ ...first(), checked: true }), keep: async () => undefined } });
        expect(checked.labels).toEqual([]);
    });
    it('without the levels layout nothing more is asked', async () => {
        const r = await run(() => ({ success: true, content: REPLY }), { levels: undefined });
        expect(r.labels).toEqual(['minutes-whole']);
    });
});

describe('what a real meeting showed', () => {
    it('keeps the old words where a new wording speaks of the check itself, and still takes the day', () => {
        const after = run({ fix: [fix({ text: 'Order the hedge plants. The first reading names Ben, which matches.' })] });
        expect(after.json.actions[0].text).toBe('Order the hedge plants');
    });
    it('empties the "not agreed" row of a task somebody took on after all', () => {
        const before = first();
        before.apart.proposed = [{ text: 'Book the village hall for the open day' }, { text: 'Build a pond' }] as SettledMinutes['apart']['proposed'];
        const after = applyCheck(before, { fix: [], missed: [missed({})] }, LINES, OPTS);
        // Emptied, not removed: the rows after it are named by their place
        expect(after.apart.proposed.map((p) => p.text)).toEqual(['', 'Build a pond']);
    });
});

describe('a missed question', () => {
    it('is left out where nobody said the words quoted for it', () => {
        expect(run({ missed: [missed({ kind: 'question', text: 'Who pays for the water supply', quote: 'the council will fund a swimming pool', at: '6:40' })] }).apart.open).toEqual([]);
    });
});
