/** The summary reads the whole of a long meeting, not its first and last part. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import { ok } from '../src/core/result';
import { fitToBudget, generateMeetingContent, generateVoiceContent, summaryBudgetChars, type GenerateMeetingPorts } from '../src/services/meetingPipeline/generateMeetingContent';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { linesToPrompt, type TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { computer, freeze, model, resetModel, seedMeeting } from './helpers/meetingNamesWorld';

/** An invented meeting of about 95 minutes and more than 90,000 characters; every line can be told apart. */
const LONG: TranscriptLine[] = Array.from({ length: 950 }, (_, i) => ({ at: i * 6, speaker: `Speaker ${(i % 2) + 1}`, text: `Point ${i} of the plan ${'and some more words '.repeat(4)}` }));
const missing = (prompt: string): number[] => LONG.map((_, i) => i).filter((i) => !prompt.includes(`Point ${i} of`));

beforeEach(() => { resetModel(); freeze(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the summary of a long meeting', () => {
    it('is written from every line of the transcript', async () => {
        expect(linesToPrompt(LONG).length).toBeGreaterThan(90_000);
        const c = computer('alpha', { serviceType: 'cloud', cloudServiceType: 'azure-claude', cloudModel: 'latest-sonnet' });
        await seedMeeting(c, 1, LONG);
        const runtime = new ProcessingRuntime(c.plugin, {
            actions: () => { throw new Error('no actions here'); }, plaudLedger: () => ({ v: 1, entries: {}, pending: {} }) as never, sidecarFolder: () => 'AI-Organiser/Transcripts/Plaud', importFolder: () => '0 Inbox', ownsImport: () => true, emit: () => undefined,
        });
        await runtime.start();
        for (let i = 0; i < 50; i++) { await runtime.whenIdle(); await new Promise((r) => setTimeout(r, 0)); }
        runtime.stop();
        expect(model.calls.prompts).toHaveLength(1);
        expect(missing(model.calls.prompts[0])).toEqual([]);
    });

    it('takes what the model can read: never less than before, and never without a limit', () => {
        const cases: Array<[string, string | undefined, number]> = [
            ['local', 'any', 60_000], ['a provider nobody knows', undefined, 60_000], ['azure-openai', 'any', 251_000], ['openai', undefined, 251_000],
            ['claude', undefined, 395_000], ['azure-claude', undefined, 395_000], ['azure-claude', 'claude-opus-5-5', 400_000], ['gemini', undefined, 400_000],
        ];
        for (const [provider, name, chars] of cases) expect([provider, name, summaryBudgetChars(provider, name)]).toEqual([provider, name, chars]);
    });

    it('a transcript that fits is sent as it is, also when it is one very long line; what does not fit is counted', () => {
        const one: TranscriptLine[] = [{ at: 0, text: 'y'.repeat(110_000) }];
        expect(fitToBudget(one, 400_000)).toEqual(one);
        expect(fitToBudget(one, 60_000)[0].text.length).toBeLessThan(60_000);
    });

    it('says in the log when a meeting still does not fit, and a voice note keeps its own size of part', async () => {
        const log: string[] = [];
        const prompts: string[] = [];
        const ports: GenerateMeetingPorts = {
            callLlm: async (prompt) => { prompts.push(prompt); return ok({ text: '{"key_facts":[],"options":[],"next_steps":[],"summary":"s","ideas":[],"actions":[]}', truncated: false }); },
            minutes: async () => ok({ actions: [], markdown: 'm' }), spokenTasks: () => [], language: 'English',
            inputBudgetChars: 60_000, summaryBudgetChars: 80_000, log: (m) => log.push(m),
        };
        const signal = new AbortController().signal;
        expect((await generateMeetingContent(LONG, ports, signal)).ok).toBe(true);
        expect(missing(prompts[0]).length).toBeGreaterThan(0);
        expect(log).toHaveLength(1);
        expect(log[0]).toMatch(/^\d+ characters of the transcript did not fit one call/);
        prompts.length = 0;
        expect((await generateVoiceContent(LONG, ports, signal)).ok).toBe(true);
        expect(prompts.length).toBe(2);
        expect(missing(prompts.join(''))).toEqual([]);
    });

    it('a voice summary that is too long ends at a sentence, and every part of a long note keeps its share', async () => {
        const voice = async (lines: TranscriptLine[], summaries: string[]): Promise<string> => {
            const left = [...summaries];
            const made = await generateVoiceContent(lines, {
                callLlm: async () => ok({ text: JSON.stringify({ summary: left.shift(), ideas: [], actions: [] }), truncated: false }),
                minutes: async () => ok({ actions: [], markdown: 'm' }), spokenTasks: () => [], language: 'English', inputBudgetChars: 60_000, log: () => undefined,
            }, new AbortController().signal);
            if (!made.ok) throw new Error(made.error);
            return made.value.summary;
        };
        const sentences = (word: string): string => `The ${word} needs a longer look before spring. `.repeat(40).trim();
        const one = await voice([{ at: 0, text: 'x' }], [sentences('hedge')]);
        expect(one.length).toBeLessThanOrEqual(800);
        expect(one).toMatch(/before spring\.$/);
        const two = await voice(LONG, [sentences('hedge'), sentences('pond')]);
        expect(two.length).toBeLessThanOrEqual(800);
        expect(two).toContain('The hedge needs');
        expect(two).toMatch(/The pond needs a longer look before spring\.$/);
        const noStops = await voice([{ at: 0, text: 'x' }], ['wordy '.repeat(300)]);
        expect(noStops.length).toBeLessThanOrEqual(800);
        expect(noStops).toMatch(/ wordy…$/);
        expect(await voice([{ at: 0, text: 'x' }], ['Short and whole'])).toBe('Short and whole');
    });
});
