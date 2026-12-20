/** The minutes are dated to the day of the meeting, wherever the recording or transcript came from and whatever the note is called now. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import { MinutesService } from '../src/services/minutesService';
import type { JournalEntry } from '../src/services/meetingPipeline/processingJournal';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { TWO_SPEAKERS, computer, freeze, resetModel, seedMeeting } from './helpers/meetingNamesWorld';

beforeEach(() => { resetModel(); freeze(); vi.useFakeTimers({ now: Date.parse('2026-12-15T10:00:00Z'), toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function minutesInput(origin: Partial<JournalEntry>) {
    const c = computer('alpha', {});
    await seedMeeting(c, 1, TWO_SPEAKERS, { notePath: '0 Inbox/Weekly sync.md', ...origin });
    const asked = vi.spyOn(MinutesService.prototype, 'generateMinutesContent');
    const runtime = new ProcessingRuntime(c.plugin, {
        actions: () => { throw new Error('no actions here'); }, plaudLedger: () => ({ v: 1, entries: {}, pending: {} }) as never, sidecarFolder: () => 'AI-Organiser/Transcripts/Plaud', importFolder: () => '0 Inbox', ownsImport: () => true, emit: () => undefined,
    });
    await runtime.start();
    for (let i = 0; i < 50; i++) { await runtime.whenIdle(); await new Promise((r) => setTimeout(r, 0)); }
    runtime.stop();
    return asked.mock.calls[0]?.[0];
}
const minutesDate = async (origin: Partial<JournalEntry>): Promise<string | undefined> => (await minutesInput(origin))?.metadata.date;

describe('the date of the minutes', () => {
    it('is the day a transcript file gives, also when the note is renamed without a date', async () => {
        expect(await minutesDate({ source: { kind: 'transcript', platform: 'teams', format: 'vtt', title: 'Weekly sync', recorded: '2026-12-01' } })).toBe('2026-12-01');
    });

    it('is the day of a recording from the meeting inbox folder', async () => {
        expect(await minutesDate({ inbox: { title: 'Weekly sync', recorded: '2026-12-02', size: 3, mtime: 0 } })).toBe('2026-12-02');
    });
});

it('ordinary minutes get the stop signal of the queue', async () => {
    expect((await minutesInput({}))?.abortSignal).toBeInstanceOf(AbortSignal);
});
