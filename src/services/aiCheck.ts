/**
 * Asking the AI of a job, so that "it worked" is something that happened. One place finds out what would do a job, down to the key, through
 * the job's own route; that is also how a screen looks up what was heard before (`aiHeard.ts`).
 *
 * A check sends the job's own request with fixed content (`aiTestContent.ts`), a word or a second of silence, never anything of the person, and
 * the answer must show that the job was done. It runs on a click, for what was just entered, and once for what has no result when "Your AI" is opened
 * (`aiRetest.ts`). It changes no setting,
 * except that the picture test of the company's Azure is kept where the search inside pictures reads it.
 */
import type AIOrganiserPlugin from '../main';
import type { AIOrganiserSettings } from '../core/settings';
import { err, ok, type Result } from '../core/result';
import { logger } from '../utils/logger';
import { PROVIDER_ENDPOINT, reconcileCloudEndpoint } from './adapters/providerRegistry';
import { aiFailureOf, failureIn, isUnclear, type AiFailure, type Unclear } from './aiFailure';
import { DeclinedError } from './adapters/declined';
import type { AiUse } from './aiHeard';
import { readAiFacts } from './aiJobFacts';
import { answerJob, wayByRoute, type AiJobId } from './aiJobs';
import { holds, QUESTION_PDF, QUESTION_PICTURE, TEST_PDF, TEST_PICTURE, TEST_SEARCH, TEST_VIDEO } from './aiTestContent';
import { getAudioTranscriptionApiKey, getClaudeWebSearchKey, getCohereVisualApiKey, getDeepgramApiKey, getEmbeddingApiKey, getYouTubeGeminiApiKey } from './apiKeyHelpers';
import { fastTranscribeRequest, lacksRecordings, probeTranscriptionUpload, recordingUse } from './audioTranscriptionService';
import { buildSilentWavBytes } from './azure/azureConnectionTest';
import { buildAzureClaudeDeploymentKey, withAzureLease } from './azure/azureRequestPacer';
import { resolveAzureSpeechCredential } from './azure/azureSpeechCredential';
import { getOpenAIEmbeddingsEndpoint, getSpeechFastTranscriptionEndpoint, isAzureMode } from './azure/endpointResolver';
import { CloudLLMService } from './cloudService';
import { deepgramUse } from './diarization/deepgramAdapter';
import { createDiarizationProviderFor, resolveDiarizationFor } from './diarization/diarizationSelection';
import { createEmbeddingServiceFromSettings } from './embeddings';
import { readAzureAddress } from './mainAi';
import { resolveNewsletterTts } from './newsletter/resolveNewsletterTts';
import { getPdfProviderConfig, pdfServiceFor, pdfUsesMainService } from './pdfTranslationService';
import { searchOutcome, type ClaudeWebSearchAdapter } from './research/adapters/claudeWebSearchAdapter';
import { ResearchSearchService } from './research/researchSearchService';
import type { SearchProviderType } from './research/researchTypes';
import { resolveNarrationVoice } from './tts/narrationVoice';
import { GeminiTtsEngine, type CheckableTtsEngine } from './tts/ttsEngine';
import { resolveGeminiTtsModel } from './tts/ttsProviderRegistry';
import { computeProbeIdentity, isProbeFresh, probeAzureCohereV4Image, type VisualProbeResult } from './visualEmbedding/azureCohereV4ImageProbe';
import { fnv1a64Hex, selectVisualBackend } from './visualEmbedding/visualBackendResolver';
import { CohereV4VisualEmbeddingService, pagePictureUse, type CohereV4Config } from './visualEmbedding/cohereV4VisualEmbeddingService';
import { processYouTubeWithGemini, youtubeUse } from './youtubeService';
import { FIXED } from '../core/fixedValues';

/** What a test showed: `null` it did the job, an `Unclear` when the reply says nothing about the job, any other kind when it cannot do it. */
export type Told = AiFailure | Unclear | null;

export interface JobAsk {
    use: AiUse;
    ask: (signal: AbortSignal) => Promise<Told>;
    /** The kind of request: two jobs with an equal one, sent with equal parts, are asked once. */
    kind: string;
    /** Store what a feature needs to know from this test. Only for the plugin as it is, never for a question before something is stored. */
    keep?: () => Promise<void>;
}

/** Chosen, not measured: waiting for a free place, sending and reading. The person can stop earlier. */
const ASK_MS = 60_000;
const TEXT_MS = 45_000;
/** Reading a page, a video or the web takes longer. */
const LONG_MS = 90_000;
const LONG: ReadonlySet<AiJobId> = new Set<AiJobId>(['pictures', 'pdf', 'youtube', 'web-research']);
/** As a first request of these features asks for; a model that thinks needs the room. */
const TEST_TOKENS = 4096;
/** A program on this computer may load its model first. */
const OWN_SERVER_MS = 120_000;
/** A second is the shortest clip that every service takes. */
const SILENCE_SECONDS = 1;

const silence = (): ArrayBuffer => buildSilentWavBytes(SILENCE_SECONDS).buffer;

/** A refusal of the silent clip itself says nothing about the service. */
const aboutSound = (status: number, body: string): Told => {
    const failure = status === 200 ? null : aiFailureOf(status, body);
    return failure === 'no-answer' ? 'test-refused' : failure;
};

/** What the code of a sound request says: "http-401: …", "timeout", "network: …". */
function soundError(code: string): Told {
    const status = /^http-(\d+)/.exec(code);
    if (status) return aboutSound(Number(status[1]), code);
    if (code === 'aborted') return 'stopped';
    return code === 'timeout' || code.startsWith('network') ? 'no-connection' : 'test-refused';
}

/** The kind of what a request threw. */
function thrown(error: unknown): Told {
    const e = error as { name?: string; message?: string; status?: unknown; httpStatus?: unknown } | null;
    if (e?.name === 'AbortError') return 'stopped';
    if (error instanceof DeclinedError) return 'declined';
    const known = failureIn(error);
    if (known) return known;
    const status = [e?.httpStatus, e?.status].find((s): s is number => typeof s === 'number');
    if (status === 200) return 'no-answer';
    return aiFailureOf(status ?? 0, e?.message ?? '');
}

/** One word to a text model. */
async function ping(service: CloudLLMService, signal: AbortSignal): Promise<Told> {
    const { error } = await service.testConnection(signal);
    return error ? error.failure ?? 'stopped' : null;
}

/** The small picture or page, through the feature's own request; the answer must hold the word that is in it. */
async function readTest(service: CloudLLMService, job: 'pictures' | 'pdf'): Promise<Told> {
    const { word, base64, mediaType } = job === 'pdf' ? TEST_PDF : TEST_PICTURE;
    const answer = await service.sendMultimodal([
        { type: job === 'pdf' ? 'document' : 'image', data: base64, mediaType },
        { type: 'text', text: job === 'pdf' ? QUESTION_PDF : QUESTION_PICTURE },
    ], { maxTokens: TEST_TOKENS, timeoutMs: LONG_MS, test: true });
    // One declined request says nothing about the job.
    if (answer.declined) return 'declined';
    if (!answer.success) return answer.failure ?? 'no-answer';
    return holds(answer.content, word) ? null : 'wrong-answer';
}

/** The video, through the feature's own request. A video that is gone or blocked says nothing about the key: a word to the same model does. */
async function videoTest(plugin: AIOrganiserPlugin, key: string, signal: AbortSignal): Promise<Told> {
    const seen = await processYouTubeWithGemini(
        { url: TEST_VIDEO.url, apiKey: key, model: FIXED.youtubeModel, timeoutMs: LONG_MS }, { mode: 'summarize', prompt: TEST_VIDEO.question, test: true },
    );
    if (seen.success) return holds(seen.content, TEST_VIDEO.word) ? null : 'wrong-answer';
    if (seen.declined) return 'declined';
    const failure = seen.failure ?? 'no-answer';
    if (signal.aborted || !['no-answer', 'not-there', 'no-access'].includes(failure)) return failure;
    const { cloudServiceType, cloudEndpoint } = plugin.settings;
    const endpoint = cloudServiceType === 'gemini' ? reconcileCloudEndpoint('gemini', cloudEndpoint) : PROVIDER_ENDPOINT.gemini;
    const service = new CloudLLMService({ type: 'gemini', endpoint, apiKey: key, modelName: FIXED.youtubeModel }, plugin.app);
    try {
        return await ping(service, signal) ?? 'no-video';
    } finally {
        await service.dispose();
    }
}

/** One search of the AI itself. */
async function searchTest(adapter: ClaudeWebSearchAdapter, signal: AbortSignal): Promise<Told> {
    const search = async (sites: string[]): Promise<Told> => {
        const reply = await adapter.searchAndSynthesize(TEST_SEARCH.question, {
            test: true, signal, maxTokens: TEST_TOKENS, systemPrompt: TEST_SEARCH.system, ...(sites.length > 0 ? { siteScope: 'preferred' as const, preferredSites: sites } : {}),
        });
        const { ran, failure } = searchOutcome(reply.rawContent);
        return ran ? null : failure ?? 'wrong-answer';
    };
    try {
        return await search([TEST_SEARCH.site]);
    } catch (error) {
        // The search may not take the small site; that is no refusal of the search.
        if (failureIn(error) !== 'no-answer' || !/domain/i.test((error as Error).message)) return thrown(error);
        return search([]).catch(thrown);
    }
}

/** What the code of a failed picture request says: "http-401: …", "rate-limited", "network: …", "dim-mismatch". */
function pictureError(code: string): Told {
    if (code === 'rate-limited') return 'busy';
    if (code === 'aborted') return 'stopped';
    if (code.startsWith('network') || code.startsWith('threw') || code.startsWith('http-408')) return 'no-connection';
    const status = /^http-(\d+)/.exec(code);
    const failure = status ? aiFailureOf(Number(status[1])) : 'no-answer';
    return failure === 'no-answer' ? 'wrong-answer' : failure;
}

/** Pictures of pages: the small picture must come back as numbers of the size that the search expects. */
function pagePictureAsk(plugin: AIOrganiserPlugin, cfg: CohereV4Config): JobAsk {
    const use = pagePictureUse(cfg);
    if (cfg.backend !== 'azure-cohere-v4') {
        return {
            use, kind: 'page-pictures',
            ask: async (signal) => {
                const made = await new CohereV4VisualEmbeddingService({ ...cfg, signal }).embedImages([{ dataUrl: `data:${TEST_PICTURE.mediaType};base64,${TEST_PICTURE.base64}` }]);
                return made.ok ? null : pictureError(made.error);
            },
        };
    }
    let seen: VisualProbeResult | null = null;
    return {
        use, kind: 'page-pictures',
        ask: async (signal) => {
            const lease = <T>(fn: () => Promise<T>): Promise<T> => withAzureLease(buildAzureClaudeDeploymentKey(cfg.endpoint ?? '', cfg.modelId), signal, fn);
            seen = await probeAzureCohereV4Image({ ...cfg, signal, lease }, fnv1a64Hex, Date.now);
            return seen.status === 'supported' ? null : pictureError(seen.reason ?? '');
        },
        keep: async () => {
            const { settings } = plugin;
            const now = await selectVisualBackend(plugin);
            // Changed meanwhile, or it says nothing: the feature goes on with what it knew.
            if (!seen || seen.status === 'needs-retry' || now.cfg?.backend !== 'azure-cohere-v4' || computeProbeIdentity(now.cfg, fnv1a64Hex) !== seen.identityHash) return;
            // "It cannot" sends the pictures to the person's own key outside the company, if there is one. That is decided at its own place.
            if (seen.status === 'unsupported' && (now.kind === 'ready' || await getCohereVisualApiKey(plugin))) return;
            if (isProbeFresh(settings.azureVisualImageProbe, now.cfg, fnv1a64Hex) && settings.azureVisualImageProbe?.status === seen.status) return;
            settings.azureVisualImageProbe = seen;
            await plugin.saveSettings();
        },
    };
}

const voiceAsk = (engine: CheckableTtsEngine, job: AiJobId, voice: string): JobAsk => ({
    use: engine.use(job, voice),
    kind: 'voice',
    ask: (signal) => engine.synthesizeChunk('Ping.', voice, signal).then(() => null, thrown),
});

/** The main AI for this job. Without its key it is there, but nobody would answer; the service that stands in when nothing is set up has no `use`. */
function mainUse(plugin: AIOrganiserPlugin, job: AiJobId): AiUse | null {
    const use = (plugin.llmService as Partial<CloudLLMService>).use?.(job);
    return use && (use.key || use.company === 'own-server') ? use : null;
}

/** What would do each job now, and how to ask it. Null when nothing would. */
const ASK: Record<AiJobId, (plugin: AIOrganiserPlugin) => Promise<JobAsk | null>> = {
    text: (plugin) => {
        const service = plugin.llmService;
        const use = mainUse(plugin, 'text');
        return Promise.resolve(use ? {
            use, kind: 'text', ask: (signal) => ping(service as CloudLLMService, signal),
        } : null);
    },
    pictures: (plugin) => {
        const service = plugin.llmService as CloudLLMService;
        const reads = (service as Partial<CloudLLMService>).getMultimodalCapability?.().includes('image');
        const use = reads ? mainUse(plugin, 'pictures') : null;
        return Promise.resolve(use ? { use, kind: 'pictures', ask: () => readTest(service, 'pictures') } : null);
    },
    pdf: async (plugin) => {
        const config = await getPdfProviderConfig(plugin);
        if (!config) return null;
        if (pdfUsesMainService(plugin.settings, config)) {
            // While nothing is set up, or set up wrongly, a service stands in that nobody can ask.
            const main = plugin.llmService as CloudLLMService;
            const use = (main as Partial<CloudLLMService>).use?.('pdf');
            return use ? { use, kind: 'pdf', ask: () => readTest(main, 'pdf') } : null;
        }
        const service = await pdfServiceFor(plugin.app, config);
        return {
            use: service.use('pdf'), kind: 'pdf',
            ask: async () => { try { return await readTest(service, 'pdf'); } finally { await service.dispose(); } },
        };
    },
    recordings: async (plugin) => {
        const found = await getAudioTranscriptionApiKey(plugin);
        if (!found) return null;
        const { key, provider, azureEndpoint } = found;
        const use = recordingUse({ provider, apiKey: key, azureEndpoint });
        return {
            use, kind: 'recordings',
            ask: async (signal) => {
                if (provider === 'azure-speech') {
                    const heard = await fastTranscribeRequest({ endpoint: azureEndpoint ?? '', key, audioBytes: silence(), filename: 'ping.wav', timeoutMs: ASK_MS, signal });
                    return heard.ok ? null : soundError(heard.error);
                }
                const reply = await probeTranscriptionUpload(silence(), { provider: provider === 'openai-gpt-audio' ? 'openai' : provider, apiKey: key, azureEndpoint }, ASK_MS);
                if (!reply.ok) return 'no-connection';
                const { status, text = '' } = reply.value;
                return lacksRecordings(provider, status, text) ? 'no-recordings' : aboutSound(status, text);
            },
        };
    },
    speakers: async (plugin) => {
        const found = await resolveDiarizationFor(plugin);
        if (found.kind !== 'available') return null;
        if (found.providerName === 'deepgram') {
            const key = await getDeepgramApiKey(plugin);
            return key ? {
                use: deepgramUse(key), kind: 'speakers',
                ask: async (signal) => {
                    const heard = await createDiarizationProviderFor(plugin, 'deepgram')
                        .transcribeWithDiarization(plugin.app, silence(), { filename: 'ping.wav', timeoutMs: ASK_MS, signal });
                    // Nobody speaks in a second of silence: that answer is the proof.
                    return heard.ok || heard.error === 'no-utterances' ? null : soundError(heard.error);
                },
            } : null;
        }
        const endpoint = getSpeechFastTranscriptionEndpoint(plugin.settings);
        const credential = await resolveAzureSpeechCredential(plugin);
        if (!endpoint.ok || !credential.ok) return null;
        const { key } = credential.value;
        return {
            use: recordingUse({ provider: 'azure-speech', apiKey: key, azureEndpoint: endpoint.value }, 'speakers'), kind: 'speakers',
            ask: async (signal) => {
                const heard = await fastTranscribeRequest({
                    endpoint: endpoint.value, key, audioBytes: silence(), filename: 'ping.wav', timeoutMs: ASK_MS, signal, diarization: { enabled: true, maxSpeakers: 2 },
                });
                return heard.ok ? null : soundError(heard.error);
            },
        };
    },
    youtube: async (plugin) => {
        const key = await getYouTubeGeminiApiKey(plugin);
        return key ? {
            use: youtubeUse(key, FIXED.youtubeModel), kind: 'youtube', ask: (signal) => videoTest(plugin, key, signal),
        } : null;
    },
    search: async (plugin) => {
        const { settings } = plugin;
        const key = await getEmbeddingApiKey(plugin) ?? '';
        const { service } = await createEmbeddingServiceFromSettings(settings, key);
        if (!service) return null;
        const { model, provider } = service.getModelInfo();
        const builtIn = provider === 'local-onnx';
        const own = settings.embeddingProvider === 'ollama';
        const inAzure = !builtIn && settings.embeddingProvider === 'openai' && isAzureMode(plugin.settings);
        return {
            use: {
                job: 'search', model, company: builtIn ? 'built-in' : own ? 'own-server' : inAzure ? 'azure' : settings.embeddingProvider,
                address: own ? settings.localEndpoint : inAzure ? getOpenAIEmbeddingsEndpoint(settings) : '', key: builtIn || own ? '' : key,
            },
            kind: 'search',
            ask: async () => {
                try {
                    const { success, status, error, embedding } = await service.generateEmbedding('ping');
                    if (success) return embedding?.length ? null : 'no-answer';
                    if (status === undefined) return 'no-answer';
                    return own && status === 0 ? 'not-running' : aiFailureOf(status, error);
                } finally {
                    await service.dispose();
                }
            },
        };
    },
    'read-aloud': async (plugin) => {
        const voice = await resolveNarrationVoice(plugin);
        const engine = voice.ok ? await voice.value.provider.factory(plugin) : null;
        return voice.ok && engine ? voiceAsk(engine, 'read-aloud', voice.value.voice) : null;
    },
    podcast: async (plugin) => {
        const found = await resolveNewsletterTts(plugin);
        if (!found.ok) return null;
        return voiceAsk(found.engine ?? new GeminiTtsEngine(found.apiKey, resolveGeminiTtsModel()), 'podcast', plugin.settings.newsletterPodcastVoice || 'Charon');
    },
    'web-research': async (plugin) => {
        const facts = await readAiFacts(plugin);
        if (!facts.ok) throw new Error(facts.error);
        const { now } = answerJob('web-research', facts.value);
        if (!now) return null;
        const route = now === 'azure' ? 'claude-web-search' : now.route;
        const provider = new ResearchSearchService(plugin).getProvider(route as SearchProviderType);
        if (!provider) return null;
        if (route === 'claude-web-search') {
            const key = await getClaudeWebSearchKey(plugin);
            if (!key) return null;
            const adapter = provider as ClaudeWebSearchAdapter;
            return { use: adapter.use(key), kind: 'web', ask: (signal) => searchTest(adapter, signal) };
        }
        const secret = wayByRoute('web-research', route)?.ownSecret;
        const key = secret ? await plugin.secretStorageService.getSecret(secret) : null;
        return key ? {
            use: { job: 'web-research', company: wayByRoute('web-research', route)?.company ?? route, address: '', model: '', key }, kind: 'web',
            ask: () => provider.search(TEST_SEARCH.words, { maxResults: 1 }).then((results) => (results.length > 0 ? null : 'wrong-answer'), thrown),
        } : null;
    },
    'page-pictures': async (plugin) => {
        const found = await selectVisualBackend(plugin);
        return found.cfg ? pagePictureAsk(plugin, found.cfg) : null;
    },
};

/** What would do this job as things are set now, and how to ask it. Rejects when a key cannot be looked up. */
export function askOf(plugin: AIOrganiserPlugin, job: AiJobId): Promise<JobAsk | null> {
    return ASK[job](plugin);
}

/**
 * The same plugin with other settings or keys, for a question before anything is stored. The plugin itself is not touched.
 * The running main AI stays the one it is, so this is not for the jobs the main AI does itself (`mainAi.ts` asks those).
 */
export function asIf(plugin: AIOrganiserPlugin, set: Partial<AIOrganiserSettings>, keys: Readonly<Record<string, string>> = {}): AIOrganiserPlugin {
    const view = Object.create(plugin) as AIOrganiserPlugin;
    view.settings = { ...plugin.settings, ...set };
    const store = Object.create(plugin.secretStorageService) as AIOrganiserPlugin['secretStorageService'];
    store.getSecret = (id) => (id in keys ? Promise.resolve(keys[id]) : plugin.secretStorageService.getSecret(id));
    Object.assign(store, { plugin: view });
    view.secretStorageService = store;
    return view;
}

/** Ask, but not longer than its time. Never rejects. */
export async function askNow(ask: JobAsk, signal: AbortSignal): Promise<Told> {
    if (signal.aborted) return 'stopped';
    const limit = new AbortController();
    const stop = (): void => limit.abort();
    signal.addEventListener('abort', stop, { once: true });
    const { job, company } = ask.use;
    const timer = window.setTimeout(stop, company === 'own-server' ? OWN_SERVER_MS : job === 'text' ? TEXT_MS : LONG.has(job) ? LONG_MS : ASK_MS);
    const over = new Promise<Told>((resolve) => {
        // The model in the plugin may still be loading: that is no failure.
        limit.signal.addEventListener('abort', () => resolve(signal.aborted ? 'stopped' : company === 'built-in' ? 'loading' : 'no-connection'), { once: true });
    });
    try {
        return await Promise.race([ask.ask(limit.signal), over]);
    } catch (error) {
        logger.error('AI', 'The check of a job could not be made', error);
        return signal.aborted ? 'stopped' : 'no-answer';
    } finally {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', stop);
    }
}

/** An address of the same Azure resource that answered, for a job whose own address is missing. A fixed value: using it asks nothing again. */
export interface AddressFound {
    job: AiJobId;
    set: Partial<AIOrganiserSettings>;
    use: AiUse;
}

export interface Checked {
    /** What each job said; a job that is missing here was not asked. */
    told: Map<AiJobId, Told>;
    found: AddressFound[];
}

/** One resource has the same name in front of every ending, so its other services may be there with the same key. */
async function lookBeside(plugin: AIOrganiserPlugin, job: AiJobId, signal: AbortSignal): Promise<AddressFound | null> {
    const { settings } = plugin;
    if (!isAzureMode(settings) || (job !== 'recordings' && job !== 'search')) return null;
    const main = readAzureAddress((settings.cloudServiceType === 'azure-openai' ? settings.azureOpenAIEndpoint : settings.azureAIEndpoint) ?? '');
    if (!main.ok || main.value.gateway) return null;
    const set: Partial<AIOrganiserSettings> = job === 'search'
        ? { azureOpenAIEndpoint: main.value.openai }
        : { azureSpeechEndpoint: main.value.claude.replace('.services.ai.', '.cognitiveservices.') };
    const [field] = Object.keys(set) as Array<'azureOpenAIEndpoint' | 'azureSpeechEndpoint'>;
    // An address that is there was chosen by somebody, and search with another company needs none.
    if (settings[field]?.trim() || (job === 'search' && settings.embeddingProvider !== 'openai')) return null;
    const ask = await askOf(asIf(plugin, set), job);
    return ask && await askNow(ask, signal) === null ? { job, set, use: ask.use } : null;
}

/** Two at a time: a person waits, and a company with a limit on requests is not flooded. */
const AT_ONCE = 2;

/**
 * Ask the AI of these jobs, equal requests once, and keep what was heard. `onTold` hears every answer as it comes. After a stop, what was
 * answered stays and the rest was `stopped`. An error only when keys or settings cannot be looked up.
 */
export async function checkJobs(
    plugin: AIOrganiserPlugin, jobs: readonly AiJobId[], signal: AbortSignal, onTold: (job: AiJobId) => void = () => undefined,
): Promise<Result<Checked>> {
    const groups = new Map<string, JobAsk[]>();
    const nobody: AiJobId[] = [];
    try {
        for (const job of jobs) {
            const ask = await askOf(plugin, job);
            if (!ask) { nobody.push(job); continue; }
            const { company, address, model, key } = ask.use;
            const same = JSON.stringify([ask.kind, company, address, model, key]);
            groups.set(same, [...groups.get(same) ?? [], ask]);
        }
    } catch {
        logger.warn('AI', 'What does the jobs could not be looked up'); // no error text: it could hold an address or a key
        return err('ai-facts-unreadable');
    }
    const checked: Checked = { told: new Map(), found: [] };
    const keep: Array<() => Promise<void>> = [];
    const hear = async (group: readonly JobAsk[], answer: Told): Promise<void> => {
        for (const { use } of group) {
            const noted = isUnclear(answer) ? plugin.aiHeard.noteUnclear(use, answer) : plugin.aiHeard.note(use, answer, true);
            await noted.catch((error: unknown) => logger.warn('AI', 'The result of an AI check could not be noted', error));
            checked.told.set(use.job, answer);
            onTold(use.job);
        }
    };
    const work: Array<() => Promise<void>> = [
        ...[...groups.values()].map((group) => async () => {
            await hear(group, await askNow(group[0], signal));
            if (group[0].keep) keep.push(group[0].keep);
        }),
        ...nobody.map((job) => async () => {
            const found = await lookBeside(plugin, job, signal).catch(() => null);
            if (found) checked.found.push(found);
        }),
    ];
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        // After a stop the rest is asked nothing, and is told so.
        for (let next = work.shift(); next; next = work.shift()) await next();
    }));
    // At the end: saving starts the main AI again, which would stop what is still being asked.
    for (const store of keep) await store().catch((error: unknown) => logger.warn('AI', 'What the picture test showed could not be stored', error));
    return ok(checked);
}

