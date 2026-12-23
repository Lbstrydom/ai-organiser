/** Faults an advisory review found in the meeting code. Invented. */
import { describe, expect, it } from 'vitest';
import { generateMeetingContent, generateVoiceContent, groundKeyFact, type GenerateMeetingPorts } from '../src/services/meetingPipeline/generateMeetingContent';
import { buildLevels, type LevelsInput } from '../src/services/meetingPipeline/levelsBuild';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { isTranslated } from '../src/services/meetingPipeline/talkLanguage';
import { err, ok } from '../src/core/result';

const line = (text: string, at = 60) => ({ at, speaker: 'Speaker 1', text });
const ports = (over: Partial<GenerateMeetingPorts>): GenerateMeetingPorts => ({
    callLlm: async () => err('plaud-process-generate-failed'), spokenTasks: () => [], language: 'English', inputBudgetChars: 60_000, log: () => undefined,
    minutes: async () => ok({ actions: [], markdown: '' }), ...over,
});

describe('the numbers of a key fact', () => {
    const fact = (text: string) => ({ text, at: '1:00' });
    it('keep their size: a decimal point is not dropped', () => {
        expect(groundKeyFact(fact('The budget is 1.5 million.'), [line('The budget is 15 million.')])).toBe(false);
        expect(groundKeyFact(fact('The share is 0.125 of it.'), [line('The share is 125 of it.')])).toBe(false);
    });
    it('match across the ways of writing them', () => {
        expect(groundKeyFact(fact('It costs 1,500.'), [line('It costs 1500, we heard.')])).toBe(true);
        expect(groundKeyFact(fact('It is 1,5 metres.'), [line('It is 1.50 metres.')])).toBe(true);
        expect(groundKeyFact(fact('It costs 12.000,50.'), [line('It costs 12,000.50 in all.')])).toBe(true);
    });
});

describe('a voice note with one very long line', () => {
    it('sends every word of it to the model', async () => {
        const words = Array.from({ length: 900 }, (_, i) => `word${i}`);
        const sent: string[] = [];
        const r = await generateVoiceContent([line(words.join(' '))], ports({
            inputBudgetChars: 1_000,
            callLlm: async (prompt) => { sent.push(prompt); return ok({ text: '{"summary":"s","ideas":[],"actions":[]}', truncated: false }); },
        }), new AbortController().signal);
        expect(r.ok).toBe(true);
        const all = sent.join('\n');
        expect(words.filter((w) => !new RegExp(`\\b${w}\\b`).test(all))).toEqual([]);
    });
});

describe('a cancel while a call is in flight', () => {
    const late = (controller: AbortController): GenerateMeetingPorts['callLlm'] => async () => {
        controller.abort();
        return ok({ text: '{"summary":"s","ideas":[],"actions":[],"purpose":"p"}', truncated: false });
    };
    it('gives no voice note and no meeting note from the late reply', async () => {
        const a = new AbortController();
        expect(await generateVoiceContent([line('Hello there.')], ports({ callLlm: late(a) }), a.signal)).toEqual(err('plaud-cancelled'));
        const b = new AbortController();
        expect(await generateMeetingContent([line('Hello there.')], ports({ callLlm: late(b) }), b.signal)).toEqual(err('plaud-cancelled'));
    });
});

describe('a part told in brief', () => {
    const lines = [line('The hedge will be planted in spring.', 60), line('The old wall keeps flooding the path.', 200)];
    const x: LevelsInput = {
        input: { rows: [], later: [], agenda: [], header: { attendees: [], apologies: [], documents: [] }, checks: '', shape: '', reader: [] },
        source: { actionIds: [], unsure: [], briefParts: [{ title: 'Wall', brief: 'The wall was discussed.', spans: [[180, 240]] }] },
        actions: [], lines, day: '2026-12-10',
    };
    it('takes out the bullets said inside it and keeps those said outside, wherever their topic starts', () => {
        const inside = { lead: '', text: 'The old wall keeps flooding the path.', at: '3:20' };
        const outside = { lead: '', text: 'The hedge will be planted in spring.', at: '1:00' };
        for (const at of ['1:00', '3:20']) {
            const made = buildLevels(x, { topics: [{ title: 'Garden', at, bullets: [inside, outside] }] });
            expect(made.ok && made.value.brief.levels!.topics.flatMap((t) => t.bullets.map((b) => b.text))).toEqual(['The hedge will be planted in spring.', 'The wall was discussed.']);
        }
    });
});

describe('a note in a language that shares a script with the talk', () => {
    it('is not taken for a translation', () => {
        expect(isTranslated([line('Бид дараагийн алхмуудыг хэлэлцсэн.')], 'mn')).toBe(false);
        expect(isTranslated([line('موږ راتلونکي ګامونه وڅېړل.')], 'ps')).toBe(false);
    });
});

describe('the runtime when something under it throws', () => {
    const broken = () => { const boom = () => Promise.reject(new Error('disk gone')); return Object.assign(Object.create(ProcessingRuntime.prototype), { vault: { readText: boom, readLive: boom, readAudio: boom }, readAllowed: () => true, plugin: { settings: {} } }) as ProcessingRuntime; };
    it('answers with an error result, never a rejection', async () => {
        await expect(broken().regenerate('note.md')).resolves.toEqual(err('plaud-process-generate-failed'));
        await expect(broken().transcribeOnce('a.mp3')).resolves.toEqual(err('plaud-process-transcribe-failed'));
    });
});
