/**
 * What one person has: the facts that `answerJob` (aiJobs.ts) needs. Asks the real key routes, copies no rule of theirs, and
 * keeps only yes and no: a key never leaves this file. A look-up that fails is an error, not a missing key.
 */
import type AIOrganiserPlugin from '../main';
import type { AIOrganiserSettings } from '../core/settings';
import { PLUGIN_SECRET_IDS, PROVIDER_TO_SECRET_ID } from '../core/secretIds';
import { err, ok, type Result } from '../core/result';
import { logger } from '../utils/logger';
import type { AdapterType } from './adapters';
import { ALL_ADAPTERS } from './adapters/providerRegistry';
import { AI_JOBS, wayByRoute, waysFor, type AiFacts, type AiJobId, type AzureJobState } from './aiJobs';
import { companyOfKey, getClaudeWebSearchKey, getEmbeddingApiKey, resolveEndpoint, resolvePlainTextKey } from './apiKeyHelpers';
import { assertAllowed } from './azure/audioProviderPolicy';
import { isAzureMode } from './azure/endpointResolver';
import { isAzureSpeechFastTranscriptionConfigured } from './azure/azureSpeechCredential';
import type { AzureCapabilityId } from './azure/azureCapabilities';
import { resolveAzureCapability } from './azure/resolveAzureCapability';
import { getPdfProviderConfig } from './pdfTranslationService';
import { resolveProviderProfile } from './providerProfile';
import { selectVisualBackend } from './visualEmbedding/visualBackendResolver';

/** Keys that were typed into the settings before there was a key store. */
const PLAIN_FIELD: Partial<Record<string, keyof AIOrganiserSettings>> = {
    [PLUGIN_SECRET_IDS.PDF]: 'pdfApiKey',
    [PLUGIN_SECRET_IDS.AUDIO]: 'audioTranscriptionApiKey',
    [PLUGIN_SECRET_IDS.DEEPGRAM]: 'deepgramApiKey',
    [PLUGIN_SECRET_IDS.YOUTUBE]: 'youtubeGeminiApiKey',
};

async function keysOfCompanies(plugin: AIOrganiserPlugin): Promise<Set<AdapterType>> {
    const companies = ALL_ADAPTERS.filter((company) => company !== 'azure-claude' && company !== 'azure-openai');
    const keys = await Promise.all(companies.map(async (company) =>
        (PROVIDER_TO_SECRET_ID[company] ? await plugin.secretStorageService.getProviderKey(company) : null) || resolvePlainTextKey(plugin.settings, company)));
    return new Set(companies.filter((_company, i) => keys[i]));
}

async function keysOfJobs(plugin: AIOrganiserPlugin): Promise<Map<string, string | null>> {
    const found = new Map<string, string | null>();
    const ids = new Set(AI_JOBS.flatMap((job) => waysFor(job).map((way) => way.ownSecret)));
    for (const id of ids) {
        if (!id) continue;
        const field = PLAIN_FIELD[id];
        // The search key may be a key of another company than search uses; its own route knows.
        if (id === PLUGIN_SECRET_IDS.EMBEDDING) {
            if (wayByRoute('search', plugin.settings.embeddingProvider)?.ownSecret === id && await getEmbeddingApiKey(plugin)) found.set(id, null);
            continue;
        }
        const key = await plugin.secretStorageService.getSecret(id) || (field && plugin.settings[field]);
        if (typeof key === 'string' && key) found.set(id, await companyOfKey(plugin, id, key));
    }
    return found;
}

function chosenRoutes(settings: AIOrganiserSettings): AiFacts['chosen'] {
    return {
        pdf: settings.pdfProvider,
        // The short-recording way of OpenAI falls back to the ordinary one, with the same company.
        recordings: settings.audioTranscriptionProvider === 'groq' ? 'groq' : 'openai',
        speakers: settings.audioDiarisationProvider,
        search: settings.embeddingProvider,
        'read-aloud': settings.audioNarrationProvider || 'gemini',
        'web-research': settings.researchProvider,
    };
}

async function azureStates(plugin: AIOrganiserPlugin, mainReady: boolean, ownKeys: ReadonlyMap<string, string | null>): Promise<Record<AiJobId, AzureJobState>> {
    const { settings } = plugin;
    const azure: AzureJobState = { by: 'azure' };
    const outside: AzureJobState = { by: 'outside' };
    const missing = (surface: 'azure-claude' | 'azure-openai'): AzureJobState =>
        ({ by: 'nothing', reason: resolveEndpoint(surface, plugin) ? 'no-key' : 'no-endpoint' });
    const capability = async (id: AzureCapabilityId): Promise<AzureJobState> => {
        const res = await resolveAzureCapability(plugin, id);
        if (res.kind === 'azure') return azure;
        return res.kind === 'byo' ? outside : { by: 'nothing', reason: res.reason };
    };

    const surface = settings.cloudServiceType === 'azure-openai' ? 'azure-openai' : 'azure-claude';
    const main = settings.serviceType === 'local' ? outside : mainReady ? azure : missing(surface);

    // Search goes to Azure only while it is set to OpenAI; another company keeps its own key.
    const searchInAzure = async (): Promise<AzureJobState> => {
        if (settings.embeddingProvider !== 'openai') return outside;
        return resolveEndpoint('azure-openai', plugin) && await getEmbeddingApiKey(plugin) ? azure : missing('azure-openai');
    };
    const speakers = async (): Promise<AzureJobState> => {
        const set = settings.audioDiarisationProvider;
        const speech = await isAzureSpeechFastTranscriptionConfigured(plugin);
        if (speech && (set === 'deepgram' || set === 'azure-speech')) return azure;
        if (!speech && set === 'deepgram' && !settings.azureSpeechRequired) return outside;
        return { by: 'nothing', reason: speech ? 'off' : settings.azureSpeechEndpoint?.trim() ? 'no-key' : 'no-endpoint' };
    };
    const research = async (): Promise<AzureJobState> => {
        const way = wayByRoute('web-research', settings.researchProvider);
        if (way && !way.notWithAzure && way.ownSecret && ownKeys.has(way.ownSecret)) return outside;
        const claude = await getClaudeWebSearchKey(plugin) ? azure : await capability('websearch');
        const other = waysFor('web-research').some((w) => !w.notWithAzure && w.ownSecret && ownKeys.has(w.ownSecret));
        return claude.by !== 'azure' && other ? outside : claude;
    };

    // The one owner of this choice also knows what the test of the deployment said.
    const pagePictures = async (): Promise<AzureJobState> => {
        const found = await selectVisualBackend(plugin);
        // "Asked, and it cannot do it" is a result of the company's Azure, not something that is missing.
        if (found.kind !== 'unavailable' || found.cfg) return found.cfg?.backend === 'azure-cohere-v4' ? azure : outside;
        return { by: 'nothing', reason: ({ off: 'off', 'no-deployment': 'no-deployment', 'no-endpoint': 'no-endpoint', 'azure-foundry-key-missing': 'no-key', 'missing-key': 'no-byo-key', 'azure-unsupported-no-byo': 'no-azure-path' } as const)[found.reason] };
    };

    const speech = await capability('tts');
    return {
        text: main,
        pictures: main,
        pdf: await getPdfProviderConfig(plugin) ? azure : missing('azure-claude'),
        recordings: await capability('transcription'),
        speakers: await speakers(),
        youtube: await capability('youtube'),
        search: await searchInAzure(),
        // Outside Azure the stored company is used, and must pass the guard.
        'read-aloud': speech.by !== 'outside' || assertAllowed(plugin, { op: 'tts', providerId: settings.audioNarrationProvider || 'gemini' }).ok
            ? speech : { by: 'nothing', reason: 'no-azure-path' },
        podcast: speech,
        'web-research': await research(),
        'page-pictures': await pagePictures(),
    };
}

/** Look up once what this person has; every question about a job is then answered without waiting (`answerJob`). */
export async function readAiFacts(plugin: AIOrganiserPlugin): Promise<Result<AiFacts>> {
    const { settings } = plugin;
    try {
        const [profile, companyKeys, ownKeys] = await Promise.all([resolveProviderProfile(plugin), keysOfCompanies(plugin), keysOfJobs(plugin)]);
        return ok({
            cloud: settings.cloudServiceType,
            ownServerIsMain: settings.serviceType === 'local',
            mainReady: profile.valid,
            companyKeys,
            ownKeys,
            ownServerForSearch: settings.embeddingProvider === 'ollama',
            builtInAllowed: settings.enableLocalOnnxEmbeddings === true,
            strictSound: settings.azureSpeechRequired === true,
            chosen: chosenRoutes(settings),
            pdfCompanyChosen: settings.pdfCompanyChosen === true,
            azure: isAzureMode(settings) ? await azureStates(plugin, profile.valid, ownKeys) : null,
        });
    } catch {
        logger.warn('LLM', 'What the AI jobs need could not be looked up'); // no error text: it could hold an address or a key
        return err('ai-facts-unreadable');
    }
}
