// @vitest-environment happy-dom
/** The check, with the real services and recorded requests: what is sent where, with which key, and what an answer counts for. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
const http = vi.hoisted(() => vi.fn());
vi.mock('obsidian', async () => ({ ...await import('./mocks/obsidian'), requestUrl: http }));

import { PLUGIN_SECRET_IDS as OWN, PROVIDER_TO_SECRET_ID } from '../src/core/secretIds';
import type AIOrganiserPlugin from '../src/main';
import { EMBEDDING_DEFAULT_MODEL } from '../src/services/embeddings/embeddingRegistry';
import { askNow, askOf, checkJobs, type Checked } from '../src/services/aiCheck';
import { listenToAi } from '../src/services/aiHeard';
import type { AiJobId } from '../src/services/aiJobs';
import { AZURE, AZURE_KEYS, keyOf, own, SPEECH, started } from './helpers/aiPerson';

interface Sent { url: string; method?: string; headers?: Record<string, string>; body?: string | ArrayBuffer }
interface Reply { status: number; json?: unknown; text?: string; arrayBuffer?: ArrayBuffer }
const never = new AbortController().signal;
const reply = (r: Reply) => ({ headers: {}, arrayBuffer: new ArrayBuffer(0), ...r, json: r.json ?? {}, text: r.text ?? JSON.stringify(r.json ?? {}) });
const TEXT_OK = { choices: [{ message: { content: 'ok' } }], content: [{ type: 'text', text: 'ok' }], text: 'ok' };
const pcm = 'AAAA';

/** Every service answers in its own form. */
function good(req: Sent): Reply {
    const { url } = req;
    if (url.includes('generateContent') || url.includes(':generate')) {
        return { status: 200, json: { candidates: [{ finishReason: 'STOP', content: { parts: [{ inlineData: { data: pcm, mimeType: 'audio/L16;rate=24000' } }] } }] } };
    }
    if (url.includes('embed')) {
        const vector = [0.1, 0.2];
        return { status: 200, json: { data: [{ embedding: vector, index: 0 }], embedding: { values: vector }, embeddings: [{ values: vector }] } };
    }
    if (url.includes('tts.speech')) return { status: 200, arrayBuffer: new Uint8Array([1, 0, 1, 0]).buffer };
    if (url.includes('transcriptions:transcribe')) return { status: 200, json: { combinedPhrases: [], phrases: [] } };
    if (url.includes('deepgram')) return { status: 200, json: { results: { utterances: [] } } };
    if (url.includes('tavily') || url.includes('brightdata')) return { status: 200, json: { results: [], organic: [] } };
    return { status: 200, json: TEXT_OK };
}
let answer: (req: Sent) => Reply | Promise<Reply> = good;
beforeEach(() => {
    http.mockReset();
    answer = good;
    http.mockImplementation(async (req: Sent) => reply(await answer(req)));
});
const sent = (): Sent[] => http.mock.calls.map((call) => call[0] as Sent);
const host = (req: Sent): string => new URL(req.url).host;
const check = async (p: AIOrganiserPlugin, ...jobs: AiJobId[]): Promise<Checked> => {
    const r = await checkJobs(p, jobs, never);
    if (!r.ok) throw new Error(r.error);
    return r.value;
};
const resultOf = async (p: AIOrganiserPlugin, job: AiJobId) => { const ask = await askOf(p, job); return ask && p.aiHeard.of(ask.use); };
const bodyText = (req: Sent): string => (typeof req.body === 'string' ? req.body : new TextDecoder().decode(req.body));

describe('what is sent', () => {
    it.each<[string, AiJobId, Parameters<typeof started>[0], string, string]>([
        ['texts', 'text', { settings: { cloudServiceType: 'openai' }, secrets: keyOf('openai') }, 'api.openai.com', 'KEY-openai'],
        ['recordings with OpenAI', 'recordings', { secrets: keyOf('openai') }, 'api.openai.com', 'KEY-openai'],
        ['recordings with Groq', 'recordings', { settings: { audioTranscriptionProvider: 'groq' }, secrets: keyOf('groq') }, 'api.groq.com', 'KEY-groq'],
        ['recordings with Azure speech', 'recordings', { settings: { ...AZURE, ...SPEECH }, secrets: AZURE_KEYS }, 'a.cognitiveservices.azure.com', `KEY-${OWN.AZURE_AI_FOUNDRY}`],
        ['speakers with Deepgram', 'speakers', { settings: { audioDiarisationProvider: 'deepgram' }, secrets: own(OWN.DEEPGRAM) }, 'api.deepgram.com', `KEY-${OWN.DEEPGRAM}`],
        ['speakers with Azure speech', 'speakers', { settings: { ...AZURE, ...SPEECH, audioDiarisationProvider: 'azure-speech' }, secrets: AZURE_KEYS }, 'a.cognitiveservices.azure.com', `KEY-${OWN.AZURE_AI_FOUNDRY}`],
        ['search', 'search', { settings: { embeddingProvider: 'gemini', embeddingModel: 'x' }, secrets: keyOf('gemini') }, 'generativelanguage.googleapis.com', 'KEY-gemini'],
        ['read aloud in Azure', 'read-aloud', { settings: { ...AZURE, ...SPEECH }, secrets: AZURE_KEYS }, 'swedencentral.tts.speech.microsoft.com', `KEY-${OWN.AZURE_AI_FOUNDRY}`],
        ['read aloud with Gemini', 'read-aloud', { secrets: keyOf('gemini') }, 'generativelanguage.googleapis.com', 'KEY-gemini'],
        ['research with Tavily', 'web-research', { settings: { researchProvider: 'tavily' }, secrets: own(OWN.RESEARCH_TAVILY_API_KEY) }, 'api.tavily.com', `KEY-${OWN.RESEARCH_TAVILY_API_KEY}`],
    ])('%s: one request to its own address with its own key, and then it counts as working', async (_name, job, who, where, key) => {
        const p = await started(who);
        const { told } = await check(p, job);
        expect(sent().map(host)).toEqual([where]);
        expect(sent()[0].url + JSON.stringify(sent()[0].headers) + bodyText(sent()[0])).toContain(key);
        expect(told.get(job)).toBeNull();
        expect(await resultOf(p, job)).toMatchObject({ at: expect.any(Number) as number });
        expect((await resultOf(p, job))?.failure).toBeUndefined();
    });
    it('Google: the present search model, in the size that the index expects; a refusal that is not JSON keeps its status', async () => {
        const p = await started({ settings: { embeddingProvider: 'gemini', embeddingModel: EMBEDDING_DEFAULT_MODEL.gemini }, secrets: keyOf('gemini') });
        await check(p, 'search');
        expect(JSON.parse(bodyText(sent()[0]))).toMatchObject({ outputDimensionality: 768 });
        expect(sent()[0].url).toContain('/models/gemini-embedding-');
        http.mockImplementation(async () => ({ status: 403, headers: {}, text: '<html>', get json(): unknown { throw new SyntaxError('<'); } }));
        expect((await check(p, 'search')).told.get('search')).toBe('no-access');
    });
    it('separating voices is really asked for', async () => {
        await check(await started({ settings: { ...AZURE, ...SPEECH, audioDiarisationProvider: 'azure-speech' }, secrets: AZURE_KEYS }), 'speakers');
        expect(bodyText(sent()[0])).toContain('diarization');
    });
    it('jobs with an equal request are asked once, and both know it', async () => {
        const p = await started({ settings: { audioNarrationVoice: 'Charon', newsletterPodcastVoice: 'Charon' }, secrets: keyOf('gemini') });
        const { told } = await check(p, 'read-aloud', 'podcast');
        expect(sent()).toHaveLength(1);
        expect([...told.keys()].sort()).toEqual(['podcast', 'read-aloud']);
        p.settings.newsletterPodcastVoice = 'Kore';
        expect(await resultOf(p, 'podcast')).toBeNull(); // another voice was never heard
        expect(await resultOf(p, 'read-aloud')).not.toBeNull();
    });
});

describe('what an answer counts for', () => {
    it.each<[string, AiJobId, Parameters<typeof started>[0]]>([
        ['YouTube', 'youtube', { settings: { cloudServiceType: 'openai' }, secrets: keyOf('gemini') }],
        ['research with Claude', 'web-research', { settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') }],
        ['PDFs with a second company', 'pdf', { settings: { cloudServiceType: 'openai' }, secrets: keyOf('claude') }],
    ])('%s: "ping" proves only the key, so no tick; a refused key is told', async (_name, job, who) => {
        const p = await started(who);
        expect((await check(p, job)).told.size).toBe(0);
        expect(await resultOf(p, job)).toBeNull();
        answer = () => ({ status: 401, text: '{"error":{"message":"invalid x-api-key"}}' });
        expect((await check(p, job)).told.get(job)).toBe('key-refused');
        answer = () => ({ status: 404, text: '{"error":{"message":"model not found"}}' }); // says nothing about reading a video
        http.mockClear();
        expect((await check(p, job)).told.size).toBe(0);
    });
    it('pictures and PDFs of the main AI are not asked', async () => {
        const p = await started({ settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') });
        await check(p, 'pictures', 'pdf');
        expect(sent()).toHaveLength(0);
    });
    it('a company that does not like the silence is neither good nor bad', async () => {
        const p = await started({ secrets: keyOf('openai') });
        answer = () => ({ status: 400, text: '{"error":{"message":"audio too quiet"}}' });
        expect((await check(p, 'recordings')).told.size).toBe(0);
        expect(await resultOf(p, 'recordings')).toBeNull();
    });
    it.each<[number, string]>([[401, 'key-refused'], [429, 'busy'], [500, 'busy']])('search: %i is %s', async (status, failure) => {
        const p = await started({ secrets: keyOf('openai') });
        answer = () => ({ status, text: '{"error":{"message":"no"}}' });
        expect((await check(p, 'search')).told.get('search')).toBe(failure);
    });
    it('an answer that comes after the key was changed counts for the old key', async () => {
        const p = await started({ settings: { cloudServiceType: 'openai' }, secrets: keyOf('openai') });
        const stop = listenToAi((use, failure) => { void p.aiHeard.note(use, failure); });
        const old = await askOf(p, 'text');
        let arrive = (): void => undefined;
        answer = () => new Promise((resolve) => { arrive = () => resolve({ status: 200, json: TEXT_OK }); });
        const running = check(p, 'text');
        await vi.waitFor(() => expect(sent()).toHaveLength(1));
        await p.secretStorageService.setSecret(PROVIDER_TO_SECRET_ID.openai as string, 'NEW');
        await (p as unknown as { initializeLLMService(): Promise<void> }).initializeLLMService();
        arrive();
        await running;
        stop();
        expect(old && await p.aiHeard.of(old.use)).not.toBeNull();
        expect((await askOf(p, 'text'))?.use.key).not.toBe(old?.use.key);
        expect(await resultOf(p, 'text')).toBeNull();
    });
});

describe('stopping', () => {
    it('asks nothing more and notes nothing for what did not answer', async () => {
        const p = await started({ settings: { audioDiarisationProvider: 'deepgram' }, secrets: { ...keyOf('openai'), ...keyOf('gemini'), ...own(OWN.DEEPGRAM) } });
        const run = new AbortController();
        answer = () => new Promise(() => undefined);
        const running = checkJobs(p, ['text', 'recordings', 'speakers', 'search', 'read-aloud'], run.signal);
        await vi.waitFor(() => expect(sent()).toHaveLength(2)); // two at a time
        run.abort();
        const done = await running;
        expect(done.ok && done.value.told.size).toBe(0);
        expect(sent()).toHaveLength(2);
        expect(await resultOf(p, 'text')).toBeNull();
    });
    it('a request that never ends stops by itself and says "no connection"', async () => {
        vi.useFakeTimers();
        try {
            const told = askNow({ use: { job: 'youtube', company: 'x', address: '', model: '', key: '' }, kind: 'x', ask: () => new Promise(() => undefined) }, never);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(await told).toBe('no-connection');
        } finally { vi.useRealTimers(); }
    });
    it('a key store that fails is an error, not a missing AI', async () => {
        const p = await started({ secrets: keyOf('openai') });
        p.secretStorageService.getSecret = () => Promise.reject(new Error('locked'));
        expect(await checkJobs(p, ['recordings'], never)).toEqual({ ok: false, error: 'ai-facts-unreadable' });
    });
});

describe('the same Azure resource at another address', () => {
    const who = { settings: { ...AZURE, azureOpenAIEndpoint: '' }, secrets: AZURE_KEYS };
    it('is offered when it answers, with the key that is there, and changes nothing', async () => {
        const p = await started(who);
        const before = structuredClone(p.settings);
        const { found } = await check(p, 'recordings');
        expect(found.map((f) => [f.job, f.set])).toEqual([['recordings', { azureSpeechEndpoint: 'https://a.cognitiveservices.azure.com' }]]);
        expect(p.settings).toEqual(before);
        expect(sent().every((req) => host(req) === 'a.cognitiveservices.azure.com')).toBe(true);
    });
    it('no answer: no offer', async () => {
        answer = () => ({ status: 404, text: '' });
        expect((await check(await started(who), 'recordings', 'search')).found).toEqual([]);
    });
    it('not for a gateway, whose other addresses nobody can know', async () => {
        const p = await started({ ...who, settings: { ...who.settings, azureAIEndpoint: 'https://example-apim.azure-api.net' } });
        expect((await check(p, 'recordings')).found).toEqual([]);
        expect(sent()).toHaveLength(0);
    });
});
