/**
 * Asking the AI of a job, so that "it worked" is something that happened. One place finds out what would do a job, down to the key, through
 * the job's own route; that is also how a screen looks up what was heard before (`aiHeard.ts`).
 *
 * A check sends the word "ping" or a second of silence, never anything of the person. It changes no setting and is only run on a click.
 */
import type AIOrganiserPlugin from '../main';
import type { AIOrganiserSettings } from '../core/settings';
import { err, ok, type Result } from '../core/result';
import { logger } from '../utils/logger';
import type { AdapterType } from './adapters';
import { PROVIDER_ENDPOINT } from './adapters/providerRegistry';
import { aiFailureOf, type AiFailure } from './aiFailure';
import type { AiUse } from './aiHeard';
import { readAiFacts } from './aiJobFacts';
import { answerJob, wayByRoute, type AiJobId } from './aiJobs';
import { getAudioTranscriptionApiKey, getClaudeWebSearchKey, getDeepgramApiKey, getEmbeddingApiKey, getYouTubeGeminiApiKey } from './apiKeyHelpers';
import { fastTranscribeRequest, probeTranscriptionUpload, recordingUse } from './audioTranscriptionService';
import { buildSilentWavBytes } from './azure/azureConnectionTest';
import { resolveAzureSpeechCredential } from './azure/azureSpeechCredential';
import { getOpenAIEmbeddingsEndpoint, getSpeechFastTranscriptionEndpoint, isAzureMode } from './azure/endpointResolver';
import { CloudLLMService } from './cloudService';
import { deepgramUse } from './diarization/deepgramAdapter';
import { createDiarizationProviderFor, resolveDiarizationFor } from './diarization/diarizationSelection';
import { createEmbeddingServiceFromSettings } from './embeddings';
import { readAzureAddress } from './mainAi';
import { resolveNewsletterTts } from './newsletter/resolveNewsletterTts';
import { getPdfProviderConfig, pdfServiceFor, pdfUsesMainService } from './pdfTranslationService';
import type { ClaudeWebSearchAdapter } from './research/adapters/claudeWebSearchAdapter';
import { ResearchSearchService } from './research/researchSearchService';
import type { SearchProviderType } from './research/researchTypes';
import { resolveNarrationVoice } from './tts/narrationVoice';
import { GeminiTtsEngine, type CheckableTtsEngine } from './tts/ttsEngine';
import { resolveGeminiTtsModel } from './tts/ttsProviderRegistry';
import { selectVisualBackend } from './visualEmbedding/visualBackendResolver';
import { pagePictureUse } from './visualEmbedding/cohereV4VisualEmbeddingService';
import { youtubeUse } from './youtubeService';
import { FIXED } from '../core/fixedValues';

/** What an AI said: `null` it did the job, a kind when not, `undefined` when the reply says nothing about the job. */
export type Told = AiFailure | null | undefined;

export interface JobAsk {
    use: AiUse;
    /** Null when only real use can show it. */
    ask: ((signal: AbortSignal) => Promise<Told>) | null;
    /** The kind of request: two jobs with an equal one, sent with equal parts, are asked once. */
    kind: string;
}

/** Chosen, not measured: waiting for a free place, sending and reading. The person can stop earlier. */
const ASK_MS = 60_000;
const TEXT_MS = 45_000;
/** A program on this computer may load its model first. */
const OWN_SERVER_MS = 120_000;
/** A second is the shortest clip that every service takes. */
const SILENCE_SECONDS = 1;

/** What a reply to a simple "ping" can say about another job with the same key: only that the key is no good. */
const ABOUT_THE_KEY: ReadonlySet<Told> = new Set<Told>(['key-refused', 'no-access', 'no-credit', 'busy', 'no-connection']);

const silence = (): ArrayBuffer => buildSilentWavBytes(SILENCE_SECONDS).buffer;

/** A refusal of the silent clip itself says nothing about the service. */
const aboutSound = (status: number, body: string): Told => {
    const failure = status === 200 ? null : aiFailureOf(status, body);
    return failure === 'no-answer' ? undefined : failure;
};

/** What the code of a sound request says: "http-401: …", "timeout", "network: …". */
function soundError(code: string): Told {
    const status = /^http-(\d+)/.exec(code);
    if (status) return aboutSound(Number(status[1]), code);
    if (code === 'aborted') return undefined;
    return code === 'timeout' || code.startsWith('network') ? 'no-connection' : undefined;
}

/** The kind of what a request threw. */
function thrown(error: unknown): Told {
    const e = error as { name?: string; message?: string; status?: unknown; httpStatus?: unknown } | null;
    if (e?.name === 'AbortError') return undefined;
    const status = [e?.httpStatus, e?.status].find((s): s is number => typeof s === 'number');
    if (status === 200) return 'no-answer';
    return aiFailureOf(status ?? 0, e?.message ?? '');
}

/** One word to a company, with the key and address of a job that has no small request of its own. */
async function ping(service: CloudLLMService, signal: AbortSignal): Promise<Told> {
    try {
        const { error } = await service.testConnection(signal);
        return error && ABOUT_THE_KEY.has(error.failure) ? error.failure : undefined;
    } finally {
        await service.dispose();
    }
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
            use, kind: 'text',
            ask: async (signal) => {
                const { error } = await (service as CloudLLMService).testConnection(signal);
                return error ? error.failure : null;
            },
        } : null);
    },
    pictures: (plugin) => {
        const reads = (plugin.llmService as Partial<CloudLLMService>).getMultimodalCapability?.().includes('image');
        const use = reads ? mainUse(plugin, 'pictures') : null;
        return Promise.resolve(use ? { use, kind: 'pictures', ask: null } : null);
    },
    pdf: async (plugin) => {
        const config = await getPdfProviderConfig(plugin);
        if (!config) return null;
        if (pdfUsesMainService(plugin.settings, config)) return { use: (plugin.llmService as CloudLLMService).use('pdf'), kind: 'pdf', ask: null };
        const service = await pdfServiceFor(plugin.app, config);
        return { use: service.use('pdf'), kind: 'ping', ask: (signal) => ping(service, signal) };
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
                return reply.ok ? aboutSound(reply.value.status, reply.value.text ?? '') : 'no-connection';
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
            use: youtubeUse(key, FIXED.youtubeModel), kind: 'ping',
            ask: (signal) => ping(new CloudLLMService({ type: 'gemini', endpoint: PROVIDER_ENDPOINT.gemini, apiKey: key, modelName: FIXED.youtubeModel }, plugin.app), signal),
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
            const use = (provider as ClaudeWebSearchAdapter).use(key);
            const service = (): CloudLLMService => new CloudLLMService({
                type: use.company as AdapterType, endpoint: use.address, apiKey: key, modelName: use.model,
                azureClaudeAuthHeader: plugin.settings.azureClaudeViaOpenAIGateway ? 'api-key' : 'bearer',
            }, plugin.app);
            return { use, kind: 'ping', ask: (signal) => ping(service(), signal) };
        }
        const secret = wayByRoute('web-research', route)?.ownSecret;
        const key = secret ? await plugin.secretStorageService.getSecret(secret) : null;
        return key ? {
            use: { job: 'web-research', company: wayByRoute('web-research', route)?.company ?? route, address: '', model: '', key }, kind: 'web',
            ask: () => provider.search('ping', { maxResults: 1 }).then(() => null, thrown),
        } : null;
    },
    'page-pictures': async (plugin) => {
        const found = await selectVisualBackend(plugin);
        return found.kind === 'unavailable' ? null : { use: pagePictureUse(found.cfg), kind: 'page-pictures', ask: null };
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

/** Ask, but not longer than its time. `undefined` also when the person stopped. Never rejects. */
export async function askNow(ask: JobAsk, signal: AbortSignal): Promise<Told> {
    if (!ask.ask || signal.aborted) return undefined;
    const limit = new AbortController();
    const stop = (): void => limit.abort();
    signal.addEventListener('abort', stop, { once: true });
    const { job, company } = ask.use;
    const timer = window.setTimeout(stop, company === 'own-server' ? OWN_SERVER_MS : job === 'text' ? TEXT_MS : ASK_MS);
    const over = new Promise<Told>((resolve) => {
        // The model in the plugin may still be loading: that is no failure.
        limit.signal.addEventListener('abort', () => resolve(signal.aborted || company === 'built-in' ? undefined : 'no-connection'), { once: true });
    });
    try {
        return await Promise.race([ask.ask(limit.signal), over]);
    } catch (error) {
        logger.error('AI', 'The check of a job could not be made', error);
        return undefined;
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
    /** What each job said; a job that is missing here was not asked, or the reply says nothing about it. */
    told: Map<AiJobId, AiFailure | null>;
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
 * answered stays and the rest is as before. An error only when keys or settings cannot be looked up.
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
    const work: Array<() => Promise<void>> = [
        ...[...groups.values()].map((group) => async () => {
            const answer = await askNow(group[0], signal);
            if (answer === undefined) return;
            for (const { use } of group) {
                await plugin.aiHeard.note(use, answer).catch((error: unknown) => logger.warn('AI', 'The result of an AI check could not be noted', error));
                checked.told.set(use.job, answer);
                onTold(use.job);
            }
        }),
        ...nobody.map((job) => async () => {
            const found = await lookBeside(plugin, job, signal).catch(() => null);
            if (found) checked.found.push(found);
        }),
    ];
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        for (let next = work.shift(); next && !signal.aborted; next = work.shift()) await next();
    }));
    return ok(checked);
}

