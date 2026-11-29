// @vitest-environment happy-dom
vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'),
    ...(await import('./helpers/settingsHarness')).settingsObsidianOverrides(),
    requestUrl: vi.fn(),
}));
vi.mock('../src/utils/abortableSleep', () => ({ abortableSleep: vi.fn(async () => {}) }));

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { requestUrl, type App, type TFile } from 'obsidian';
import AIOrganiserPlugin from '../src/main';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { formatGuidance, GUIDANCE_CODES } from '../src/core/friendlyErrors';
import {
    AZURE_WHISPER_RETIREMENT_DATE, azureWhisperRetirement, transcriptionModelFamily,
} from '../src/services/adapters/modelCapabilities';
import { getWhisperEndpoint } from '../src/services/azure/endpointResolver';
import {
    resolveAzureCapability, transcriptionUnavailableMessage, whisperRetirementNotice,
} from '../src/services/azure/resolveAzureCapability';
import { testAzureConnection } from '../src/services/azure/azureConnectionTest';
import { disposeAzurePacers } from '../src/services/azure/azureRequestPacer';
import {
    probeTranscriptionUpload, transcribeAudio, transcribeAudioFromData, type TranscriptionOptions,
} from '../src/services/audioTranscriptionService';
import { LLMSettingsSection } from '../src/ui/settings/LLMSettingsSection';
import { flushRender, makeSettingsPlugin, setupSettingsDom } from './helpers/settingsHarness';

const mockRequestUrl = requestUrl as unknown as ReturnType<typeof vi.fn>;
const DEPS = { Plugin: AIOrganiserPlugin, defaults: DEFAULT_SETTINGS, t: en };
const OAI = 'https://my-resource.openai.azure.com';
const BEFORE = new Date('2026-11-29T12:00:00Z');
const AFTER = new Date('2026-12-15T00:00:00Z');
const NOT_FOUND = { error: { code: 'DeploymentNotFound', message: 'The API deployment for this resource does not exist.' } };
const MISSING = formatGuidance(en.guidance['azure-transcription-deployment-missing']);
const NOT_SET_UP = formatGuidance(en.guidance['azure-transcription-not-set-up']);

type Plugin = Parameters<typeof resolveAzureCapability>[0];

function plugin(patch: Record<string, unknown> = {}): Plugin {
    return {
        settings: {
            ...structuredClone(DEFAULT_SETTINGS),
            cloudServiceType: 'azure-claude',
            azureAIEndpoint: 'https://my-resource.services.ai.azure.com',
            azureOpenAIEndpoint: OAI,
            azureApiKey: 'k',
            ...patch,
        },
        t: en,
        secretStorageService: { getSecret: async () => null, getProviderKey: async () => null, isAvailable: () => false },
    } as unknown as Plugin;
}

function reply(status: number, json: unknown) {
    return { status, headers: {}, json, text: JSON.stringify(json) };
}

interface Sent { url: string; headers: Record<string, string>; body: string }
function sent(): Sent[] {
    return mockRequestUrl.mock.calls.map(([p]) => {
        const call = p as { url: string; headers: Record<string, string>; body: ArrayBuffer | string };
        const body = typeof call.body === 'string' ? call.body : new TextDecoder().decode(call.body);
        return { url: call.url, headers: call.headers, body };
    });
}

const AUDIO = new TextEncoder().encode('AUDIO');
const field = (body: string, name: string): string | undefined =>
    new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`).exec(body)?.[1];

function azureOptions(deployment: string): TranscriptionOptions {
    return {
        provider: 'azure', apiKey: 'AZ',
        azureEndpoint: getWhisperEndpoint(plugin({ azureWhisperDeployment: deployment }).settings),
    };
}

beforeAll(setupSettingsDom);
beforeEach(() => { vi.clearAllMocks(); disposeAzurePacers(); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('new Azure setups get no Whisper default', () => {
    it('leaves both transcription defaults empty', () => {
        expect(DEFAULT_SETTINGS.azureWhisperDeployment).toBe('');
        expect(DEFAULT_SETTINGS.taskModels.transcription).toBe('');
    });

    it('seeds an Azure capability with no deployment name', () => {
        const s = migrateOldSettings({ cloudServiceType: 'azure-claude' }) as Record<string, unknown>;
        expect(s.azureWhisperDeployment).toBe('');
        expect((s.azureCapabilities as Record<string, unknown>).transcription).toEqual({ mode: 'azure', deployment: '' });
    });

    it.each(['model-based', 'deployment-based'])('is not set up in %s routing until a name or Speech exists', async mode => {
        const p = plugin({ azureRoutingMode: mode });
        expect(await resolveAzureCapability(p, 'transcription')).toEqual({ kind: 'unavailable', reason: 'no-deployment' });
        expect(() => getWhisperEndpoint(p.settings)).toThrow();
        expect(await transcriptionUnavailableMessage(p, 'fallback')).toBe(NOT_SET_UP);
    });

    it('needs no deployment once Azure AI Speech is set up', async () => {
        const p = plugin({ azureSpeechEndpoint: 'https://my-speech.cognitiveservices.azure.com' });
        expect(await resolveAzureCapability(p, 'transcription')).toMatchObject({ kind: 'azure', surface: 'azure-speech' });
    });

    it('keeps the caller message outside Azure and for other failures', async () => {
        expect(await transcriptionUnavailableMessage(plugin({ cloudServiceType: 'openai' }), 'fallback')).toBe('fallback');
        expect(await transcriptionUnavailableMessage(plugin({ azureApiKey: '', azureWhisperDeployment: 'd' }), 'fallback')).toBe('fallback');
    });
});

describe('a saved deployment name is never rewritten', () => {
    it.each(['whisper', 'my-whisper-eu', 'stt'])('keeps %s through migration', name => {
        const first = migrateOldSettings({
            cloudServiceType: 'azure-claude', azureWhisperDeployment: name, taskModels: { transcription: name },
        }) as Record<string, unknown>;
        const again = migrateOldSettings(structuredClone(first)) as Record<string, unknown>;
        expect(again.azureWhisperDeployment).toBe(name);
        expect((again.taskModels as Record<string, unknown>).transcription).toBe(name);
        expect((again.azureCapabilities as Record<string, unknown>).transcription).toEqual({ mode: 'azure', deployment: name });
    });
});

describe('Whisper retirement rules', () => {
    it.each([
        ['whisper', 'whisper'], ['Whisper-1', 'whisper'], ['team-whisper-eu', 'whisper'],
        ['gpt-4o-transcribe', 'gpt-transcribe'], ['gpt-4o-mini-transcribe', 'gpt-transcribe'],
        ['gpt-4o-transcribe-was-whisper', 'gpt-transcribe'], ['stt', 'unknown'], ['', 'unknown'],
    ])('reads %s as %s', (name, family) => {
        expect(transcriptionModelFamily(name)).toBe(family);
    });

    it('flips from retiring to retired on the date', () => {
        expect(AZURE_WHISPER_RETIREMENT_DATE).toBe('2026-12-15');
        expect(azureWhisperRetirement('whisper', BEFORE)).toEqual({ date: '2026-12-15', retired: false });
        expect(azureWhisperRetirement('whisper', AFTER)).toEqual({ date: '2026-12-15', retired: true });
        expect(azureWhisperRetirement('gpt-4o-transcribe', AFTER)).toBeNull();
    });
});

describe('whisperRetirementNotice', () => {
    it('names the date and both replacements', async () => {
        const p = plugin({ azureWhisperDeployment: 'whisper' });
        const soon = await whisperRetirementNotice(p, BEFORE);
        expect(soon).toContain('retires on 2026-12-15');
        expect(soon).toContain('Fast Transcription');
        expect(soon).toContain('gpt-4o-transcribe');
        expect(soon).toContain('gpt-4o-mini-transcribe');
        expect(await whisperRetirementNotice(p, AFTER)).toContain('was retired on 2026-12-15');
    });

    it('reads the per-feature override first', async () => {
        const p = plugin({
            azureWhisperDeployment: 'whisper',
            azureCapabilities: { transcription: { mode: 'azure', deployment: 'gpt-4o-transcribe' } },
        });
        expect(await whisperRetirementNotice(p, BEFORE)).toBeNull();
    });

    it.each([
        ['a non-Whisper deployment', { azureWhisperDeployment: 'stt' }],
        ['no deployment', {}],
        ['strict in-region speech', { azureWhisperDeployment: 'whisper', azureSpeechRequired: true }],
        ['Speech serving', { azureWhisperDeployment: 'whisper', azureSpeechEndpoint: 'https://my-speech.cognitiveservices.azure.com' }],
        ['bring your own', { azureWhisperDeployment: 'whisper', azureCapabilities: { transcription: { mode: 'byo' } } }],
        ['off', { azureWhisperDeployment: 'whisper', azureCapabilities: { transcription: { mode: 'off' } } }],
        ['a non-Azure provider', { azureWhisperDeployment: 'whisper', cloudServiceType: 'openai' }],
    ])('is silent for %s', async (_label, patch) => {
        expect(await whisperRetirementNotice(plugin(patch), BEFORE)).toBeNull();
    });
});

describe('connection test', () => {
    const row = async (p: Plugin) =>
        (await testAzureConnection(p)).surfaces.find(s => s.surface === 'azure-openai-whisper');

    it('adds the notice to a Whisper row that still passes', async () => {
        mockRequestUrl.mockResolvedValue(reply(200, {}));
        const result = await row(plugin({ azureWhisperDeployment: 'whisper' }));
        expect(result).toMatchObject({ ok: true, target: 'whisper' });
        expect(result?.notice).toContain('2026-12-15');
    });

    it('explains a deleted deployment', async () => {
        mockRequestUrl.mockImplementation(async (p: { url: string }) =>
            p.url.includes('/audio/transcriptions') ? reply(404, NOT_FOUND) : reply(200, {}));
        expect(await row(plugin({ azureWhisperDeployment: 'whisper' }))).toMatchObject({ ok: false, message: MISSING });
    });

    it('asks for setup and sends nothing when no deployment is named', async () => {
        mockRequestUrl.mockResolvedValue(reply(200, {}));
        expect(await row(plugin())).toMatchObject({ ok: false, status: 0, message: NOT_SET_UP });
        expect(sent().filter(s => s.url.includes('/audio/transcriptions'))).toEqual([]);
    });

    const uploads = () => sent().filter(s => s.url.includes('/audio/transcriptions'));
    const answerUploads = (answer: (url: string) => ReturnType<typeof reply>) =>
        mockRequestUrl.mockImplementation(async (p: { url: string }) =>
            p.url.includes('/audio/transcriptions') ? answer(p.url) : reply(200, {}));

    it.each([
        'This model is not supported with this API version.',
        'response_format is not compatible with model',
    ])('fails when a custom deployment still refuses the resend: %s', async message => {
        answerUploads(() => reply(400, { error: { message } }));
        expect(await row(plugin({ azureWhisperDeployment: 'stt' }))).toMatchObject({ ok: false, status: 400 });
        expect(uploads()).toHaveLength(2);
    });

    it('passes a custom deployment that accepts the resend', async () => {
        answerUploads(url => url.includes('2024-10-21')
            ? reply(400, { error: { message: 'bad response_format' } })
            : reply(200, {}));
        expect(await row(plugin({ azureWhisperDeployment: 'stt' }))).toMatchObject({ ok: true, status: 200 });
    });

    it('still passes a 400 about the silent clip', async () => {
        answerUploads(() => reply(400, { error: { message: 'Audio file is too short.' } }));
        expect(await row(plugin({ azureWhisperDeployment: 'whisper' }))).toMatchObject({ ok: true, status: 400 });
    });

    it('reports an unreachable endpoint as a failed row', async () => {
        answerUploads(() => { throw new Error('offline'); });
        expect(await row(plugin({ azureWhisperDeployment: 'whisper' }))).toMatchObject({ ok: false, status: 0 });
    });

    it('probes a gpt transcribe deployment with its model and api-version', async () => {
        mockRequestUrl.mockResolvedValue(reply(200, {}));
        const result = await row(plugin({ azureWhisperDeployment: 'gpt-4o-transcribe' }));
        expect(result?.notice).toBeUndefined();
        const probe = sent().find(s => s.url.includes('/audio/transcriptions'));
        expect(probe?.url).toContain('api-version=2025-04-01-preview');
        expect(field(probe!.body, 'model')).toBe('gpt-4o-transcribe');
    });
});

describe('Azure settings', () => {
    async function note(patch: Record<string, unknown>) {
        const { plugin: p } = await makeSettingsPlugin(DEPS, {
            serviceType: 'cloud', cloudServiceType: 'azure-claude', azureFirstMode: true,
            azureOpenAIEndpoint: OAI, azureApiKey: 'k', ...patch,
        });
        const el = document.createElement('div');
        new LLMSettingsSection(p as never, el, { display: vi.fn() } as never).display();
        await flushRender();
        const found = el.querySelector<HTMLElement>('.ai-organiser-azure-transcription-note');
        expect(found).not.toBeNull();
        return found!.textContent ?? '';
    }

    it('prompts for setup when no deployment is named', async () => {
        expect(await note({})).toBe(en.settings.llm.azure.transcriptionDeploymentNeeded);
    });

    it('warns about a Whisper deployment', async () => {
        expect(await note({ azureWhisperDeployment: 'whisper' })).toContain('2026-12-15');
    });

    it('says nothing for a gpt transcribe deployment', async () => {
        expect(await note({ azureWhisperDeployment: 'gpt-4o-transcribe' })).toBe('');
    });
});

describe('Azure upload shape', () => {
    // Braces: a returned function would run as a cleanup hook, and the mock is one.
    beforeEach(() => { mockRequestUrl.mockResolvedValue(reply(200, { text: 'hi' })); });

    it('sends a Whisper deployment exactly the Whisper shape, once', async () => {
        mockRequestUrl.mockResolvedValue(reply(400, { error: { message: 'response_format is wrong' } }));
        await transcribeAudioFromData(AUDIO, 'a.mp3', azureOptions('whisper'));
        expect(sent()).toHaveLength(1);
        expect(sent()[0].url).toContain('api-version=2024-10-21');
        expect(field(sent()[0].body, 'response_format')).toBe('verbose_json');
        expect(field(sent()[0].body, 'model')).toBeUndefined();
    });

    it('sends a gpt transcribe deployment json, its model and the newer api-version', async () => {
        const result = await transcribeAudioFromData(AUDIO, 'a.mp3', azureOptions('gpt-4o-mini-transcribe'));
        expect(result).toMatchObject({ success: true, transcript: 'hi' });
        expect(result.segments).toBeUndefined();
        expect(sent()[0].url).toContain('/deployments/gpt-4o-mini-transcribe/');
        expect(sent()[0].url).toContain('api-version=2025-04-01-preview');
        expect(field(sent()[0].body, 'response_format')).toBe('json');
        expect(field(sent()[0].body, 'model')).toBe('gpt-4o-mini-transcribe');
    });

    it('keeps a user api-version pin for a gpt transcribe deployment', () => {
        const settings = plugin({
            azureWhisperDeployment: 'gpt-4o-transcribe', azureApiVersionOverride: { whisper: '2030-05-05' },
        }).settings;
        expect(getWhisperEndpoint(settings)).toContain('api-version=2030-05-05');
    });

    it.each([
        'response_format \'verbose_json\' is not compatible with model',
        'This model is not supported with this API version.',
    ])('resends a custom-named deployment when refused: %s', async message => {
        mockRequestUrl.mockResolvedValueOnce(reply(400, { error: { message } }));
        const result = await transcribeAudioFromData(AUDIO, 'a.mp3', azureOptions('stt'));
        expect(result).toMatchObject({ success: true, transcript: 'hi' });
        expect(sent().map(s => field(s.body, 'response_format'))).toEqual(['verbose_json', 'json']);
        expect(sent()[1].url).toContain('api-version=2025-04-01-preview');
        expect(field(sent()[1].body, 'model')).toBe('stt');
    });

    it('starts no resend once the time limit is spent', async () => {
        const now = vi.spyOn(Date, 'now').mockReturnValue(0);
        mockRequestUrl.mockImplementation(async () => {
            now.mockReturnValue(600000);
            return reply(400, { error: { message: 'bad response_format' } });
        });
        await transcribeAudioFromData(AUDIO, 'a.mp3', azureOptions('stt'));
        expect(sent()).toHaveLength(1);
    });

    it('returns an error result, never a rejection, when the probe cannot be sent', async () => {
        mockRequestUrl.mockRejectedValue(new Error('offline'));
        const result = await probeTranscriptionUpload(new ArrayBuffer(0), azureOptions('whisper'), 1000);
        expect(result).toEqual({ ok: false, error: 'offline' });
    });

    it('does not resend a custom-named deployment for an unrelated 400', async () => {
        mockRequestUrl.mockResolvedValue(reply(400, { error: { message: 'Audio file is too short.' } }));
        await transcribeAudioFromData(AUDIO, 'a.mp3', azureOptions('stt'));
        expect(sent()).toHaveLength(1);
    });
});

describe('a deleted deployment', () => {
    const app = { vault: { readBinary: async () => AUDIO.buffer.slice(0) } } as unknown as App;
    const file = { name: 'a.mp3', extension: 'mp3', stat: { size: AUDIO.byteLength } } as unknown as TFile;
    // Braces: a returned function would run as a cleanup hook, and the mock is one.
    beforeEach(() => { mockRequestUrl.mockResolvedValue(reply(404, NOT_FOUND)); });

    it.each([
        ['a vault file', () => transcribeAudio(app, file, azureOptions('whisper'))],
        ['raw data', () => transcribeAudioFromData(AUDIO, 'a.mp3', azureOptions('whisper'))],
    ])('returns the guidance code for %s', async (_label, run) => {
        expect(GUIDANCE_CODES).toContain('azure-transcription-deployment-missing');
        const result = await run();
        expect(result).toMatchObject({ success: false, errorCode: 'azure-transcription-deployment-missing' });
        expect(result.error).toContain(MISSING);
        expect(result.error).toContain('Fast Transcription');
        expect(result.error).toContain('gpt-4o-transcribe');
        expect(result.error).toContain('"whisper"');
    });

    it('leaves other Azure errors as they were', async () => {
        mockRequestUrl.mockResolvedValue(reply(401, { error: { code: '401', message: 'denied' } }));
        const result = await transcribeAudioFromData(AUDIO, 'a.mp3', azureOptions('whisper'));
        expect(result.errorCode).toBeUndefined();
        expect(result.error).toBe('API error (401): {"error":{"code":"401","message":"denied"}}');
    });
});

describe('non-Azure transcription is byte-identical', () => {
    const body = (model: string) => [
        '------FormBoundaryi', 'Content-Disposition: form-data; name="file"; filename="a.mp3"', 'Content-Type: audio/mpeg', '',
        'AUDIO',
        '------FormBoundaryi', 'Content-Disposition: form-data; name="model"', '', model,
        '------FormBoundaryi', 'Content-Disposition: form-data; name="response_format"', '', 'verbose_json',
        '------FormBoundaryi', 'Content-Disposition: form-data; name="language"', '', 'en',
        '------FormBoundaryi--', '',
    ].join('\r\n');

    it.each([
        ['openai', 'https://api.openai.com/v1/audio/transcriptions', 'whisper-1'],
        ['groq', 'https://api.groq.com/openai/v1/audio/transcriptions', 'whisper-large-v3'],
    ] as const)('pins the %s request and its errors', async (provider, url, model) => {
        vi.spyOn(Math, 'random').mockReturnValue(0.5); // (0.5).toString(36) -> "0.i"
        const failure = { error: { code: 'model_not_found', message: 'response_format: model does not exist' } };
        mockRequestUrl.mockResolvedValue(reply(400, failure));
        const result = await transcribeAudioFromData(AUDIO, 'a.mp3', { provider, apiKey: 'K', language: 'en' });
        expect(sent()).toEqual([{
            url,
            headers: { Authorization: 'Bearer K', 'Content-Type': 'multipart/form-data; boundary=----FormBoundaryi' },
            body: body(model),
        }]);
        expect(result).toEqual({ success: false, error: `API error (400): ${JSON.stringify(failure)}` });
    });
});
