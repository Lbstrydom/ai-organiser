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
import { generateMeetingContent, generateVoiceContent, summaryBudgetChars, type GenerateMeetingPorts } from '../src/services/meetingPipeline/generateMeetingContent';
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
        expect(summaryBudgetChars('local', 'any')).toBe(60_000);
        expect(summaryBudgetChars('a provider nobody knows')).toBe(60_000);
        expect(summaryBudgetChars('azure-openai', 'any')).toBe(251_000);
        for (const p of ['claude', 'azure-claude', 'gemini']) expect(summaryBudgetChars(p)).toBeGreaterThan(390_000);
        for (const p of ['claude', 'azure-claude', 'gemini']) expect(summaryBudgetChars(p, 'claude-opus-5-5')).toBeLessThanOrEqual(400_000);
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
        expect(log).toEqual([`${missing(prompts[0]).length} of 950 transcript lines did not fit one call and were left out of the summary`]);
        prompts.length = 0;
        expect((await generateVoiceContent(LONG, ports, signal)).ok).toBe(true);
        expect(prompts.length).toBe(2);
        expect(missing(prompts.join(''))).toEqual([]);
    });
});
