// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useOwnAddresses, ownAddress } from '../src/services/adapters/ownAddress';
import { probeTranscriptionUpload, transcribeAudioFromData } from '../src/services/audioTranscriptionService';
import { GeminiTtsEngine } from '../src/services/tts/ttsEngine';
import { GptAudioTtsEngine } from '../src/services/tts/gptAudioTtsEngine';
import { processYouTubeWithGemini } from '../src/services/youtubeService';
import { getLlmEnhancementProvider } from '../src/services/audioNarration/llmEnhancerProvider';
import { fetchLiveModels } from '../src/services/adapters/dynamicModelService';
import { GeminiEmbeddingService } from '../src/services/embeddings/geminiEmbeddingService';
import { transcriptionRecipient } from '../src/services/meetingPipeline/meetingEgress';

const GATE = 'https://proxy.example.test/v1';
const set = (cloudServiceType: string, cloudEndpoint: string) => useOwnAddresses(() => ({ cloudServiceType, cloudEndpoint }));
const called: string[] = [];
let status = 400;
vi.mock('obsidian', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    requestUrl: (p: { url: string }) => {
        called.push(p.url);
        return Promise.resolve({ status, headers: {}, text: '{}', json: {}, arrayBuffer: new ArrayBuffer(0) });
    },
}));

beforeEach(() => { called.length = 0; status = 400; });
afterEach(() => { useOwnAddresses(() => undefined); vi.restoreAllMocks(); });

const quietly = async (run: () => Promise<unknown>) => { try { await run(); } catch { /* the refused answer */ } };

describe('the address a person set is the one that is called', () => {
    const cases: Array<[string, string, string, () => Promise<unknown>]> = [
        ['recordings, OpenAI', 'openai', `${GATE}/audio/transcriptions`, () => probeTranscriptionUpload(new ArrayBuffer(8), { provider: 'openai', apiKey: 'k' }, 1000)],
        ['speech, GPT audio', 'openai', `${GATE}/chat/completions`, () => new GptAudioTtsEngine('k', 'm').synthesizeChunk('hello', 'alloy')],
        ['speech, Gemini', 'gemini', `${GATE}/models/m:generateContent?key=k`, () => new GeminiTtsEngine('k', 'm').synthesizeChunk('hello', 'Charon')],
        ['video, Gemini', 'gemini', `${GATE}/models/gemini-flash-latest:generateContent?key=k`, () => processYouTubeWithGemini({ url: 'https://youtu.be/abcdefghijk', apiKey: 'k', model: 'gemini-flash-latest' }, { mode: 'transcript', prompt: 'p' } as never)],
        ['search, Gemini', 'gemini', `${GATE}/models/m:embedContent?key=k`, () => new GeminiEmbeddingService({ apiKey: 'k', model: 'm' }).generateEmbedding('text')],
        ['search, Gemini, many at once', 'gemini', `${GATE}/models/m:batchEmbedContents?key=k`, () => new GeminiEmbeddingService({ apiKey: 'k', model: 'm' }).batchGenerateEmbeddings(['a', 'b'])],
        ['narration, Claude', 'claude', `${GATE}/messages`, () => getLlmEnhancementProvider('haiku').enhance({} as never, 'text', 'k', { noteTitle: 'n', chunkIndex: 1, chunkTotal: 1, prevSectionTitle: '', nextSectionTitle: '' } as never)],
        ['narration, Gemini', 'gemini', `${GATE}/models/gemini-flash-latest:generateContent`, () => getLlmEnhancementProvider('gemini').enhance({} as never, 'text', 'k', { noteTitle: 'n', chunkIndex: 1, chunkTotal: 1, prevSectionTitle: '', nextSectionTitle: '' } as never)],
        ['model list, OpenAI', 'openai', `${GATE}/models`, () => fetchLiveModels('openai', 'k')],
        ['model list, Claude', 'claude', `${GATE}/models`, () => fetchLiveModels('claude', 'k')],
    ];
    it.each(cases)('%s', async (_name, company, expected, run) => {
        set(company, company === 'claude' ? `${GATE}/messages` : `${GATE}/chat/completions`);
        await quietly(run);
        // The video's own page carries no key and no words.
        expect(called.filter((u) => !u.startsWith('https://proxy.example.test/') && !u.startsWith('https://www.youtube.com/watch'))).toEqual([]);
        expect(called).toContain(expected);
    });

    it('keeps the usual address when none is set, or another company is the main AI', () => {
        set('openai', 'https://api.openai.com/v1/chat/completions');
        expect(ownAddress('openai', '/models')).toBeUndefined();
        set('claude', `${GATE}/messages`);
        expect(ownAddress('openai', '/models')).toBeUndefined();
    });

    it('a gateway without recordings says so, and nothing goes to OpenAI', async () => {
        status = 404;
        set('openai', `${GATE}/chat/completions`);
        const result = await transcribeAudioFromData(new Uint8Array(8), 'a.mp3', { provider: 'openai', apiKey: 'k' });
        expect(called).toEqual([`${GATE}/audio/transcriptions`]);
        expect(result.errorCode).toBe('ai-address-no-recordings');
    });

    it('GPT audio speech is checked again when the address changes', () => {
        set('openai', `${GATE}/chat/completions`);
        expect(new GptAudioTtsEngine('k', 'm').use('read-aloud', 'alloy').address).toBe(`${GATE}/chat/completions`);
        useOwnAddresses(() => undefined);
        expect(new GptAudioTtsEngine('k', 'm').use('read-aloud', 'alloy').address).toBe('');
    });

    it('a meeting recording asks consent for the gateway, not for OpenAI', () => {
        set('openai', `${GATE}/chat/completions`);
        expect(transcriptionRecipient({ provider: 'openai' })?.host).toBe('proxy.example.test');
    });
});
