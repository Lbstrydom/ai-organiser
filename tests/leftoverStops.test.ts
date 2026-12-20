// @vitest-environment happy-dom
/** A step that outlives the choice behind it: a stop, a newer date, a withdrawn permission or another recording wins, and a failure says so. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => ({ ...(await import('./mocks/obsidian')), requestUrl: vi.fn() }));
const key = vi.hoisted(() => ({ read: async (): Promise<unknown> => ({ provider: 'openai', key: 'k' }) }));
const sent = vi.hoisted(() => ({ diarized: 0, plain: 0 }));
vi.mock('../src/services/apiKeyHelpers', async (orig) => ({ ...(await orig<typeof import('../src/services/apiKeyHelpers')>()), getAudioTranscriptionApiKey: () => key.read() }));
vi.mock('../src/services/audioTranscriptionService', async (orig) => ({
    ...(await orig<typeof import('../src/services/audioTranscriptionService')>()),
    transcribeAudioFromData: async () => { sent.plain++; return { success: true, transcript: 'words' }; },
    transcribeAudioWithFullWorkflow: async () => { sent.plain++; return { success: true, transcript: 'words' }; },
}));

const speaker = vi.hoisted(() => ({ name: 'deepgram' }));
vi.mock('../src/services/diarization/diarizationSelection', async (orig) => ({
    ...(await orig<typeof import('../src/services/diarization/diarizationSelection')>()),
    resolveDiarizationFor: async () => ({ kind: 'available', providerName: speaker.name }),
    createDiarizationProviderFor: () => ({ transcribeWithDiarization: async () => { sent.diarized++; return { ok: false, error: 'x' }; } }),
}));

import { App, requestUrl } from 'obsidian';
import AIOrganiserPlugin from '../src/main';
import { CloudLLMService } from '../src/services/cloudService';
import { ConfigurationService, taxonomyRow } from '../src/services/configurationService';
import { bringBack, changedCount, firstFailure } from '../src/services/filing/laterNote';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { MinutesService } from '../src/services/minutesService';
import { TaxonomyGuardrailService } from '../src/services/taxonomyGuardrailService';
import { TranscribeOnlyModal } from '../src/ui/modals/TranscribeOnlyModal';
import { createTFile } from './mocks/obsidian';
import { World } from './helpers/raiseWorld';

const send = requestUrl as unknown as ReturnType<typeof vi.fn>;
beforeEach(() => { vi.clearAllMocks(); sent.diarized = 0; sent.plain = 0; key.read = async () => ({ provider: 'openai', key: 'k' }); });

describe('Undo of Later', () => {
    const later = (day: string): string => `---\naio-later: ${day}\n---\nbody\n`;
    it('leaves a date that was chosen after it', async () => {
        const w = new World();
        w.add('0 Inbox/a.md', later('2026-12-30'));
        const back = await bringBack(w.plugin() as never, ['0 Inbox/a.md'], null, '2026-12-24');
        expect(w.disk.get('0 Inbox/a.md')).toBe(later('2026-12-30'));
        expect(changedCount(back)).toBe(0);
        expect(firstFailure(back)).toBe('filing-undo-newer-date');
    });
    it('still takes back the date it set', async () => {
        const w = new World();
        w.add('0 Inbox/a.md', later('2026-12-24'));
        const back = await bringBack(w.plugin() as never, ['0 Inbox/a.md'], null, '2026-12-24');
        expect(w.disk.get('0 Inbox/a.md')).not.toContain('aio-later');
        expect(firstFailure(back)).toBeNull();
    });
});

describe('stopping a tagging run', () => {
    it('ends the request under way and sends no second one', async () => {
        send.mockImplementation(() => new Promise(() => undefined));
        const llm = new CloudLLMService({ type: 'claude' as never, endpoint: 'https://x', apiKey: 'k', modelName: 'claude-sonnet-5-5', language: 'en' }, {} as App);
        const stop = new AbortController();
        const run = llm.generateTags('words', { signal: stop.signal } as never).then((r) => r.success, () => false);
        await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
        stop.abort();
        expect(await run).toBe(false);
        expect(send).toHaveBeenCalledTimes(1);
    });
    it('reaches the call that repairs a theme', async () => {
        const stop = new AbortController();
        const summarizeText = vi.fn(async () => ({ success: true, content: 'NONE' }));
        await new TaxonomyGuardrailService(false).validateTags(['zzz-unknown'], { themes: [{ name: 'Law', description: '', useWhen: '' }], disciplines: [] }, { summarizeText } as never, stop.signal);
        expect(summarizeText).toHaveBeenCalledWith(expect.any(String), { signal: stop.signal });
    });
});

describe('stopping ordinary minutes', () => {
    const input = (signal: AbortSignal) => ({
        metadata: { title: 'Garden', date: '2026-03-04', startTime: '', endTime: '', timezone: '', meetingContext: 'internal', outputAudience: 'internal', confidentialityLevel: 'internal', chair: '', location: '', agenda: [], dualOutput: false, obsidianTasksFormat: false, minuteTaker: '' },
        participantsRaw: 'Anna', transcript: 'Anna: the hedge is planted in April.', outputFolder: 'Meetings', contextDocuments: 'The hedge plan', styleReference: 'An old report', abortSignal: signal,
    });
    it('a stop during the first call sends nothing after it and keeps only the transcript', async () => {
        const stop = new AbortController();
        const options: Array<{ signal?: AbortSignal } | undefined> = [];
        const app = new App() as any;
        app.vault.create = vi.fn(); app.vault.getAbstractFileByPath = () => null;
        const plugin = {
            app, busyStatusBarEl: null, settings: { serviceType: 'cloud', cloudServiceType: 'claude', cloudModel: 'latest-sonnet', summaryLanguage: '', minutesStyle: 'standard', protectedFolders: [] },
            t: { minutes: {}, settings: {}, messages: { aiProcessing: '' } },
            llmService: { summarizeText: async (_p: string, o?: { signal?: AbortSignal }) => { options.push(o); stop.abort(); return { success: true, content: 'A style' }; } },
        };
        await expect(new MinutesService(plugin as never).generateMinutes(input(stop.signal) as never)).rejects.toThrow();
        expect(options).toHaveLength(1);
        expect(options[0]?.signal).toBe(stop.signal);
        expect(app.vault.create.mock.calls.map((c: string[]) => c[0])).toEqual([expect.stringContaining('Transcript.md')]);
    });
});

describe('the permission to send a recording', () => {
    const entry = { audioPath: '0 Inbox/a.mp3', meetingId: 'm' };
    const proto = ProcessingRuntime.prototype as unknown as Record<'transcribeProvider' | 'transcribePlain', (this: unknown, ...a: unknown[]) => Promise<{ ok: boolean; error?: string }>> & { agreedTo: unknown };
    const agreed = (stt: string, host: string) => ({ recipients: { transcription: { provider: stt, host, deployment: '' }, diarization: { provider: 'deepgram', host: 'api.deepgram.com', deployment: '' }, llm: null } });
    const openai = agreed('openai', 'api.openai.com');
    const self = (consent: unknown, names: (s: { plaudAutoProcessConsent: unknown }) => void = () => undefined) => {
        const settings = { plaudAutoProcessConsent: consent };
        return { plugin: { settings, app: {} }, agreedTo: proto.agreedTo, phraseNamesFor: async () => { names(settings); return { names: [], people: null }; } };
    };
    const speakers = (me: unknown) => proto.transcribeProvider.call(me, 'diarized', new Uint8Array(1), entry, new AbortController().signal);
    const plain = (me: unknown) => proto.transcribePlain.call(me, 'plain', new Uint8Array(1), entry, 'a.mp3', new AbortController().signal);
    beforeEach(() => { speaker.name = 'deepgram'; });

    it('given for this recipient, the recording is sent', async () => {
        await speakers(self(openai));
        await plain(self(openai));
        expect(sent).toEqual({ diarized: 1, plain: 1 });
    });
    it('withdrawn while the names were worked out stops the speaker transcription', async () => {
        expect((await speakers(self(openai, (s) => { s.plaudAutoProcessConsent = null; }))).error).toBe('plaud-process-consent-needed');
        expect(sent.diarized).toBe(0);
    });
    it('covers only the recipient that was approved, also when the choice changed while the names were worked out', async () => {
        expect((await speakers(self(openai, () => { speaker.name = 'azure-speech'; }))).error).toBe('plaud-process-consent-stale');
        expect(sent.diarized).toBe(0);
    });
    it('given to another recipient while the key was read does not cover the key that was read', async () => {
        const me = self(openai);
        key.read = async () => { me.plugin.settings.plaudAutoProcessConsent = agreed('groq', 'api.groq.com'); return { provider: 'openai', key: 'k' }; };
        expect((await plain(me)).error).toBe('plaud-process-consent-stale');
        expect(sent.plain).toBe(0);
    });
});

describe('the transcribe window', () => {
    it('does not send a recording that was replaced while the key was read', async () => {
        const self = Object.assign(Object.create(TranscribeOnlyModal.prototype), {
            app: new App(), isOpenFlag: true, audioFile: createTFile('a.mp3'), stop: new AbortController(), setTranscribing: vi.fn(), setStatus: vi.fn(),
            plugin: { settings: {}, t: { minutes: {} } },
        });
        key.read = async () => { self.audioFile = createTFile('b.mp3'); self.stop.abort(); return { provider: 'openai', key: 'k' }; };
        await self.handleTranscribeWhisper();
        expect(sent.plain).toBe(0);
        expect(self.setTranscribing).not.toHaveBeenCalled();
    });
});

describe('a taxonomy row', () => {
    it('keeps a pipe and a line break inside their cell, there and back', async () => {
        const row = taxonomyRow({ name: 'Law | Order', description: 'first\nsecond', useWhen: 'a \\| b' });
        expect(row.split('\n')).toHaveLength(1);
        const file = createTFile('C/taxonomy.md');
        const text = `## Themes\n\n| Name | Description | Use When |\n|---|---|---|\n| Art | d | u |\n\n## Disciplines\n\n| Name | Description | Use When |\n|---|---|---|\n${row}\n`;
        const service = new ConfigurationService({ vault: { getAbstractFileByPath: () => file, read: async () => text } } as never, 'C');
        expect((await service.getTaxonomy()).disciplines).toEqual([{ name: 'Law | Order', description: 'first second', useWhen: 'a | b' }]);
    });
});

describe('the upkeep schedule', () => {
    it('is tried again at the next save after a start that failed', () => {
        const start = vi.fn().mockImplementationOnce(() => { throw new Error('busy'); });
        const self = { settings: { featureFlags: { 'vault-upkeep': true }, upkeepInterval: 'daily', upkeepCustomMinutes: 0 }, lastUpkeepKey: '', ensureUpkeep: () => ({ start }), upkeep: null };
        const sync = (AIOrganiserPlugin.prototype as unknown as { syncUpkeep(this: unknown): void }).syncUpkeep;
        expect(() => sync.call(self)).toThrow('busy');
        sync.call(self);
        expect(start).toHaveBeenCalledTimes(2);
        sync.call(self);
        expect(start).toHaveBeenCalledTimes(2);
    });
});
