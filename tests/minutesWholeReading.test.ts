// @vitest-environment happy-dom
import { vi } from 'vitest';

vi.mock('obsidian', async () => {
    const actual = await vi.importActual('./mocks/obsidian');
    return { ...actual, Notice: class { /* silent */ } };
});

import { cautiousTokens, decodeMinutes, decodeWholeJson, fitsWhole, modelRoom, readWhole, type WholeCall, type WholeReading } from '../src/services/minutes/wholeReading';
import { MinutesService, type MinutesGenerationInput, type WholeMinutesRequest } from '../src/services/minutesService';
import { getStyleSystemPrompt, meetingCalendar } from '../src/services/prompts/minutesPrompts';
import { logger } from '../src/utils/logger';
import { rejoinEvidence } from '../src/services/minutes/minutesEvidence';
import { briefInputOf, codeOnlyBrief } from '../src/services/meetingPipeline/execBrief';
import { leanMinutes } from '../src/services/meetingPipeline/leanMinutes';
import { PROVIDER_LIMITS } from '../src/services/tokenLimits';
import { App } from './mocks/obsidian';

const MODEL = { windowTokens: 200_000, maxOutputTokens: 64_000 };

describe('thinking first', () => {
    const good = JSON.stringify({ a: 1 });
    const run = async (answers: Array<Awaited<ReturnType<WholeCall>> | Error>, over: Partial<WholeReading<Record<string, unknown>>> = {}) => {
        const asked: Array<{ maxTokens: number; think: boolean; low: boolean; timeoutMs: number }> = [];
        const call: WholeCall = (_p, o) => {
            asked.push({ maxTokens: o.maxTokens, think: o.enableThinking === true, low: o.disableThinking === true, timeoutMs: o.timeoutMs });
            const a = answers[asked.length - 1];
            return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
        };
        const result = await readWhole({ system: 'sys', user: 'usr', transcriptChars: 1_000, model: MODEL, call, decode: decodeWholeJson, thinking: 'adaptive', label: 'test', budgetMs: 10_000, ...over });
        return { result, asked };
    };

    it('gets extra room and half the time, and is asked once when it works', async () => {
        const { result, asked } = await run([{ success: true, content: good }]);
        expect(result).toEqual({ ok: true, value: { a: 1 } });
        expect(asked).toHaveLength(1);
        expect(asked[0]).toMatchObject({ maxTokens: 32_384, think: true, low: false });
        expect(asked[0].timeoutMs).toBeLessThanOrEqual(5_000);
    });

    it.each([
        ['a gateway that gave up', { success: false, error: 'API error: 500' }],
        ['an answer cut off', { success: true, content: '{"a":', truncated: true }],
        ['an unreadable answer', { success: true, content: 'sorry' }],
        ['a thrown error', new Error('net::ERR')],
    ])('%s: the meeting is read without thinking, as before', async (_name, first) => {
        const { result, asked } = await run([first, { success: true, content: good }]);
        expect(result).toEqual({ ok: true, value: { a: 1 } });
        expect(asked.map((a) => [a.maxTokens, a.think, a.low])).toEqual([[32_384, true, false], [16_384, false, true]]);
    });

    it('runs out of its half of the time, and the other half is used', async () => {
        vi.useFakeTimers();
        try {
            let n = 0;
            const call: WholeCall = () => (n++ === 0 ? new Promise(() => undefined) : Promise.resolve({ success: true, content: good }));
            const p = run([], { call, budgetMs: 10_000 });
            await vi.advanceTimersByTimeAsync(4_999);
            expect(n).toBe(1);
            await vi.advanceTimersByTimeAsync(2);
            expect((await p).result).toEqual({ ok: true, value: { a: 1 } });
            expect(n).toBe(2);
        } finally { vi.useRealTimers(); }
    });

    it('a model with little room still gets its try, and a cancel ends it all', async () => {
        const small = await run([{ success: true, content: good }], { model: { windowTokens: 200_000, maxOutputTokens: 16_384 } });
        expect(small.asked[0].maxTokens).toBe(16_384);
        const stop = new AbortController();
        const call: WholeCall = () => { stop.abort(); return Promise.reject(new Error('aborted')); };
        expect((await run([], { call, signal: stop.signal })).result).toEqual({ ok: false, error: 'cancelled' });
    });
});

describe('does it fit', () => {
    const fits = (chars: number, model = MODEL, system = '') => fitsWhole({ system, user: 'a'.repeat(chars), transcriptChars: chars }, model);

    it('room follows the length, within its limits', () => {
        expect(fits(1_000)).toEqual({ first: 16_384, second: 32_768 });
        expect(fits(85_000)).toEqual({ first: 25_000, second: 49_152 });
        expect(fits(350_000)).toBeNull();
        expect(fits(250_000, { windowTokens: 1_000_000, maxOutputTokens: 64_000 })).toEqual({ first: 49_152 });
        expect(fits(1_000, { windowTokens: 200_000, maxOutputTokens: 20_000 })).toEqual({ first: 16_384, second: 20_000 });
        expect(fits(1_000, { windowTokens: 200_000, maxOutputTokens: 16_000 })).toBeNull();
    });

    it('every part of the request counts, to the token', () => {
        const need = 500 + 100 + 16_384 + 2_000;
        const at = (windowTokens: number) => fitsWhole({ system: 'a'.repeat(200), user: 'a'.repeat(1_000), transcriptChars: 1_000 }, { windowTokens, maxOutputTokens: 64_000 });
        expect(at(need)).toEqual({ first: 16_384 });
        expect(at(need + 16_384)).toEqual({ first: 16_384, second: 32_768 });
        expect(at(need + 10_000)).toEqual({ first: 16_384, second: 26_384 });
        expect(at(need + 1_000)).toEqual({ first: 16_384 });
        expect(at(need - 1)).toBeNull();
    });

    it('a transcript past the limit is not tried, whatever the model', () => {
        const huge = { windowTokens: 9_000_000, maxOutputTokens: 64_000 };
        expect(fits(400_000, huge)).not.toBeNull();
        expect(fits(400_001, huge)).toBeNull();
    });

    it('other scripts and signs count in full', () => {
        expect(cautiousTokens('abcd')).toBe(2);
        expect(cautiousTokens('会議です')).toBe(4);
        expect(cautiousTokens('[00:12]')).toBe(5);
    });

    it('only models the plugin has a size for take part', () => {
        for (const p of Object.keys(PROVIDER_LIMITS).filter((k) => k !== 'local')) expect(modelRoom(p, 'my-own-deployment'), p).not.toBeNull();
        expect(modelRoom('local', 'x')).toBeNull();
        expect(modelRoom('something-new', 'x')).toBeNull();
        expect(modelRoom('constructor', 'x')).toBeNull();
        expect(modelRoom('azure-claude', 'claude-sonnet-5-5')?.windowTokens).toBe(1_000_000);
        expect(modelRoom('azure-claude', 'my-own-deployment')?.windowTokens).toBe(200_000);
        expect(modelRoom('openai', 'gpt-4o')?.maxOutputTokens).toBe(16_384);
    });
});

describe('reading an answer', () => {
    it('a closed object, with text around it and small faults', () => {
        expect(decodeWholeJson('```json\n{"a": "} \\" {", "b": [1,],}\n```')).toEqual({ value: { a: '} " {', b: [1] } });
    });
    it('never closes one that was cut off', () => {
        for (const s of ['{"a": [1, {"b": 2}', '{"a": "text', '{"actions": [{"text": "x"}, {"te']) expect(decodeWholeJson(s)).toBe('cut-off');
        expect(decodeWholeJson('no object here')).toBe('unreadable');
        expect(decodeWholeJson('{what is this}')).toBe('unreadable');
    });
    it('needs the three lists', () => {
        expect(decodeMinutes('{"actions":[],"decisions":[],"notable_points":[]}')).toHaveProperty('value');
        expect(decodeMinutes('{"actions":[],"decisions":[]}')).toBe('unreadable');
        expect(decodeMinutes('{"actions":{},"decisions":[],"notable_points":[]}')).toBe('unreadable');
    });
});

describe('the call', () => {
    const run = (call: WholeCall, over: Partial<WholeReading<unknown>> = {}) => readWhole<unknown>({
        system: 'sys', user: 'usr', transcriptChars: 1_000, model: MODEL, call, decode: decodeWholeJson, thinking: 'low', label: 'test', budgetMs: 10_000, ...over,
    });

    it('once, with its options', async () => {
        const call = vi.fn<WholeCall>(async () => ({ success: true, content: '{"a":1}' }));
        expect(await run(call)).toEqual({ ok: true, value: { a: 1 } });
        expect(call).toHaveBeenCalledTimes(1);
        expect(call.mock.calls[0][0]).toBe('usr');
        expect(call.mock.calls[0][1]).toMatchObject({ maxTokens: 16_384, stablePrefix: 'sys', label: 'test', disableThinking: true });
        expect(call.mock.calls[0][1]).not.toHaveProperty('enableThinking');
        await run(call, { thinking: 'adaptive' });
        expect(call.mock.calls[1][1]).toMatchObject({ enableThinking: true });
        expect(call.mock.calls[1][1]).not.toHaveProperty('disableThinking');
    });

    it.each([
        ['the flag', { success: true, content: '{"a":1}', truncated: true }], ['the flag on an empty answer', { success: false, truncated: true }], ['an object that never closes', { success: true, content: '{"a":[1' }],
    ])('cut off (%s): once more with double room, then no more', async (_n, reply) => {
        const good = vi.fn<WholeCall>().mockResolvedValueOnce(reply).mockResolvedValueOnce({ success: true, content: '{"a":2}' });
        expect(await run(good)).toEqual({ ok: true, value: { a: 2 } });
        expect(good.mock.calls.map((c) => c[1].maxTokens)).toEqual([16_384, 32_768]);
        const bad = vi.fn<WholeCall>(async () => reply);
        expect(await run(bad)).toEqual({ ok: false, error: 'cut-off' });
        expect(bad).toHaveBeenCalledTimes(2);
    });

    it('unreadable, refused and thrown are failures without another try', async () => {
        for (const [call, error] of [
            [async () => ({ success: true, content: 'sorry' }), 'unreadable'], [async () => ({ success: false, error: '500' }), 'provider'], [async () => { throw new Error('x'); }, 'provider'],
        ] as Array<[WholeCall, string]>) {
            const spy = vi.fn(call);
            expect(await run(spy)).toEqual({ ok: false, error });
            expect(spy).toHaveBeenCalledTimes(1);
        }
        expect(await run(async () => ({ success: true, content: 'x' }), { decode: () => { throw new Error('x'); } })).toEqual({ ok: false, error: 'unreadable' });
    });

    it('a failure is logged by its kind, never with the words of the provider or the answer', async () => {
        const log = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
        try {
            await run(async () => { throw new TypeError('status 429: the hedge is secret'); });
            await run(async () => ({ success: false, error: 'HTTP 503 the hedge is secret' }));
            await run(async () => ({ success: true, content: 'the hedge is secret' }));
            await run(async () => ({ success: true, content: '{}' }), { decode: () => { throw new SyntaxError('the hedge is secret'); } });
            const said = log.mock.calls.map((c) => c.join(' ')).join('\n');
            expect(said).not.toContain('secret');
            for (const part of ['provider, room 16384, TypeError 429', 'provider, room 16384, error 503', 'unreadable, room 16384, 19 characters', 'unreadable, room 16384, SyntaxError']) expect(said).toContain(part);
        } finally { log.mockRestore(); }
    });

    it('one end time for both tries, kept even when the call does not listen', async () => {
        vi.useFakeTimers();
        try {
            const seen: number[] = [];
            let aborted = false;
            const call: WholeCall = (_p, o) => {
                seen.push(o.timeoutMs);
                o.signal.addEventListener('abort', () => { aborted = true; });
                return seen.length === 1 ? new Promise((r) => { setTimeout(() => r({ success: true, truncated: true, content: '{' }), 6_000); }) : new Promise(() => undefined);
            };
            const p = run(call);
            await vi.advanceTimersByTimeAsync(9_999);
            expect(seen).toEqual([10_000, 4_000]);
            await vi.advanceTimersByTimeAsync(2);
            expect(await p).toEqual({ ok: false, error: 'timeout' });
            expect(aborted).toBe(true);
        } finally { vi.useRealTimers(); }
    });

    it('a cancel is not a failure: before, during and as the answer arrives', async () => {
        const call = vi.fn<WholeCall>(async () => ({ success: true, content: '{"a":1}' }));
        expect(await run(call, { signal: AbortSignal.abort() })).toEqual({ ok: false, error: 'cancelled' });
        expect(call).not.toHaveBeenCalled();
        const during = new AbortController();
        const p = run(() => new Promise(() => undefined), { signal: during.signal });
        during.abort();
        expect(await p).toEqual({ ok: false, error: 'cancelled' });
        const late = new AbortController();
        expect(await run(async () => { late.abort(); return { success: true, content: '{"a":1}' }; }, { signal: late.signal })).toEqual({ ok: false, error: 'cancelled' });
    });
});

describe('the prompt', () => {
    const prompt = (over: Record<string, unknown> = {}) => getStyleSystemPrompt({ minutesStyle: 'detailed', outputLanguage: 'English', ...over });
    const schema = (p: string): Record<string, unknown> => {
        const from = p.indexOf('{\n', p.indexOf('<<< OUTPUT SCHEMA >>>'));
        return JSON.parse(p.slice(from, p.indexOf('\n}', from) + 2).replace('true | false | null', 'null'));
    };

    it('without evidence it has none of this', () => {
        expect(prompt()).not.toMatch(/WHOLE MEETING|"quote"|"serves"|understanding/);
        expect(prompt({ meaning: true })).toBe(prompt());
        expect(prompt()).not.toMatch(/most senior|approximate/);
        expect(prompt()).toMatch(/Never pick a likely person/);
        expect(prompt()).toMatch(/Never guess a date/);
        expect(prompt()).toMatch(/Maximum 15 rows/);
    });

    it.each(['smart-brevity', 'standard', 'detailed'])('%s with evidence: no senior person, no limit on actions, the words asked for', (minutesStyle) => {
        const p = prompt({ minutesStyle, evidence: true });
        expect(p).not.toMatch(/most senior operational|Maximum 1[05] rows|Cap decisions at|explicitly assigned actions/);
        expect(p).toMatch(/Never choose an owner by seniority/);
        expect(p).toMatch(/also when they are not in the meeting/);
        expect(p).toMatch(/never add a surname from a dictionary/);
        expect(p).toMatch(/<<< DEADLINE INFERENCE >>>/);
        expect(p).not.toMatch(/"serves"|understanding/);
        const s = schema(p) as { actions: object[]; decisions: object[] };
        expect(Object.keys(s.actions[0])).toEqual(expect.arrayContaining(['source_timecodes', 'quote', 'said_by', 'state']));
        expect(Object.keys(s.decisions[0])).toEqual(expect.arrayContaining(['source_timecodes', 'quote', 'said_by', 'state']));
        expect(p).toMatch(/state "unowned"/);
        expect(p).toMatch(/copied whole, with its hour when it has one/);
        expect(p).toMatch(/only a short answer \("I will\."\): copy that whole sentence and give its own time/);
        expect(p).toMatch(/No calendar below the transcript: .*never guess a date/);
        expect(p.match(/TBC only when no time was said[^\n.]*/g)).toEqual(['TBC only when no time was said, or when it cannot be put on a day (then its words are in text)']);
        expect(p).not.toMatch(/add to open_questions|includes anything marked TBC|Confirm resolution wording/);
        expect(Object.keys((s as unknown as { open_questions: object[] }).open_questions[0])).toEqual(expect.arrayContaining(['quote', 'source_timecodes']));
    });

    it('a calendar names the weekday of the meeting and of five weeks after it', () => {
        const c = meetingCalendar('2026-12-31');
        expect(c).toContain('The meeting was on Thursday 2026-12-31.\nThis week ends on Friday 2027-01-01. Next week is Monday 2027-01-04 to Friday 2027-01-08.\nThis month ends');
        // At the weekend there is no "this week" left.
        expect(meetingCalendar('2027-01-02')).not.toContain('This week');
        expect(c.endsWith('Thursday 2027-02-04')).toBe(true);
        expect(meetingCalendar('2028-02-29')).toContain('Tuesday 2028-02-29');
        expect(meetingCalendar('2026-01-01')).toContain('This month ends on Saturday 2026-01-31, next month on Saturday 2026-02-28, this quarter on Tuesday 2026-03-31, next quarter on Tuesday 2026-06-30.');
        expect(c).toContain('This month ends on Thursday 2026-12-31, next month on Sunday 2027-01-31, this quarter on Thursday 2026-12-31, next quarter on Wednesday 2027-03-31.');
        for (const none of ['', 'soon', '2026-13-45', '2026-02-30', '2027-02-29']) expect(meetingCalendar(none)).toBe('');
    });

    it('with meaning: understanding first, actions last, everything else still there', () => {
        for (const useGTD of [false, true]) {
            const s = schema(prompt({ evidence: true, meaning: true, useGTD })) as { actions: object[] };
            const keys = Object.keys(s);
            expect(keys[0]).toBe('understanding');
            expect(keys[keys.length - 1]).toBe('actions');
            expect(keys).toEqual(expect.arrayContaining(Object.keys(schema(prompt({ useGTD })))));
            expect(Object.keys(s.actions[0])).toEqual(expect.arrayContaining(['serves', 'result', 'weight']));
        }
    });
});

describe('the minutes service', () => {
    const LINES = Array.from({ length: 2_400 }, (_, i) => ({ at: i * 2, speaker: i % 2 ? 'Anna' : 'Ben', text: `Invented sentence number ${i} about the garden and the hedge.` }));
    LINES[2_000] = { at: 4_000, speaker: 'Ben', text: "I'll order the hedge plants from the nursery." };
    const clock = (s: number) => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    const TEXT = LINES.map((l) => `[${clock(l.at)}] ${l.speaker}: ${l.text}`).join('\n');
    const rest = { metadata: { title: 'Garden' }, participants: [{ name: 'Ben' }], agenda: [], risks: [], notable_points: [], open_questions: [], deferred_items: [] };
    const WHOLE = JSON.stringify({
        understanding: { purpose: 'Plan the garden', subjects: [{ id: 'S1', title: 'Hedge' }] }, ...rest,
        decisions: [{ text: 'A hedge it is', quote: 'sentence number 10 about the garden', source_timecodes: ['0:00:20'], state: 'agreed' }],
        actions: [
            { text: 'Share the photos', owner: 'Anna', weight: 'small', serves: '', state: 'agreed' },
            { text: 'Order the hedge plants', owner: 'Ben', due_date: '2026-03-20', quote: "I'll order the hedge plants", source_timecodes: ['0:10'], state: 'agreed', serves: 'S1', result: 'Plants', weight: 'main' },
            { text: 'Build a pond', owner: 'TBC', state: 'proposed' },
            { text: 'Call the neighbour', owner: 'Anna', quote: 'words nobody ever said here', source_timecodes: ['0:20'], state: 'agreed' },
        ],
    });
    const PART = JSON.stringify({ ...rest, decisions: [], actions: [{ id: 'A1', text: 'From the parts', owner: 'Ben', due_date: 'TBC', confidence: 'high' }] });

    function make(answer: (prompt: string, o: any, n: number) => any, settings: Record<string, unknown> = {}) {
        const calls: Array<{ prompt: string; options: any }> = [];
        const plugin = {
            app: new App(), busyStatusBarEl: null, t: { minutes: {}, settings: {}, messages: { aiProcessing: '', minutesValidationWarnings: '{count}' } },
            settings: { serviceType: 'cloud', cloudServiceType: 'azure-claude', cloudModel: 'claude-sonnet-5-5', summaryLanguage: '', minutesStyle: 'standard', ...settings },
            llmService: { summarizeText: async (prompt: string, options: any) => { calls.push({ prompt, options }); return answer(prompt, options, calls.length); } },
        } as any;
        return { calls, service: new MinutesService(plugin) };
    }
    const input = (over: Partial<MinutesGenerationInput> = {}): MinutesGenerationInput => ({
        metadata: { title: 'Garden', date: '2026-03-04', startTime: '', endTime: '', timezone: '', meetingContext: 'internal', outputAudience: 'internal', confidentialityLevel: 'internal', chair: '', location: '', agenda: [], dualOutput: false, obsidianTasksFormat: false, minuteTaker: '' },
        participantsRaw: 'Anna\nBen', transcript: TEXT, outputFolder: '', ...over,
    });
    const whole = (over: Partial<WholeMinutesRequest> = {}): WholeMinutesRequest => ({ lines: LINES, confirmedSpeakers: new Set(['Anna', 'Ben']), meaning: true, thinking: 'low', ...over });
    const hooks = (w?: WholeMinutesRequest) => ({ notify: () => undefined, ...(w ? { whole: w } : {}) });
    const reading = (o: any): boolean => o.label === 'minutes-whole';

    it('never shows a note the model wrote about its own instructions, whatever the kind of line', async () => {
        const reply = JSON.stringify({
            ...rest, understanding: { purpose: 'Plan the garden', subjects: [] },
            decisions: [{ text: 'A hedge it is (no agenda ref).', quote: 'sentence number 10 about the garden', source_timecodes: ['0:00:20'], state: 'agreed' }],
            actions: [{ text: 'Order the hedge plants (no agenda item ref)', owner: 'Ben', state: 'agreed' }],
            risks: [{ text: 'Frost may kill the plants [agenda_item_ref: null]', impact: 'Replanting; no agenda ref' }],
            open_questions: [{ text: 'Who waters it (confidence: low)?' }],
            notable_points: [{ text: 'Ben (the one with the van) helps (see agenda item 2) (no agenda items were cancelled) (check the figures in the transcript) (agenda_item_ref: A2).' }],
        });
        const { service } = make(() => ({ success: true, content: reply }));
        const made = (await service.generateMinutesContent(input(), hooks(whole()))).settled!.json;
        const all = JSON.stringify([made.decisions, made.actions, made.risks, made.open_questions, made.notable_points]);
        expect(all).not.toMatch(/no agenda (ref|item ref)|agenda_item_ref: null|confidence:/i);
        expect(made.decisions[0].text).toBe('A hedge it is.');
        expect(all).toContain('Ben (the one with the van) helps (see agenda item 2) (no agenda items were cancelled) (check the figures in the transcript) (agenda_item_ref: A2).');
    });

    describe('a later note keeps the item it is about (gate C5)', () => {
        const ITEMS = { D1: 'A hedge it is', Q1: 'Who waters the hedge', R1: 'Frost may kill the plants', R2: 'The nursery may close', O1: 'Build a pond' };
        const ABOUT = ['D1', 'Q1', 'R1', 'R2', 'O1', 'D9'];
        const notes = ABOUT.map((id, i) => ({ id: `n-${i}`, day: '2026-03-05', text: `Afterwards somebody settled matter ${id} with the gardener.` }));
        const answer = JSON.stringify({
            ...rest, understanding: {}, actions: [{ id: 'A1', text: ITEMS.O1, owner: 'TBC', state: 'proposed', quote: 'sentence number 40 about the garden' }],
            decisions: [{ id: 'D1', text: ITEMS.D1, quote: 'sentence number 10 about the garden', state: 'agreed' }],
            open_questions: [{ id: 'Q1', text: ITEMS.Q1, quote: 'sentence number 20 about the garden' }],
            risks: [{ id: 'R1', text: ITEMS.R1 }, { id: 'R2', text: ITEMS.R2 }],
            added: ABOUT.map((id) => ({ text: `Settled ${id}`, quote: `somebody settled matter ${id} with the gardener`, about: id === 'O1' ? 'A1' : id })),
        });
        const settle = async () => {
            const { service } = make(() => ({ success: true, content: answer }));
            return (await service.generateMinutesContent(input(), hooks(whole({ notes })))).settled!;
        };
        const aboutOf = (s: { noted?: Array<{ text: string; about?: string; aboutUnknown?: true }> }) => Object.fromEntries((s.noted ?? []).map((n) => [n.text.slice(8), n.aboutUnknown ? 'unknown' : n.about]));

        it('through the service: a decision, question, risk and idea keep it; only an id nothing has is unknown', async () => {
            expect(aboutOf(await settle())).toEqual({ D1: 'D1', Q1: 'Q1', R1: 'R1', R2: 'R2', O1: 'O1', D9: 'unknown' });
        });
        it('so each stands under its item, in the brief and in the classic minutes', async () => {
            const s = await settle();
            const brief = codeOnlyBrief(briefInputOf(s, { checks: '', shape: '', documents: [] }, [], []));
            if (!brief.ok) throw new Error(brief.error);
            const { decided, open, added } = brief.value.sections;
            const under = Object.fromEntries([...decided, ...open].map((l) => [l.text, l.under?.map((u) => u.text)]));
            expect(under).toEqual(Object.fromEntries(Object.entries(ITEMS).map(([id, text]) => [text, [`Settled ${id}`]])));
            expect(added.map((l) => l.text)).toEqual(['Settled D9']);
            const classic = leanMinutes(s, '').render(new Set());
            for (const id of ['D1', 'Q1', 'R1', 'R2'] as const) expect(classic).toMatch(new RegExp(`- ${ITEMS[id]}[^\\n]*\\n  - Added 5 Mar: Settled ${id}`));
        });
        it('a risk the check moved takes its note along; one it took out leaves the note about nothing here', async () => {
            const s = await settle();
            const swapped = rejoinEvidence({ ...s.json, risks: [s.json.risks[1], s.json.risks[0]] }, s);
            expect(aboutOf(swapped)).toMatchObject({ R1: 'R2', R2: 'R1', Q1: 'Q1', O1: 'O1' });
            const gone = rejoinEvidence({ ...s.json, risks: [s.json.risks[1]] }, s);
            expect(aboutOf(gone)).toMatchObject({ R1: 'unknown', R2: 'R1' });
        });
    });

    it('a long meeting is one call that holds its first, middle and last line', async () => {
        const { calls, service } = make(() => ({ success: true, content: WHOLE }));
        const r = await service.generateMinutesContent(input(), hooks(whole()));
        expect(TEXT.length).toBeGreaterThan(150_000);
        expect(calls).toHaveLength(1);
        for (const i of [0, 1_200, 2_399]) expect(calls[0].prompt).toContain(LINES[i].text);
        expect(r.json.actions.map((a) => [a.id, a.text, a.source_timecodes])).toEqual([['A1', 'Order the hedge plants', ['1:06:40']], ['A2', 'Call the neighbour', []]]);
        expect(r.settled?.json).toBe(r.json);
        expect(r.settled?.evidence.A1).toMatchObject({ ownerGround: 'promised', subject: 'S1', at: '1:06:40' });
        expect(r.settled?.unproven).toEqual(['A2']);
        expect(r.settled?.apart.small.map((s) => s.text)).toEqual(['Share the photos']);
        expect(r.settled?.apart.proposed.map((s) => s.text)).toEqual(['Build a pond']);
        expect(r.markdown).toContain('A hedge it is (00:20)');
        expect(r.markdown).not.toContain('Share the photos');
        expect(r.json.decisions[0].text).toBe('A hedge it is');
    });

    it('without the request the same meeting is read in parts', async () => {
        const { calls, service } = make(() => ({ success: true, content: PART }));
        const r = await service.generateMinutesContent(input(), hooks());
        expect(calls.length).toBeGreaterThan(2);
        expect(r.settled).toBeUndefined();
        expect(calls.every((c) => c.options.signal === undefined)).toBe(true);
    });

    it.each([
        ['cut off twice', () => ({ success: true, content: '{"actions": [', truncated: true }), 2], ['unreadable', () => ({ success: true, content: 'sorry' }), 1], ['refused', () => ({ success: false, error: '400' }), 1],
    ])('%s: today\'s way runs once and its result is used', async (_n, bad, tries) => {
        const { calls, service } = make((_p, o) => (reading(o) ? bad() : { success: true, content: PART }));
        const r = await service.generateMinutesContent(input(), hooks(whole()));
        expect(calls.filter((c) => reading(c.options))).toHaveLength(tries);
        expect(r.json.actions.map((a) => a.text)).toEqual(['From the parts']);
        expect(r.settled).toBeUndefined();
        const plain = make(() => ({ success: true, content: PART }));
        await plain.service.generateMinutesContent(input(), hooks());
        expect(calls.filter((c) => !reading(c.options)).map((c) => [c.prompt, c.options.stablePrefix, c.options.maxTokens])).toEqual(plain.calls.map((c) => [c.prompt, c.options.stablePrefix, c.options.maxTokens]));
    });

    it('a local model and an unknown provider are never asked to', async () => {
        for (const settings of [{ serviceType: 'local' }, { cloudServiceType: 'something-new' }]) {
            const { calls, service } = make(() => ({ success: true, content: PART }), settings);
            await service.generateMinutesContent(input(), hooks(whole()));
            expect(calls.some((c) => reading(c.options))).toBe(false);
        }
    });

    it('every time the one call reads has its hour; today\'s way gets the transcript as it is', async () => {
        const transcript = '[00:10] Ben: The hedge.\n[1:06:40] Ben: The fence.';
        const read = make((_p, o) => (reading(o) ? { success: false, error: '400' } : { success: true, content: PART }));
        await read.service.generateMinutesContent(input({ transcript }), hooks(whole()));
        expect(read.calls[0].prompt).toContain('[0:00:10] Ben: The hedge.\\n[1:06:40] Ben: The fence.');
        expect(read.calls.length).toBeGreaterThan(1);
        expect(read.calls.slice(1).every((c) => !c.prompt.includes('[0:00:10]'))).toBe(true);
        expect(read.calls.slice(1).some((c) => c.prompt.includes('[00:10] Ben: The hedge.'))).toBe(true);
    });

    it('a cancel stops it, also on the way back, and nothing more is asked', async () => {
        const a = new AbortController();
        const first = make(() => { a.abort(); return { success: true, content: WHOLE }; });
        await expect(first.service.generateMinutesContent(input(), hooks(whole({ signal: a.signal })))).rejects.toThrow(/cancelled/);
        expect(first.calls).toHaveLength(1);

        const b = new AbortController();
        const second = make((_p, o) => { if (reading(o)) return { success: false, error: '400' }; b.abort(); return { success: true, content: PART }; });
        await expect(second.service.generateMinutesContent(input(), hooks(whole({ signal: b.signal })))).rejects.toThrow(/cancelled/);
        expect(second.calls).toHaveLength(2);
        expect(second.calls[1].options.signal).toBe(b.signal);
    });

    it('the record stands for the lines too, not only for the text the model saw', async () => {
        const inputs: string[] = [];
        const record = { take: async (i: string) => { inputs.push(i); return null; }, keep: async () => undefined };
        const { service } = make(() => ({ success: true, content: WHOLE }));
        for (const lines of [LINES, LINES, LINES.map((l) => ({ ...l, at: l.at + 1 }))]) await service.generateMinutesContent(input(), hooks(whole({ lines, record })));
        expect(inputs[0]).toBe(inputs[1]);
        expect(inputs[2]).not.toBe(inputs[0]);
    });

    it('no reading starts after the end time of the whole job', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const { calls, service } = make(() => ({ success: true, content: WHOLE }));
            const take = vi.fn(async () => { vi.setSystemTime(Date.now() + 86_400_000); return null; });
            await expect(service.generateMinutesContent(input(), hooks(whole({ record: { take, keep: async () => undefined } })))).rejects.toThrow(/ran out of time/);
            expect(take).toHaveBeenCalledTimes(1);
            expect(calls.filter((c) => reading(c.options))).toHaveLength(0);
        } finally { vi.useRealTimers(); }
    });

    it('two meetings at once keep their own cancel and end time', async () => {
        const a = new AbortController();
        const b = new AbortController();
        const open: Array<(v: unknown) => void> = [];
        const { calls, service } = make((_p, o) => (reading(o) ? new Promise((r) => { open.push(r); }) : { success: true, content: PART }));
        const first = service.generateMinutesContent(input(), hooks(whole({ signal: a.signal })));
        const second = service.generateMinutesContent(input(), hooks(whole({ signal: b.signal })));
        await service.generateMinutesContent(input({ transcript: 'Ben: short one.' }), hooks());
        expect(calls[2].options).not.toHaveProperty('signal');
        a.abort();
        await expect(first).rejects.toThrow(/cancelled/);
        const before = calls.length;
        open[1]({ success: false, error: '400' });
        expect((await second).json.actions.map((x) => x.text)).toEqual(['From the parts']);
        expect(calls.slice(before).every((c) => c.options.signal === b.signal)).toBe(true);
        expect(calls.length).toBeGreaterThan(before + 2);
    });

    it('the end time holds between two parts; the next meeting starts afresh', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            let part = 0;
            const { calls, service } = make((_p, o) => {
                if (reading(o)) return { success: false, error: '400' };
                part++;
                vi.setSystemTime(Date.now() + (part === 1 ? 1_199_000 : 2_000));
                return { success: true, content: PART };
            });
            await expect(service.generateMinutesContent(input(), hooks(whole()))).rejects.toThrow(/out of time/);
            expect(calls).toHaveLength(3);
            expect(calls[2].options.timeoutMs).toBeLessThanOrEqual(1_000);
            const n = calls.length;
            await service.generateMinutesContent(input({ transcript: 'Ben: short one.' }), hooks());
            expect(calls[n].options.timeoutMs).toBe(600_000);
        } finally { vi.useRealTimers(); }
    });

    it('a labelled transcript cannot bring back a time that was not found, and guided is read as standard', async () => {
        const { calls, service } = make(() => ({ success: true, content: WHOLE }));
        const labelledTranscript = { languageCode: 'en', segments: [{ id: 0, start: 0, end: 1, text: 'call the neighbour', speaker: 'Ben' }] } as any;
        const r = await service.generateMinutesContent(input({ minutesStyle: 'guided', labelledTranscript, transcriptLanguageCode: 'en', speakerMapping: { Ben: 'Ben' } as any }), hooks(whole()));
        expect(r.json.actions[1]).toMatchObject({ text: 'Call the neighbour', owner: 'Anna', source_timecodes: [] });
        expect(calls[0].options.stablePrefix).toContain('STYLE: STANDARD');
        expect(r.json.metadata.style).toBe('standard');
    });
});

describe('a reading the service declined', () => {
    it.each(['adaptive', 'low'] as const)('%s thinking: is not sent again, and says declined', async (thinking) => {
        let asked = 0;
        const call: WholeCall = () => { asked++; return Promise.resolve({ success: false, declined: true, error: 'The AI service declined to answer this.' }); };
        const result = await readWhole({ system: 'sys', user: 'usr', transcriptChars: 1_000, model: MODEL, call, decode: decodeWholeJson, thinking, label: 'test', budgetMs: 10_000 });
        expect(result).toEqual({ ok: false, error: 'declined' });
        expect(asked).toBe(1);
    });
});
