// @vitest-environment happy-dom
/**
 * MAI-Transcribe opt-in for Azure Speech: the request definition (byte-identical when off), the MAI request, the phrase list,
 * the one-retry fallback and its once-per-generation latch, and the egress descriptor.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const mockRequestUrl = vi.fn();
const notices: string[] = [];
vi.mock('obsidian', async () => {
    const actual = await vi.importActual<Record<string, unknown>>('./mocks/obsidian');
    return {
        ...actual,
        requestUrl: (...args: unknown[]) => mockRequestUrl(...args),
        Notice: class { constructor(m: string) { notices.push(m); } },
    };
});

import { AzureSpeechDiarizationAdapter, withOneBasedSpeakers } from '../src/services/diarization/azureSpeechDiarizationAdapter';
import { buildFastDefinition } from '../src/services/audioTranscriptionService';
import {
    buildPhraseList, isMaiUnavailable, MaiAvailability, MAI_PHRASE_WORD_CAP, maiLocale, resolveSpeechModelRequest,
} from '../src/services/azure/speechModel';
import { AZURE_SPEECH_MAI_MODEL } from '../src/core/azureDefaults';
import { PLUGIN_SECRET_IDS } from '../src/core/secretIds';
import { migrateOldSettings, DEFAULT_SETTINGS } from '../src/core/settings';

const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'azureSpeech', 'fast-transcription-2speaker.json'), 'utf-8'));
const EP = 'https://res.cognitiveservices.azure.com';

function makePlugin(overrides: Record<string, unknown> = {}): any {
    return {
        settings: {
            cloudServiceType: 'azure-claude', azureSpeechEndpoint: EP, azureSpeechRegion: 'swedencentral', azureSpeechVoice: 'v',
            azureSpeechMaxSpeakers: 4, azureSpeechRequired: false, azureApiKey: '',
            azureSpeechModel: 'default', azureSpeechGlossary: [], meetingMyNames: [],
            ...overrides,
        },
        t: { guidance: { 'azure-speech-mai-unavailable': { message: 'MAI unavailable.', nextStep: 'Use the default.' }, unknown: { message: 'x', nextStep: 'y' } } },
        secretStorageService: {
            isAvailable: () => true,
            getSecret: async (id: string) => (id === PLUGIN_SECRET_IDS.AZURE_SPEECH ? 'KEY' : null),
            resolveApiKey: async () => null,
        },
    };
}
const ok = (json: unknown): any => ({ status: 200, text: JSON.stringify(json), json, headers: {}, arrayBuffer: new ArrayBuffer(0) });
const fail = (status: number, text: string): any => ({ status, text, json: null, headers: {}, arrayBuffer: new ArrayBuffer(0) });
const definitionOf = (call: { body: ArrayBuffer }): Record<string, unknown> => {
    const text = new TextDecoder().decode(call.body);
    const m = /name="definition"\r\nContent-Type: application\/json\r\n\r\n(\{.*?\})\r\n/s.exec(text);
    return JSON.parse(m![1]) as Record<string, unknown>;
};
const app: any = { vault: {} };
const audio = (): ArrayBuffer => new ArrayBuffer(2048);

describe('request definition: off is byte-identical', () => {
    it('default, no diarization, no locale: an empty definition', () => {
        expect(JSON.stringify(buildFastDefinition({}))).toBe('{}');
    });
    it('default with diarization and locale: exactly the old shape and key order', () => {
        const d = buildFastDefinition({ locales: ['en-US'], diarization: { enabled: true, maxSpeakers: 4 } });
        expect(JSON.stringify(d)).toBe('{"locales":["en-US"],"diarization":{"enabled":true,"maxSpeakers":4}}');
    });
    it('a glossary and names never reach a default request', async () => {
        mockRequestUrl.mockReset();
        mockRequestUrl.mockResolvedValueOnce(ok(FIXTURE));
        const a = new AzureSpeechDiarizationAdapter(makePlugin({ azureSpeechGlossary: ['Kubernetes'], meetingMyNames: ['Louis'] }));
        await a.transcribeWithDiarization(app, audio(), { languageHint: 'en' });
        expect(JSON.stringify(definitionOf(mockRequestUrl.mock.calls[0][0]))).toBe('{"locales":["en-US"],"diarization":{"enabled":true,"maxSpeakers":4}}');
    });
});

describe('MAI request', () => {
    it('is enhancedMode with clean style, no maxSpeakers, short locale, phrases', () => {
        const d = buildFastDefinition({
            locales: ['en'], diarization: { enabled: true, maxSpeakers: 0 },
            enhanced: { model: AZURE_SPEECH_MAI_MODEL, transcribeStyle: 'clean', timestamps: 'segment' }, phrases: ['Louis', 'Kubernetes'],
        });
        expect(d).toEqual({
            locales: ['en'],
            enhancedMode: { enabled: true, model: 'MAI-Transcribe-2.5', modelOptions: { transcribeStyle: 'clean', timestamps: 'segment' } },
            diarization: { enabled: true },
            phraseList: { phrases: ['Louis', 'Kubernetes'] },
        });
    });
    it('sends no locale when none is known, and no phraseList when there are no phrases', () => {
        const d = buildFastDefinition({ enhanced: { model: 'm', transcribeStyle: 'clean', timestamps: 'segment' }, phrases: [] });
        expect(d).not.toHaveProperty('locales');
        expect(d).not.toHaveProperty('phraseList');
    });
    it('maiLocale shortens a locale', () => {
        expect(maiLocale('en-US')).toBe('en');
        expect(maiLocale(null)).toBeNull();
    });
    it('the adapter sends MAI when selected, names and glossary de-duplicated', async () => {
        mockRequestUrl.mockReset();
        mockRequestUrl.mockResolvedValueOnce(ok(FIXTURE));
        const a = new AzureSpeechDiarizationAdapter(makePlugin({ azureSpeechModel: 'mai-transcribe', azureSpeechGlossary: ['louis', 'Kubernetes'], meetingMyNames: ['Louis'] }));
        const r = await a.transcribeWithDiarization(app, audio(), { languageHint: 'en' });
        expect(r.ok && r.value.model).toBe('mai-transcribe');
        const def = definitionOf(mockRequestUrl.mock.calls[0][0]);
        expect(def.enhancedMode).toBeTruthy();
        expect(def.diarization).toEqual({ enabled: true });
        expect(def.phraseList).toEqual({ phrases: ['Louis', 'Kubernetes'] });
        expect(def.locales).toEqual(['en']);
    });
});

describe('phrase list', () => {
    it('trims, de-duplicates case-insensitively, drops empties, names first', () => {
        expect(buildPhraseList(['Louis', ' '], ['louis', ' Azure ', ''])).toEqual(['Louis', 'Azure']);
    });
    it('caps at the word limit by whole terms', () => {
        const big = Array.from({ length: MAI_PHRASE_WORD_CAP + 50 }, (_, i) => `w${i}`);
        expect(buildPhraseList([], big)).toHaveLength(MAI_PHRASE_WORD_CAP);
    });
    it('resolve: default gives no request, MAI gives the request', () => {
        const base = { azureSpeechGlossary: ['x'], meetingMyNames: ['y'] };
        expect(resolveSpeechModelRequest({ ...base, azureSpeechModel: 'default' })).toEqual({});
        expect(resolveSpeechModelRequest({ ...base, azureSpeechModel: 'mai-transcribe' }).phrases).toEqual(['y', 'x']);
    });
});

describe('fallback and latch', () => {
    const UNSUPPORTED = 'The enhancedMode model MAI-Transcribe-2.5 is not supported in this region.';
    beforeEach(() => { mockRequestUrl.mockReset(); notices.length = 0; });

    it('recognises only a model-or-region 4xx', () => {
        expect(isMaiUnavailable(`http-400: ${UNSUPPORTED}`)).toBe(true);
        expect(isMaiUnavailable('http-401: Access denied')).toBe(false);
        expect(isMaiUnavailable('http-429: slow down')).toBe(false);
        expect(isMaiUnavailable('timeout')).toBe(false);
        expect(isMaiUnavailable('http-400: audio too short')).toBe(false);
    });

    it('one retry on the default model, one notice, and the next call skips MAI', async () => {
        const plugin = makePlugin({ azureSpeechModel: 'mai-transcribe' });
        const a = new AzureSpeechDiarizationAdapter(plugin);
        mockRequestUrl.mockResolvedValueOnce(fail(400, UNSUPPORTED)).mockResolvedValueOnce(ok(FIXTURE)).mockResolvedValueOnce(ok(FIXTURE));
        const r1 = await a.transcribeWithDiarization(app, audio());
        expect(r1.ok && r1.value.model).toBe('default');
        expect(mockRequestUrl).toHaveBeenCalledTimes(2);
        expect(definitionOf(mockRequestUrl.mock.calls[1][0])).not.toHaveProperty('enhancedMode');
        expect(notices).toHaveLength(1);
        await a.transcribeWithDiarization(app, audio());
        expect(mockRequestUrl).toHaveBeenCalledTimes(3);
        expect(definitionOf(mockRequestUrl.mock.calls[2][0])).not.toHaveProperty('enhancedMode');
        expect(notices).toHaveLength(1);
    });

    it('a 401 is not a model problem: no retry, no notice', async () => {
        const a = new AzureSpeechDiarizationAdapter(makePlugin({ azureSpeechModel: 'mai-transcribe' }));
        mockRequestUrl.mockResolvedValueOnce(fail(401, 'Access denied'));
        const r = await a.transcribeWithDiarization(app, audio());
        expect(r.ok).toBe(false);
        expect(mockRequestUrl).toHaveBeenCalledTimes(1);
        expect(notices).toHaveLength(0);
    });

    it('switching the model away and back starts a new generation that retries MAI', () => {
        const av = new MaiAvailability();
        av.observe({ azureSpeechModel: 'mai-transcribe', azureSpeechEndpoint: EP });
        expect(av.markUnavailable()).toBe(true);
        expect(av.markUnavailable()).toBe(false); // single-flight: the second caller shows no notice
        av.observe({ azureSpeechModel: 'default', azureSpeechEndpoint: EP });
        av.observe({ azureSpeechModel: 'mai-transcribe', azureSpeechEndpoint: EP });
        expect(av.isUnavailable()).toBe(false);
    });

    it('a changed endpoint retries MAI', () => {
        const av = new MaiAvailability();
        av.observe({ azureSpeechModel: 'mai-transcribe', azureSpeechEndpoint: EP });
        av.markUnavailable();
        av.observe({ azureSpeechModel: 'mai-transcribe', azureSpeechEndpoint: 'https://other.cognitiveservices.azure.com' });
        expect(av.isUnavailable()).toBe(false);
    });
});

describe('response mapping', () => {
    it('0-based MAI speakers are shifted to Speaker 1.., 1-based ones untouched', () => {
        const zero = { phrases: [{ speaker: 0, offsetMilliseconds: 0, durationMilliseconds: 1, text: 'a' }, { speaker: 1, offsetMilliseconds: 1, durationMilliseconds: 1, text: 'b' }] };
        expect(withOneBasedSpeakers(zero).phrases!.map((p) => p.speaker)).toEqual([1, 2]);
        const one = { phrases: [{ speaker: 1, offsetMilliseconds: 0, durationMilliseconds: 1, text: 'a' }] };
        expect(withOneBasedSpeakers(one)).toBe(one);
    });
});

describe('settings', () => {
    it('default is the Azure default model with an empty glossary', () => {
        expect(DEFAULT_SETTINGS.azureSpeechModel).toBe('default');
        expect(DEFAULT_SETTINGS.azureSpeechGlossary).toEqual([]);
    });
    it('migration coerces junk', () => {
        const s = migrateOldSettings({ azureSpeechModel: 'gpt', azureSpeechGlossary: ['a', 3, ' ', ' b '] } as never) as unknown as { azureSpeechModel: string; azureSpeechGlossary: string[] };
        expect(s.azureSpeechModel).toBe('default');
        expect(s.azureSpeechGlossary).toEqual(['a', 'b']);
    });
});

describe('audit fixes', () => {
    it('a 400 that only names enhancedMode as a malformed field is not a model fallback', () => {
        expect(isMaiUnavailable('http-400: invalid value for enhancedMode.modelOptions.timestamps')).toBe(false);
        expect(isMaiUnavailable('http-400: enhancedMode is not supported in this region')).toBe(true);
    });
    it('a null phrase in a MAI response does not throw', () => {
        expect(() => withOneBasedSpeakers({ phrases: [null, { speaker: 0, offsetMilliseconds: 0, durationMilliseconds: 1, text: 'a' }] } as never)).not.toThrow();
    });
});

describe('audit round 2', () => {
    it('a failure from before a settings change does not mark the new generation unavailable', () => {
        const av = new MaiAvailability();
        const g1 = av.observe({ azureSpeechModel: 'mai-transcribe', azureSpeechEndpoint: EP });
        const g2 = av.observe({ azureSpeechModel: 'mai-transcribe', azureSpeechEndpoint: 'https://example-resource.cognitiveservices.azure.com' });
        expect(av.markUnavailable(g1)).toBe(false);
        expect(av.isUnavailable()).toBe(false);
        expect(av.markUnavailable(g2)).toBe(true);
    });
});

describe('word timing for split parts', () => {
    it('a split part asks MAI for word timestamps; an ordinary request stays on segment', async () => {
        mockRequestUrl.mockReset();
        mockRequestUrl.mockResolvedValue(ok(FIXTURE));
        const a = new AzureSpeechDiarizationAdapter(makePlugin({ azureSpeechModel: 'mai-transcribe' }));
        await a.transcribeWithDiarization(app, audio(), { timestamps: 'word' });
        await a.transcribeWithDiarization(app, audio());
        const opt = (i: number) => ((definitionOf(mockRequestUrl.mock.calls[i][0]).enhancedMode as { modelOptions: { timestamps: string } }).modelOptions.timestamps);
        expect(opt(0)).toBe('word');
        expect(opt(1)).toBe('segment');
    });
});
