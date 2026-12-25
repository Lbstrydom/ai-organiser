/**
 * The list of AI jobs says what the features really do.
 *
 * `real` runs the route of each feature with fake keys, a different one for every company and job. The pinned cases name the company AND
 * the key in the test, so a mistake shared by the list and a route is still red; the wide part compares list and route in many situations.
 */
import { describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => ({ ...await import('./mocks/obsidian'), requestUrl: () => Promise.reject(new Error('no request in this test')) }));

import type AIOrganiserPlugin from '../src/main';
import type { AIOrganiserSettings } from '../src/core/settings';
import { PLUGIN_SECRET_IDS as OWN } from '../src/core/secretIds';
import { createAdapter } from '../src/services/adapters';
import { ALL_ADAPTERS, PROVIDER_READS } from '../src/services/adapters/providerRegistry';
import { AI_JOBS, answerJob, waysFor, type AiJobId } from '../src/services/aiJobs';
import { askOf } from '../src/services/aiCheck';
import { readAiFacts } from '../src/services/aiJobFacts';
import { getAudioTranscriptionApiKey, getDeepgramApiKey, getEmbeddingApiKey, getYouTubeGeminiApiKey } from '../src/services/apiKeyHelpers';
import { prepareNarration } from '../src/services/audioNarration/audioNarrationService';
import { assertAllowed } from '../src/services/azure/audioProviderPolicy';
import { resolveDiarizationFor } from '../src/services/diarization/diarizationSelection';
import { createEmbeddingServiceFromSettings } from '../src/services/embeddings';
import { EMBEDDING_DEFAULT_MODEL } from '../src/services/embeddings/embeddingRegistry';
import { resolveNewsletterTts } from '../src/services/newsletter/resolveNewsletterTts';
import { getPdfProviderConfig } from '../src/services/pdfTranslationService';
import { resolveProviderProfile } from '../src/services/providerProfile';
import { ResearchSearchService } from '../src/services/research/researchSearchService';
import type { SearchProvider } from '../src/services/research/researchTypes';
import { listProviders } from '../src/services/tts/ttsProviderRegistry';
import { selectVisualBackend } from '../src/services/visualEmbedding/visualBackendResolver';
import { AZURE, AZURE_KEYS, keyOf, own, person, SPEECH, type Person, type Settings } from './helpers/aiPerson';

vi.stubGlobal('window', globalThis); // the narration route hashes the text with window.crypto

type Real = { company: string; key?: string } | null;
const azureOr = (company: string): string => (company.startsWith('azure') ? 'azure' : company);

/** What the feature itself would use. */
const real: Record<AiJobId, (p: AIOrganiserPlugin) => Promise<Real>> = {
    text: async (p) => {
        const profile = await resolveProviderProfile(p);
        return profile.valid ? { company: profile.provider === 'local' ? 'own-server' : azureOr(profile.provider) } : null;
    },
    pictures: async (p) => {
        const profile = await resolveProviderProfile(p);
        if (!profile.valid || profile.provider === 'local') return null;
        const reads = createAdapter(profile.provider, { apiKey: 'k', modelName: 'm', endpoint: 'https://x.test' } as never).getMultimodalCapability();
        return reads.includes('image') ? { company: azureOr(profile.provider) } : null;
    },
    pdf: async (p) => { const c = await getPdfProviderConfig(p); return c && { company: azureOr(c.provider), key: c.apiKey }; },
    recordings: async (p) => {
        const c = await getAudioTranscriptionApiKey(p);
        return c && { company: c.provider === 'openai-gpt-audio' ? 'openai' : azureOr(c.provider), key: c.key };
    },
    speakers: async (p) => {
        const s = await resolveDiarizationFor(p);
        if (s.kind !== 'available') return null;
        return { company: azureOr(s.providerName), ...(s.providerName === 'deepgram' ? { key: await getDeepgramApiKey(p) ?? '' } : {}) };
    },
    youtube: async (p) => { const key = await getYouTubeGeminiApiKey(p); return key ? { company: 'gemini', key } : null; },
    search: async (p) => {
        const key = await getEmbeddingApiKey(p);
        const { service } = await createEmbeddingServiceFromSettings(p.settings, key ?? '');
        if (!service) return null;
        if (service.constructor.name.startsWith('LocalOnnx')) return { company: 'built-in' };
        if (p.settings.embeddingProvider === 'ollama') return { company: 'own-server' };
        const inAzure = p.settings.embeddingProvider === 'openai' && p.settings.cloudServiceType.startsWith('azure');
        return { company: inAzure ? 'azure' : p.settings.embeddingProvider, key: key ?? '' };
    },
    'read-aloud': async (p) => {
        const r = await prepareNarration(p, { path: 'a.md', basename: 'a', extension: 'md' } as never);
        if (!r.ok) {
            expect(r.error).toMatch(/^NO_API_KEY/); // nothing else may stand for "no way"
            return null;
        }
        const { id } = r.value.provider;
        return { company: id === 'openai-gpt-audio' ? 'openai' : azureOr(id) };
    },
    podcast: async (p) => { const r = await resolveNewsletterTts(p); return r.ok ? (r.engine ? { company: 'azure' } : { company: 'gemini', key: r.apiKey }) : null; },
    'web-research': async (p) => {
        const service = new ResearchSearchService(p);
        let used: Real = null;
        for (const [type, provider] of (service as unknown as { providers: Map<string, SearchProvider> }).providers) {
            provider.search = async () => {
                if (!await provider.isConfigured()) throw new Error('no key');
                const claude = p.settings.cloudServiceType.startsWith('azure') ? 'azure' : 'claude';
                used = { company: type === 'claude-web-search' ? claude : type.replace('-serp', '') };
                return [{ title: 't', url: 'https://a.test', snippet: 's' } as never];
            };
        }
        await service.search(['q']).catch((e: Error) => expect(e.message).toMatch(/^(no key|No search provider configured)$/));
        return used;
    },
    'page-pictures': async (p) => {
        const s = await selectVisualBackend(p);
        return s.kind === 'unavailable' ? null : { company: s.cfg.backend === 'cohere-native' ? 'cohere' : 'azure', key: s.cfg.apiKey };
    },
};

async function listed(p: AIOrganiserPlugin, job: AiJobId): Promise<string | null> {
    const facts = await readAiFacts(p);
    if (!facts.ok) throw new Error(facts.error);
    const { now } = answerJob(job, facts.value);
    return now === 'azure' ? 'azure' : now?.company ?? null;
}

/** Name, job, person, the company and (where the route shows it) the key it must be. */
const PINNED: Array<[string, AiJobId, Person, Real]> = [
    ['main Gemini comes before Claude set for PDFs', 'pdf', { settings: { cloudServiceType: 'gemini', pdfProvider: 'claude' }, secrets: { ...keyOf('gemini'), ...keyOf('claude') } }, { company: 'gemini', key: 'KEY-gemini' }],
    ['main Gemini, but the person chose Claude for PDFs', 'pdf', { settings: { cloudServiceType: 'gemini', pdfProvider: 'claude', pdfCompanyChosen: true }, secrets: { ...keyOf('gemini'), ...keyOf('claude') } }, { company: 'claude', key: 'KEY-claude' }],
    ['the company that was chosen for PDFs has no key: the main AI reads them', 'pdf', { settings: { cloudServiceType: 'gemini', pdfProvider: 'claude', pdfCompanyChosen: true }, secrets: keyOf('gemini') }, { company: 'gemini', key: 'KEY-gemini' }],
    ['the PDF key goes to the company that is set', 'pdf', { settings: { cloudServiceType: 'openai', pdfProvider: 'gemini' }, secrets: { ...own(OWN.PDF), ...keyOf('claude'), ...keyOf('gemini') } }, { company: 'gemini', key: `KEY-${OWN.PDF}` }],
    ['PDF set to Gemini without a key takes Claude', 'pdf', { settings: { cloudServiceType: 'openai', pdfProvider: 'gemini' }, secrets: keyOf('claude') }, { company: 'claude', key: 'KEY-claude' }],
    ['a PDF key without a company is not used', 'pdf', { settings: { cloudServiceType: 'openai', pdfProvider: 'auto' }, secrets: own(OWN.PDF) }, null],
    ['both keys, nothing set: Claude first', 'pdf', { settings: { cloudServiceType: 'openai' }, secrets: { ...keyOf('gemini'), ...keyOf('claude') } }, { company: 'claude', key: 'KEY-claude' }],
    ['Azure reads PDFs itself, a personal key stays home', 'pdf', { settings: { ...AZURE, azureAIEndpoint: '' }, secrets: { ...AZURE_KEYS, ...keyOf('gemini') } }, null],
    ['recordings: the one that is set', 'recordings', { settings: { audioTranscriptionProvider: 'groq' }, secrets: { ...keyOf('openai'), ...keyOf('groq') } }, { company: 'groq', key: 'KEY-groq' }],
    ['recordings: its own key before the company key', 'recordings', { settings: { audioTranscriptionProvider: 'groq' }, secrets: { ...own(OWN.AUDIO), ...keyOf('groq') } }, { company: 'groq', key: `KEY-${OWN.AUDIO}` }],
    ['recordings: set to Groq with only an OpenAI key', 'recordings', { settings: { audioTranscriptionProvider: 'groq' }, secrets: keyOf('openai') }, { company: 'openai', key: 'KEY-openai' }],
    ['recordings: a Claude key does not do it', 'recordings', { settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') }, null],
    ['speakers: a key alone does not turn it on', 'speakers', { secrets: own(OWN.DEEPGRAM) }, null],
    ['speakers with Deepgram', 'speakers', { settings: { audioDiarisationProvider: 'deepgram' }, secrets: own(OWN.DEEPGRAM) }, { company: 'deepgram', key: `KEY-${OWN.DEEPGRAM}` }],
    ['YouTube: its own key first', 'youtube', { settings: { cloudServiceType: 'claude' }, secrets: { ...own(OWN.YOUTUBE), ...keyOf('gemini') } }, { company: 'gemini', key: `KEY-${OWN.YOUTUBE}` }],
    ['YouTube with company Azure and a Gemini key', 'youtube', { settings: AZURE, secrets: { ...AZURE_KEYS, ...keyOf('gemini') } }, { company: 'gemini', key: 'KEY-gemini' }],
    ['search: the key of the search company', 'search', { settings: { cloudServiceType: 'claude', embeddingProvider: 'gemini' }, secrets: { ...keyOf('claude'), ...keyOf('gemini') } }, { company: 'gemini', key: 'KEY-gemini' }],
    ['search: no key, the built-in model only after a yes', 'search', { settings: { cloudServiceType: 'claude', embeddingProvider: 'openai' }, secrets: keyOf('claude') }, null],
    ['read aloud: set to Gemini, only an OpenAI key', 'read-aloud', { settings: { audioNarrationProvider: 'gemini' }, secrets: keyOf('openai') }, null],
    ['read aloud with OpenAI', 'read-aloud', { settings: { audioNarrationProvider: 'openai-gpt-audio' }, secrets: keyOf('openai') }, { company: 'openai' }],
    ['the podcast has no OpenAI voice', 'podcast', { settings: { audioNarrationProvider: 'openai-gpt-audio' }, secrets: keyOf('openai') }, null],
    ['web research: a Claude key beside another main AI does it', 'web-research', { settings: { cloudServiceType: 'openai' }, secrets: { ...keyOf('openai'), ...keyOf('claude') } }, { company: 'claude' }],
    ['web research: with Tavily set up, a Claude key beside another main AI changes nothing', 'web-research', { settings: { cloudServiceType: 'openai', researchProvider: 'claude-web-search' }, secrets: { ...own(OWN.RESEARCH_TAVILY_API_KEY), ...keyOf('claude') } }, { company: 'tavily' }],
    ['recordings: a Groq key in the shared box never goes to OpenAI', 'recordings', { settings: { audioTranscriptionProvider: 'openai' }, secrets: { [OWN.AUDIO]: 'gsk_x' } }, { company: 'groq', key: 'gsk_x' }],
    ['PDFs: a Claude key in the shared box goes to Claude, never to Gemini', 'pdf', { settings: { cloudServiceType: 'openai', pdfProvider: 'gemini' }, secrets: { [OWN.PDF]: 'sk-ant-x' } }, { company: 'claude', key: 'sk-ant-x' }],
    ['strict sound with the speech service set up: read aloud works in Azure', 'read-aloud', { settings: { ...AZURE, ...SPEECH, azureSpeechRequired: true }, secrets: AZURE_KEYS }, { company: 'azure' }],
    ['web research: set to Tavily without a key takes Claude', 'web-research', { settings: { cloudServiceType: 'claude', researchProvider: 'tavily' }, secrets: keyOf('claude') }, { company: 'claude' }],
    ['pictures in PDFs: never the ordinary Cohere key', 'page-pictures', { settings: { cloudServiceType: 'cohere' }, secrets: keyOf('cohere') }, null],
    ['web research in Azure without an address for Claude: nothing goes to Anthropic', 'web-research', { settings: { cloudServiceType: 'azure-openai', azureOpenAIEndpoint: 'https://a.openai.azure.com' }, secrets: AZURE_KEYS }, null],
    ['strict sound: no outside way for recordings', 'recordings', { settings: { ...AZURE, azureSpeechRequired: true, azureCapabilities: { transcription: { mode: 'byo' } } }, secrets: { ...AZURE_KEYS, ...keyOf('openai') } }, null],
    ['strict sound: Deepgram stays out', 'speakers', { settings: { ...AZURE, azureSpeechRequired: true, audioDiarisationProvider: 'deepgram' }, secrets: { ...AZURE_KEYS, ...own(OWN.DEEPGRAM) } }, null],
];

describe('pinned: the company and the key of every choice', () => {
    it.each(PINNED)('%s', async (_name, job, who, expected) => {
        const p = person(who);
        const used = await real[job](p);
        expect(used && { company: used.company, ...(expected?.key ? { key: used.key } : {}) }).toEqual(expected);
        expect(await listed(p, job)).toBe(expected?.company ?? null);
        await (p as unknown as { initializeLLMService(): Promise<void> }).initializeLLMService();
        if (expected?.key) expect((await askOf(p, job))?.use.key).toBe(expected.key);
    });
});

/** Settings that decide per job, each value once. */
const CHOICES: Partial<Record<AiJobId, Settings[]>> = {
    pdf: [{ pdfProvider: 'auto' }, ...[false, true].flatMap((pdfCompanyChosen) => [{ pdfProvider: 'claude' as const, pdfCompanyChosen }, { pdfProvider: 'gemini' as const, pdfCompanyChosen }])],
    recordings: [{ audioTranscriptionProvider: 'openai' }, { audioTranscriptionProvider: 'groq' }, { audioTranscriptionProvider: 'openai-gpt-audio' }],
    speakers: [{ audioDiarisationProvider: 'none' }, { audioDiarisationProvider: 'deepgram' }, { audioDiarisationProvider: 'azure-speech' }, { audioDiarisationProvider: 'assemblyai' }],
    search: (Object.keys(EMBEDDING_DEFAULT_MODEL) as AIOrganiserSettings['embeddingProvider'][]).flatMap((embeddingProvider) =>
        [false, true].map((enableLocalOnnxEmbeddings) => ({ embeddingProvider, embeddingModel: EMBEDDING_DEFAULT_MODEL[embeddingProvider], enableLocalOnnxEmbeddings }))),
    'read-aloud': [{ audioNarrationProvider: 'gemini' }, { audioNarrationProvider: 'openai-gpt-audio' }],
    'web-research': [{ researchProvider: 'claude-web-search' }, { researchProvider: 'tavily' }, { researchProvider: 'brightdata-serp' }, { researchProvider: 'unknown' as never }],
};

const BYO = Object.fromEntries(['transcription', 'embeddings', 'visual-embeddings', 'tts', 'websearch', 'youtube'].map((id) => [id, { mode: 'byo' }])) as never;
const OFF = Object.fromEntries(['transcription', 'embeddings', 'visual-embeddings', 'tts', 'websearch', 'youtube'].map((id) => [id, { mode: 'off' }])) as never;
const NAMED = Object.fromEntries(['transcription', 'embeddings', 'visual-embeddings', 'tts', 'websearch'].map((id) => [id, { mode: 'azure', deployment: 'my-model' }])) as never;
const MAINS: Settings[] = [
    ...(['openai', 'claude', 'gemini', 'groq', 'cohere', 'bedrock', 'openrouter', 'vertex'] as const).map((cloudServiceType) => ({ cloudServiceType })),
    ...(['openai', 'claude', 'gemini'] as const).map((cloudServiceType) => ({ cloudServiceType, cloudApiKey: `PLAIN-${cloudServiceType}` })),
    { serviceType: 'local', cloudServiceType: 'openai' },
    AZURE,
    { ...AZURE, cloudServiceType: 'azure-openai', cloudModel: 'gpt-x' },
    { ...AZURE, azureCapabilities: NAMED },
    { ...AZURE, azureCapabilities: BYO },
    { ...AZURE, azureCapabilities: OFF },
    { ...AZURE, ...SPEECH },
    { ...AZURE, ...SPEECH, azureSpeechRequired: true, azureCapabilities: BYO },
    { ...AZURE, azureSpeechRequired: true, azureCapabilities: BYO },
    { cloudServiceType: 'azure-openai', cloudModel: 'gpt-x' },
];
const KEYS: Array<Record<string, string>> = [
    {},
    ...(['openai', 'claude', 'gemini', 'groq', 'cohere', 'openrouter'] as const).map(keyOf),
    { ...keyOf('openai'), ...keyOf('claude'), ...keyOf('gemini'), ...keyOf('groq') },
    AZURE_KEYS,
    { ...AZURE_KEYS, ...keyOf('gemini'), ...keyOf('openai') },
    ...[OWN.PDF, OWN.AUDIO, OWN.DEEPGRAM, OWN.YOUTUBE, OWN.EMBEDDING, OWN.COHERE_VISUAL, OWN.RESEARCH_TAVILY_API_KEY, OWN.BRIGHT_DATA_SERP_KEY, OWN.RESEARCH_CLAUDE_WEB_SEARCH_KEY]
        .flatMap((id) => [own(id), { ...AZURE_KEYS, ...own(id) }]),
];

describe('the list agrees with the route in every situation', () => {
    it.each(AI_JOBS.map((job) => [job]))('%s', async (job) => {
        const differ: unknown[] = [];
        let some = 0;
        for (const main of MAINS) for (const choice of CHOICES[job] ?? [{}]) for (const secrets of KEYS) {
            const p = person({ settings: { ...main, ...choice }, secrets });
            const used = (await real[job](p))?.company ?? null;
            const list = await listed(p, job);
            await (p as unknown as { initializeLLMService(): Promise<void> }).initializeLLMService();
            // What a check would ask, and what an answer is booked on.
            const asked = (await askOf(p, job))?.use;
            const by = asked ? azureOr(asked.company === 'openai-gpt-audio' ? 'openai' : asked.company) : null;
            if (used) some++;
            if (used !== list || (used !== by)) differ.push({ main, choice, keys: Object.values(secrets), used, list, by });
        }
        expect(differ.slice(0, 5).map((d) => JSON.stringify(d))).toEqual([]);
        expect(some).toBeGreaterThan(10); // the route was really there to compare with
    }, 60_000);

    it.each([['pdf'], ['recordings'], ['youtube'], ['speakers'], ['web-research']] as Array<[AiJobId]>)('%s, keys in the settings and no key store', async (job) => {
        for (const settings of [
            { pdfProvider: 'gemini', pdfApiKey: 'P', cloudServiceType: 'openai' }, { audioTranscriptionApiKey: 'P' }, { youtubeGeminiApiKey: 'P' },
            { deepgramApiKey: 'P', audioDiarisationProvider: 'deepgram' }, { cloudServiceType: 'claude', providerSettings: { claude: { apiKey: 'P' } } }, {},
            { ...AZURE, azureApiKey: 'P', youtubeGeminiApiKey: 'P' }, { ...AZURE, youtubeGeminiApiKey: 'P', azureCapabilities: BYO },
        ] as Settings[]) {
            const p = person({ settings, storage: false });
            expect({ settings, by: await listed(p, job) }).toEqual({ settings, by: (await real[job](p))?.company ?? null });
        }
    });
});

describe('the other tables say the same', () => {
    it('what an adapter can read', () => {
        for (const type of ALL_ADAPTERS) {
            expect([type, createAdapter(type, { apiKey: 'k', modelName: 'm', endpoint: 'https://x.test' } as never).getMultimodalCapability()]).toEqual([type, PROVIDER_READS[type]]);
        }
        expect(waysFor('pictures').map((w) => w.company)).toEqual(['openai', 'gemini', 'claude', 'bedrock']);
    });
    it('voices, search companies and the guard for sound', () => {
        expect(waysFor('read-aloud').map((w) => w.route)).toEqual(listProviders().map((p) => p.id));
        expect(waysFor('search').map((w) => w.route).sort()).toEqual(Object.keys(EMBEDDING_DEFAULT_MODEL).sort());
        for (const job of ['recordings', 'speakers', 'read-aloud', 'podcast'] as const) for (const way of waysFor(job)) {
            expect(way.sound && assertAllowed({ settings: { cloudServiceType: 'openai' } }, way.sound).ok).toBe(true);
        }
    });
    it('no key gets into the facts, and a key store that fails is an error, not a missing key', async () => {
        const p = person({ settings: { cloudApiKey: 'KEY-PLAIN' }, secrets: { ...keyOf('openai'), ...own(OWN.PDF, OWN.EMBEDDING) } });
        const facts = await readAiFacts(p);
        expect(JSON.stringify(facts, (_k, v: unknown) => (v instanceof Set || v instanceof Map ? [...v as Set<unknown>] : v))).not.toContain('KEY-');
        p.secretStorageService.getSecret = () => Promise.reject(new Error('locked KEY-X'));
        expect(await readAiFacts(p)).toEqual({ ok: false, error: 'ai-facts-unreadable' });
    });
});
