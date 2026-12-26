// @vitest-environment happy-dom
/** The check, with the real services and recorded requests: what is sent where, with which key, and what an answer counts for. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
const http = vi.hoisted(() => vi.fn());
vi.mock('obsidian', async () => ({ ...await import('./mocks/obsidian'), requestUrl: http }));

import { PLUGIN_SECRET_IDS as OWN, PROVIDER_TO_SECRET_ID } from '../src/core/secretIds';
import type AIOrganiserPlugin from '../src/main';
import { EMBEDDING_DEFAULT_MODEL } from '../src/services/embeddings/embeddingRegistry';
import { useOwnAddresses } from '../src/services/adapters/ownAddress';
import { askNow, askOf, checkJobs, type Checked } from '../src/services/aiCheck';
import { listenToAi } from '../src/services/aiHeard';
import type { AiJobId } from '../src/services/aiJobs';
import { computeProbeIdentity } from '../src/services/visualEmbedding/azureCohereV4ImageProbe';
import { fnv1a64Hex, selectVisualBackend } from '../src/services/visualEmbedding/visualBackendResolver';
import { TEST_PICTURE } from '../src/services/aiTestContent';
import { bodyText, good, host, reply, searched, type Reply, type Sent } from './helpers/aiServer';
import { AZURE, AZURE_KEYS, keyOf, own, SPEECH, started } from './helpers/aiPerson';

const never = new AbortController().signal;
let answer: (req: Sent) => Reply | Promise<Reply> = good;
beforeEach(() => {
    http.mockReset();
    answer = good;
    http.mockImplementation(async (req: Sent & { throw?: boolean }) => reply(await answer(req), req));
});
const sent = (): Sent[] => http.mock.calls.map((call) => call[0] as Sent);
const check = async (p: AIOrganiserPlugin, ...jobs: AiJobId[]): Promise<Checked> => {
    const r = await checkJobs(p, jobs, never);
    if (!r.ok) throw new Error(r.error);
    return r.value;
};
const resultOf = async (p: AIOrganiserPlugin, job: AiJobId) => { const ask = await askOf(p, job); return ask && p.aiHeard.of(ask.use); };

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
    it('a set address without recordings is told as that, not as "not an AI"', async () => {
        const p = await started({ settings: { cloudServiceType: 'openai' }, secrets: keyOf('openai') });
        useOwnAddresses(() => ({ cloudServiceType: 'openai', cloudEndpoint: 'https://gate.example.test/v1/chat/completions' }) as never);
        answer = () => ({ status: 404, text: '{}' });
        try {
            expect((await check(p, 'recordings')).told.get('recordings')).toBe('no-recordings');
        } finally {
            useOwnAddresses(() => undefined);
        }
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
    const COHERE = { settings: {}, secrets: own(OWN.COHERE_VISUAL) };
    const DEPLOYED = { settings: { ...AZURE, azureCapabilities: { 'visual-embeddings': { mode: 'azure', deployment: 'embed-x' } } }, secrets: AZURE_KEYS } as Parameters<typeof started>[0];
    const ROUTES: Array<[string, AiJobId, Parameters<typeof started>[0], string]> = [
        ['pictures, Claude', 'pictures', { settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') }, 'api.anthropic.com'],
        ['pictures, Gemini', 'pictures', { settings: { cloudServiceType: 'gemini' }, secrets: keyOf('gemini') }, 'generativelanguage.googleapis.com'],
        ['pictures, OpenAI', 'pictures', { settings: { cloudServiceType: 'openai' }, secrets: keyOf('openai') }, 'api.openai.com'],
        ['pictures, Azure Claude', 'pictures', { settings: AZURE, secrets: AZURE_KEYS }, 'a.services.ai.azure.com'],
        ['pictures, Azure OpenAI', 'pictures', { settings: { ...AZURE, cloudServiceType: 'azure-openai', cloudModel: 'gpt-x' }, secrets: AZURE_KEYS }, 'a.openai.azure.com'],
        ['PDFs, main AI Claude', 'pdf', { settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') }, 'api.anthropic.com'],
        ['PDFs, main AI Gemini', 'pdf', { settings: { cloudServiceType: 'gemini' }, secrets: keyOf('gemini') }, 'generativelanguage.googleapis.com'],
        ['PDFs, Claude as second company', 'pdf', { settings: { cloudServiceType: 'openai' }, secrets: keyOf('claude') }, 'api.anthropic.com'],
        ['PDFs, Gemini as second company', 'pdf', { settings: { cloudServiceType: 'openai' }, secrets: keyOf('gemini') }, 'generativelanguage.googleapis.com'],
        ['PDFs, Azure', 'pdf', { settings: AZURE, secrets: AZURE_KEYS }, 'a.services.ai.azure.com'],
        ['YouTube', 'youtube', { settings: { cloudServiceType: 'openai' }, secrets: keyOf('gemini') }, 'generativelanguage.googleapis.com'],
        ['YouTube beside Azure', 'youtube', { settings: { ...AZURE, azureCapabilities: { youtube: { mode: 'byo' } } }, secrets: { ...AZURE_KEYS, ...own(OWN.YOUTUBE) } } as Parameters<typeof started>[0], 'generativelanguage.googleapis.com'],
        ['research, Claude', 'web-research', { settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') }, 'api.anthropic.com'],
        ['research, Azure', 'web-research', { settings: AZURE, secrets: AZURE_KEYS }, 'a.services.ai.azure.com'],
        ['research, Tavily', 'web-research', { settings: { researchProvider: 'tavily' }, secrets: own(OWN.RESEARCH_TAVILY_API_KEY) }, 'api.tavily.com'],
        ['research, Bright Data', 'web-research', { settings: { researchProvider: 'brightdata-serp' }, secrets: own(OWN.BRIGHT_DATA_SERP_KEY) }, 'api.brightdata.com'],
        ['page pictures, Cohere', 'page-pictures', COHERE, 'api.cohere.com'],
        ['page pictures, Azure', 'page-pictures', DEPLOYED, 'a.services.ai.azure.com'],
    ];
    /** The answer of a service that took the request and did not do the job. */
    const wrong = (req: Sent): Reply => {
        if (/tavily|brightdata/.test(req.url)) return { status: 200, json: { results: [], organic: [] } };
        if (req.url.includes('cohere')) return { status: 200, json: { embeddings: { float: [[1, 2]] } } };
        if (req.url.includes('images/embeddings')) return { status: 200, json: { data: [{ index: 0, embedding: [1, 2] }] } };
        if (bodyText(req).includes('web_search_2')) return { status: 200, json: { content: [{ type: 'text', text: 'I know that already.' }] } };
        return good(req, 'I cannot see anything.');
    };

    describe.each(ROUTES)('%s', (_name, job, who, where) => {
        it('worked, in one request to its own address with fixed content', async () => {
            const p = await started(who);
            // Anything that would read the vault for a test shows up as a failure here.
            p.app.vault.getFiles = p.app.vault.getMarkdownFiles = () => { throw new Error('the vault was read'); };
            expect((await check(p, job)).told.get(job)).toBeNull();
            expect(sent().map(host)).toEqual([where]);
            const result = await resultOf(p, job);
            expect(result).toMatchObject({ at: expect.any(Number) as number });
            expect(result?.failure).toBeUndefined();
        });
        it('a refused key', async () => {
            const p = await started(who);
            answer = () => ({ status: 401, text: '{"error":{"message":"invalid x-api-key"}}' });
            expect((await check(p, job)).told.get(job)).toBe('key-refused');
            expect((await resultOf(p, job))?.failure).toBe('key-refused');
        });
        it('an answer that does not do the job is no success, also when it worked before', async () => {
            const p = await started(who);
            await check(p, job);
            answer = wrong;
            expect((await check(p, job)).told.get(job)).toBe('wrong-answer');
            expect((await resultOf(p, job))?.failure).toBe('wrong-answer');
        });
        it('busy and no connection: one try, nothing is taken away, and the reason is known', async () => {
            const p = await started(who);
            await check(p, job);
            http.mockClear();
            answer = () => ({ status: 429, text: '{"error":{"message":"slow down"}}' });
            expect((await check(p, job)).told.get(job)).toBe('busy');
            expect(sent()).toHaveLength(1);
            expect((await resultOf(p, job))?.failure).toBeUndefined();
            answer = () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); };
            expect((await check(p, job)).told.get(job)).toBe('no-connection');
            const ask = await askOf(p, job);
            expect(ask && await p.aiHeard.unclearOf(ask.use)).toBe('no-connection');
        });
    });

    it('a test does not tell anybody by itself: the check decides', async () => {
        const told = vi.fn();
        const stop = listenToAi(told);
        await check(await started({ settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') }), 'pictures', 'pdf', 'youtube', 'web-research');
        stop();
        expect(told).not.toHaveBeenCalled();
    });
    it('a video that is gone or blocked says nothing about the key; a video that was not watched is no success', async () => {
        const p = await started({ settings: { cloudServiceType: 'openai' }, secrets: keyOf('gemini') });
        const gone = (req: Sent): Reply => (bodyText(req).includes('fileUri') ? { status: 403, text: '{"error":{"message":"The caller does not have permission"}}' } : good(req));
        answer = gone;
        expect((await check(p, 'youtube')).told.get('youtube')).toBe('no-video');
        expect(sent()).toHaveLength(2);
        expect(await resultOf(p, 'youtube')).toBeNull();
        // The same refusal for everything is the key.
        answer = () => ({ status: 403, text: '{"error":{"message":"The caller does not have permission"}}' });
        expect((await check(p, 'youtube')).told.get('youtube')).toBe('no-access');
        answer = (req) => ({ status: 200, json: { ...good(req).json as object, usageMetadata: { promptTokensDetails: [{ modality: 'TEXT' }] } } });
        expect((await check(p, 'youtube')).told.get('youtube')).toBe('wrong-answer');
    });
    describe('the web search of Claude', () => {
        const who = { settings: { cloudServiceType: 'claude' as const }, secrets: keyOf('claude') };
        it.each<[string, Reply, string | null]>([
            ['refused by the company', { status: 400, text: '{"error":{"message":"Web search is not enabled for this organization."}}' }, 'search-refused'],
            ['not there at this address', { status: 400, text: '{"error":{"message":"tools.0: Input tag \'web_search_20250305\' found using \'type\' does not match any of the expected tags"}}' }, 'search-refused'],
            ['an error in a good reply', searched({ type: 'web_search_tool_result_error', error_code: 'query_too_long' }), 'no-answer'],
            ['too many in a good reply', searched({ type: 'web_search_tool_result_error', error_code: 'too_many_requests' }), 'busy'],
            ['nothing found, but it searched', searched([]), null],
        ])('%s', async (_name, r, told) => {
            answer = () => r;
            expect((await check(await started(who), 'web-research')).told.get('web-research')).toBe(told);
        });
        it('one search on one small site; when the search does not take the site, once without it', async () => {
            const p = await started(who);
            answer = (req) => (bodyText(req).includes('allowed_domains') ? { status: 400, text: '{"error":{"message":"The following domains are not accessible"}}' } : good(req));
            expect((await check(p, 'web-research')).told.get('web-research')).toBeNull();
            const tools = sent().map((req) => (JSON.parse(bodyText(req)) as { tools: Array<{ max_uses: number }> }).tools[0]);
            expect(tools).toEqual([expect.objectContaining({ max_uses: 1, allowed_domains: ['example.com'] }), expect.objectContaining({ max_uses: 1 })]);
        });
    });
    describe('pictures of pages in Azure', () => {
        it('what the test shows is kept where the search inside pictures reads it', async () => {
            const p = await started(DEPLOYED);
            p.saveSettings = vi.fn(async () => undefined);
            expect((await selectVisualBackend(p)).kind).toBe('probe-needed');
            await check(p, 'page-pictures');
            expect((await selectVisualBackend(p)).kind).toBe('ready');
            expect(p.saveSettings).toHaveBeenCalledTimes(1);
            await check(p, 'page-pictures');
            expect(p.saveSettings).toHaveBeenCalledTimes(1);
        });
        it('"it cannot" is kept, can be asked again, and never sends pictures to the own key without a click', async () => {
            answer = wrong;
            const alone = await started(DEPLOYED);
            await check(alone, 'page-pictures');
            expect(alone.settings.azureVisualImageProbe?.status).toBe('unsupported');
            expect((await askOf(alone, 'page-pictures'))?.use.company).toBe('azure');
            const both = await started({ ...DEPLOYED, secrets: { ...AZURE_KEYS, ...own(OWN.COHERE_VISUAL) } });
            await check(both, 'page-pictures');
            expect(both.settings.azureVisualImageProbe).toBeNull();
            expect(sent().every((req) => !req.url.includes('cohere.com'))).toBe(true);
            answer = good;
            await check(both, 'page-pictures');
            answer = wrong;
            await check(both, 'page-pictures');
            expect(both.settings.azureVisualImageProbe?.status).toBe('supported');
        });
        it('settings that changed meanwhile are not overwritten with the old answer', async () => {
            const p = await started(DEPLOYED);
            answer = (req) => { p.settings.azureCapabilities = { 'visual-embeddings': { mode: 'azure', deployment: 'other' } } as never; return good(req); };
            await check(p, 'page-pictures');
            expect(p.settings.azureVisualImageProbe).toBeNull();
        });
        it('a stored "supported" of the same set-up names the same thing', async () => {
            const p = await started(DEPLOYED);
            await check(p, 'page-pictures');
            const found = await selectVisualBackend(p);
            expect(found.cfg && computeProbeIdentity(found.cfg, fnv1a64Hex)).toBe(p.settings.azureVisualImageProbe?.identityHash);
        });
    });
    it('the picture for Cohere is the one that ships with the plugin', async () => {
        await check(await started(COHERE), 'page-pictures');
        expect(bodyText(sent()[0])).toContain(TEST_PICTURE.base64);
    });
    it('a company that does not like the silence is neither good nor bad', async () => {
        const p = await started({ secrets: keyOf('openai') });
        answer = () => ({ status: 400, text: '{"error":{"message":"audio too quiet"}}' });
        expect((await check(p, 'recordings')).told.get('recordings')).toBe('test-refused');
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
        answer = () => new Promise((resolve) => { arrive = () => resolve({ status: 200, json: { choices: [{ message: { content: 'ok' } }] } }); });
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
        expect(done.ok && new Set(done.value.told.values())).toEqual(new Set(['stopped']));
        expect(sent()).toHaveLength(2);
        expect(await resultOf(p, 'text')).toBeNull();
    });
    it('a request that never ends stops by itself and says "no connection"', async () => {
        vi.useFakeTimers();
        try {
            const told = askNow({ use: { job: 'youtube', company: 'x', address: '', model: '', key: '' }, kind: 'x', ask: () => new Promise(() => undefined) }, never);
            await vi.advanceTimersByTimeAsync(90_000);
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
