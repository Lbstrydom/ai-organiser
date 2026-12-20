/** Consent is checked again just before each send to a model, not only before the operation that makes several. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const drift = { on: false };
vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: drift.on ? { provider: 'other', host: 'x', deployment: 'y' } : WHO }) };
});

import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { TWO_SPEAKERS, computer, freeze, model, resetModel, seedMeeting } from './helpers/meetingNamesWorld';

beforeEach(() => { resetModel(); freeze(); drift.on = false; });
afterEach(() => { vi.restoreAllMocks(); });

async function run(): Promise<void> {
    const c = computer('alpha', {});
    await seedMeeting(c, 1, TWO_SPEAKERS, { stage: 'transcribed' });
    const runtime = new ProcessingRuntime(c.plugin, {
        actions: () => { throw new Error('no actions here'); }, plaudLedger: () => ({ v: 1, entries: {}, pending: {} }) as never, sidecarFolder: () => 'AI-Organiser/Transcripts/Plaud', importFolder: () => '0 Inbox', ownsImport: () => true, emit: () => undefined,
    });
    await runtime.start();
    for (let i = 0; i < 50; i++) { await runtime.whenIdle(); await new Promise((r) => setTimeout(r, 0)); }
    runtime.stop();
}

describe('consent before each send', () => {
    it('baseline: with consent in place the model is asked', async () => {
        await run();
        expect(model.calls.prompts.length + model.calls.minutes.length).toBeGreaterThan(0);
    });

    it('a recipient that changed after the operation began is not sent to', async () => {
        // The change happens as the minutes are made, after the operation's own check and before the next send.
        model.actions = () => { drift.on = true; return []; };
        await run();
        expect(model.calls.prompts).toHaveLength(0);
    });
});
