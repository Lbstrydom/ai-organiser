/**
 * The main AI: checking one before it is used, and the only code that changes which one it is (the first-time window and the
 * company list in the settings). A key is stored only after it answered or the person chose to keep it.
 */
import type { App } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { PLUGIN_SECRET_IDS, PROVIDER_TO_SECRET_ID } from '../core/secretIds';
import { err, ok, type Result } from '../core/result';
import type { AIOrganiserSettings } from '../core/settings';
import { abortableRequestUrl } from '../utils/abortableRequestUrl';
import { logger } from '../utils/logger';
import type { AdapterType } from './adapters';
import { getLiveModels, providerSupportsLiveFetch } from './adapters/dynamicModelService';
import { resolveLatestModel } from './adapters/modelCapabilities';
import { PROVIDER_DEFAULT_MODEL, PROVIDER_ENDPOINT, reconcileCloudEndpoint } from './adapters/providerRegistry';
import type { AiFailure } from './aiFailure';
import { waysFor } from './aiJobs';
import { applyAzureConfigImport } from './azure/azureConfigTransfer';
import { applyAzureClaudeDeployment, applyAzureGptModel } from './azure/azureModelSync';
import { getClaudeMessagesEndpoint, getOpenAIChatEndpoint } from './azure/endpointResolver';
import { applyGatewayFixes } from './azure/gatewayAdvisor';
import { CloudLLMService, computeAvailableModelIds } from './cloudService';
import { extractAuthFromUrl } from './localModelFetcher';
import { LocalLLMService } from './localService';
import { ConnectionTestResult } from './types';

/** One AI that could become the main one: its key, and the settings that would change. Never changed after it is made. */
export interface MainAi {
    readonly company: AdapterType | 'own-server';
    readonly key: string;
    readonly set: Readonly<Partial<AIOrganiserSettings>>;
}

export type CheckFailure = AiFailure | 'stopped';

/** Time for a whole check, waiting and second tries included. Chosen, not measured; the person can stop earlier. A program on this computer may load its model first. */
const CHECK_MS = 45_000;
const OWN_SERVER_CHECK_MS = 120_000;
const FIND_MS = 5_000;

/** The settings after a change, and only those that changed. */
export function changed(settings: AIOrganiserSettings, change: (draft: AIOrganiserSettings) => void): Partial<AIOrganiserSettings> {
    const draft = structuredClone(settings);
    change(draft);
    const before = settings as unknown as Record<string, unknown>;
    return Object.fromEntries(Object.entries(draft).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key]))) as Partial<AIOrganiserSettings>;
}

/** Make another company the main one. The key (without a key store) and the model of the old one are kept, those of the new one come back. */
export function switchMainProvider(settings: AIOrganiserSettings, hasKeyStore: boolean, newType: AdapterType): void {
    const oldType = settings.cloudServiceType;
    const saved = (settings.providerSettings ??= {});
    const old = (saved[oldType] ??= {});
    if (settings.cloudApiKey && !(hasKeyStore && PROVIDER_TO_SECRET_ID[oldType])) old.apiKey = settings.cloudApiKey;
    if (settings.cloudModel) old.model = settings.cloudModel;

    settings.cloudServiceType = newType;
    settings.cloudApiKey = (!(hasKeyStore && PROVIDER_TO_SECRET_ID[newType]) && saved[newType]?.apiKey) || '';
    settings.cloudEndpoint = PROVIDER_ENDPOINT[newType];
    settings.cloudModel = saved[newType]?.model || PROVIDER_DEFAULT_MODEL[newType] || PROVIDER_DEFAULT_MODEL.openai;
    // Leaving Azure turns Azure-first off, or the next load would bring Azure back.
    if (settings.azureFirstMode && !newType.startsWith('azure')) settings.azureFirstMode = false;
}

/** The companies for which a key alone is enough. Azure and services with an address or region of their own ask for more. */
export function keyCompanies(): AdapterType[] {
    const needsMore = new Set<string>(['own-server', 'bedrock', 'vertex', 'openai-compatible']);
    return waysFor('text').map((way) => way.company).filter((company): company is AdapterType => !needsMore.has(company));
}

export function keyCandidate(settings: AIOrganiserSettings, hasKeyStore: boolean, company: AdapterType, key: string): MainAi {
    return {
        company, key,
        set: changed(settings, (draft) => {
            // A new key for the company that is set already changes nothing else, also not an address of one's own.
            if (draft.cloudServiceType !== company) switchMainProvider(draft, hasKeyStore, company);
            draft.cloudEndpoint = reconcileCloudEndpoint(company, draft.cloudEndpoint);
            draft.serviceType = 'cloud';
            if (!(hasKeyStore && PROVIDER_TO_SECRET_ID[company])) draft.cloudApiKey = key;
        }),
    };
}

export function ownServerCandidate(settings: AIOrganiserSettings, endpoint: string, model: string): MainAi {
    return {
        company: 'own-server', key: '',
        set: changed(settings, (draft) => { Object.assign(draft, { serviceType: 'local', localEndpoint: endpoint, localModel: model }); }),
    };
}

/** All endings that one Azure resource can have: the name in front of them is the same. */
const RESOURCE_HOST = /^([a-z0-9][a-z0-9-]*)\.(services\.ai\.azure\.com|cognitiveservices\.azure\.com|openai\.azure\.com)$/;
const GATEWAY_HOST = /\.azure-api\.net$/;

interface AzureAddress { claude: string; openai: string; gateway: boolean; openaiFirst: boolean }

/** Read what was pasted: an address with or without the path of a call behind it. */
export function readAzureAddress(typed: string): Result<AzureAddress> {
    let url: URL;
    try {
        url = new URL(/^[a-z]+:\/\//i.test(typed.trim()) ? typed.trim() : `https://${typed.trim()}`);
    } catch {
        return err('azure-address-invalid');
    }
    if (url.protocol !== 'https:' || url.username || url.port) return err('azure-address-invalid');
    const resource = RESOURCE_HOST.exec(url.hostname);
    if (resource) {
        const [, name, ending] = resource;
        return ok({
            claude: `https://${name}.services.ai.azure.com`, openai: `https://${name}.openai.azure.com`,
            gateway: false, openaiFirst: ending === 'openai.azure.com',
        });
    }
    if (!GATEWAY_HOST.test(url.hostname)) return err('azure-address-invalid');
    // A gateway may have a part of its own before the path of the call.
    const own = url.pathname.replace(/\/(openai|anthropic)(\/.*)?$/i, '').replace(/\/+$/, '');
    return ok({ claude: url.origin + own, openai: url.origin + own, gateway: true, openaiFirst: true });
}

/**
 * What one address and key from IT can stand for, the most likely first: Claude and OpenAI models have different calls in Azure.
 * Without a name the usual one is tried, or the one that a set-up text brought along.
 */
export function azureCandidates(
    settings: AIOrganiserSettings, hasKeyStore: boolean, typed: { address: string; key: string; name?: string; setup?: unknown },
): Result<MainAi[]> {
    const { key, name = '', setup } = typed;
    const read = readAzureAddress(typed.address);
    if (!read.ok) return read;
    const address = read.value;
    const named = name.trim();
    // A set-up text with both addresses: they belong together, also when they are of two resources.
    const { azureAIEndpoint, azureOpenAIEndpoint } = (setup ?? {}) as { azureAIEndpoint?: unknown; azureOpenAIEndpoint?: unknown };
    const pair = [azureAIEndpoint, azureOpenAIEndpoint].filter((a): a is string => typeof a === 'string' && a.trim() !== '');
    if (pair.some((a) => !readAzureAddress(a).ok)) return err('azure-address-invalid');
    const candidate = (company: 'azure-claude' | 'azure-openai'): MainAi => ({
        company, key,
        set: changed(settings, (draft) => {
            if (draft.cloudServiceType !== company) switchMainProvider(draft, hasKeyStore, company);
            // After the switch: the names in the text are for the model that is sent now.
            if (setup !== undefined) applyAzureConfigImport(draft, setup);
            draft.serviceType = 'cloud';
            draft.azureFirstMode = true;
            if (hasKeyStore) draft.azureKeyStored = true;
            else draft.azureApiKey = key;
            if (named && company === 'azure-claude') applyAzureClaudeDeployment(draft, named);
            if (named && company === 'azure-openai') {
                applyAzureGptModel(draft, named);
                if (draft.azureRoutingMode === 'deployment-based') draft.azureDeployments = { ...draft.azureDeployments, chat: named };
            }
            if (pair.length === 2) return;
            // One key for one resource: any other address would get a key that is not its own.
            for (const field of ['azureAIEndpoint', 'azureOpenAIEndpoint'] as const) {
                const kept = readAzureAddress(draft[field] ?? '');
                if (!kept.ok || kept.value.claude !== address.claude) draft[field] = '';
            }
            if (address.gateway) {
                draft.azureOpenAIEndpoint = address.openai;
                applyGatewayFixes(draft);
                return;
            }
            if (company === 'azure-claude') draft.azureAIEndpoint = address.claude;
            else draft.azureOpenAIEndpoint = address.openai;
            if (company === 'azure-claude') draft.azureClaudeViaOpenAIGateway = false;
        }),
    });
    const openaiFirst = /claude/i.test(named) ? false : /gpt|^o\d/i.test(named) ? true : address.openaiFirst;
    const both = [candidate('azure-claude'), candidate('azure-openai')];
    return ok(openaiFirst ? both.reverse() : both);
}

/** The text service for these settings, with this key. Azure has its address in fields of its own. */
function serviceFor(app: App, settings: AIOrganiserSettings, candidate: MainAi): CloudLLMService | LocalLLMService {
    const s = { ...settings, ...candidate.set };
    if (candidate.company === 'own-server') {
        return new LocalLLMService({ endpoint: s.localEndpoint, modelName: s.localModel, language: s.language }, app);
    }
    const type = candidate.company;
    return new CloudLLMService({
        endpoint: type === 'azure-claude' ? getClaudeMessagesEndpoint(s) : type === 'azure-openai' ? getOpenAIChatEndpoint(s) : s.cloudEndpoint,
        apiKey: candidate.key,
        modelName: s.cloudModel,
        type,
        language: s.language,
        thinkingMode: s.claudeThinkingMode,
        capabilityModel: type === 'azure-claude' ? s.azureClaudeModel : undefined,
        azureClaudeAuthHeader: s.azureClaudeViaOpenAIGateway ? 'api-key' : 'bearer',
    }, app);
}

/** The usual model of a company is gone: the newest of the same kind that the company lists for this key. Only for an alias, never for a name somebody chose. */
async function withCurrentModel(settings: AIOrganiserSettings, candidate: MainAi, signal: AbortSignal): Promise<MainAi | null> {
    const { company } = candidate;
    const alias = candidate.set.cloudModel ?? settings.cloudModel;
    if (company === 'own-server' || !alias.startsWith('latest-') || !providerSupportsLiveFetch(company)) return null;
    if (signal.aborted) return null;
    const tried = resolveLatestModel(company, alias, computeAvailableModelIds(company));
    const stopped = new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true });
    });
    const live = await Promise.race([getLiveModels(company, candidate.key, { forceRefresh: true }), stopped]);
    const pick = resolveLatestModel(company, alias, live.map((model) => model.id));
    // The list is not kept after a restart, so the name itself is what gets saved.
    return pick && pick !== tried && !pick.startsWith('latest-') ? { ...candidate, set: { ...candidate.set, cloudModel: pick } } : null;
}

/** What says most to the person when several ways were tried. */
const TELLING: readonly CheckFailure[] = ['stopped', 'model-unknown', 'no-credit', 'busy', 'key-refused', 'no-access', 'no-answer', 'not-there', 'not-running', 'no-connection'];

/** Ask each candidate for one short answer until one gives it. Ok holds exactly the one that answered; nothing is stored. Never rejects. */
export async function checkMainAi(app: App, settings: AIOrganiserSettings, candidates: readonly MainAi[], signal: AbortSignal): Promise<Result<MainAi>> {
    const limit = new AbortController();
    const stop = (): void => limit.abort();
    if (signal.aborted) return err('stopped');
    signal.addEventListener('abort', stop, { once: true });
    const timer = window.setTimeout(stop, candidates.some((c) => c.company === 'own-server') ? OWN_SERVER_CHECK_MS : CHECK_MS);
    const failures: CheckFailure[] = [];
    try {
        for (const first of candidates) {
            for (let candidate: MainAi | null = first; candidate;) {
                const { result, error }: Awaited<ReturnType<CloudLLMService['testConnection']>> = await serviceFor(app, settings, candidate).testConnection(limit.signal);
                if (signal.aborted) return err('stopped');
                if (result === ConnectionTestResult.Success) return ok(candidate);
                failures.push(limit.signal.aborted ? 'no-connection' : error?.failure ?? 'no-answer');
                candidate = candidate === first && error?.failure === 'model-unknown' ? await withCurrentModel(settings, first, limit.signal) : null;
            }
            if (limit.signal.aborted) break;
        }
    } catch (error) {
        if (!limit.signal.aborted) logger.error('AI', 'The check could not be made', error);
        failures.push(signal.aborted ? 'stopped' : limit.signal.aborted ? 'no-connection' : 'no-answer');
    } finally {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', stop);
    }
    return err(TELLING.find((failure) => failures.includes(failure)) ?? 'no-answer');
}

/** Where the key of this AI is read from: a separate key for OpenAI in Azure goes before the shared one. */
async function secretIdFor(plugin: AIOrganiserPlugin, candidate: MainAi): Promise<string | null> {
    if (candidate.company === 'own-server' || !plugin.secretStorageService.isAvailable()) return null;
    if (!candidate.company.startsWith('azure-')) return PROVIDER_TO_SECRET_ID[candidate.company] ?? null;
    const gateway = candidate.set.azureClaudeViaOpenAIGateway ?? plugin.settings.azureClaudeViaOpenAIGateway;
    const separate = (candidate.company === 'azure-openai' || gateway) && await plugin.secretStorageService.getSecret(PLUGIN_SECRET_IDS.AZURE_OPENAI);
    return separate ? PLUGIN_SECRET_IDS.AZURE_OPENAI : PLUGIN_SECRET_IDS.AZURE_AI_FOUNDRY;
}

/** Settings and keys that belong together: all of them are stored, or none. */
export interface Change {
    set: Partial<AIOrganiserSettings>;
    /** Secret id -> key. */
    secrets: Readonly<Record<string, string>>;
    /** What these settings must still be, or the change was made for something else. */
    was?: Partial<AIOrganiserSettings>;
}

/** One at a time: putting back an earlier key must never undo a later one. */
let storing: Promise<unknown> = Promise.resolve();

/** Store settings and keys together. `make` runs when it is this change's turn. When something cannot be written, all is as it was. Never rejects. */
export function storeTogether(plugin: AIOrganiserPlugin, make: () => Promise<Result<Change>>): Promise<Result<void>> {
    const run = storing.then(async () => {
        const change = await make();
        return change.ok ? await store(plugin, change.value) : err<void>(change.error);
    }).catch((error: unknown) => {
        logger.error('AI', 'A change could not be prepared', error);
        return err<void>('ai-facts-unreadable');
    });
    storing = run;
    return run;
}

/** Make this the main AI. */
export function useMainAi(plugin: AIOrganiserPlugin, candidate: MainAi): Promise<Result<void>> {
    return storeTogether(plugin, async () => {
        const id = await secretIdFor(plugin, candidate).catch(() => undefined);
        return id === undefined ? err('key-not-saved') : ok({ set: candidate.set, secrets: id ? { [id]: candidate.key } : {} });
    });
}

async function store(plugin: AIOrganiserPlugin, { set, secrets, was = {} }: Change): Promise<Result<void>> {
    const settings = plugin.settings as unknown as Record<string, unknown>;
    if (Object.entries(was).some(([field, value]) => JSON.stringify(settings[field]) !== JSON.stringify(value))) return err('ai-settings-changed');
    const entries = Object.entries(structuredClone(set));
    const before = entries.map(([field]) => settings[field]);
    const keys = plugin.secretStorageService;
    const written: Array<[id: string, key: string, before: string]> = [];
    /** Put back only what this change wrote itself; a key that somebody stored meanwhile stays. */
    const putKeysBack = async (): Promise<boolean> => {
        let all = true;
        for (const [id, key, old] of written) {
            try {
                if (await keys.getSecret(id) === key) await keys.setSecret(id, old);
            } catch {
                all = false; // the others are still put back
            }
        }
        return all;
    };
    try {
        for (const [id, key] of Object.entries(secrets)) {
            const old = await keys.getSecret(id) ?? '';
            await keys.setSecret(id, key);
            written.push([id, key, old]);
        }
    } catch {
        return err(await putKeysBack() ? 'key-not-saved' : 'ai-setup-unfinished');
    }
    for (const [field, value] of entries) settings[field] = value;
    try {
        await plugin.saveSettings();
        return ok(undefined);
    } catch (error) {
        logger.error('AI', 'The settings of the AI could not be saved', error);
        entries.forEach(([field, value], i) => { if (settings[field] === value) settings[field] = before[i]; });
        return err(await putKeysBack() ? 'setting-not-saved' : 'ai-setup-unfinished');
    }
}

/** Names of models that only search or listen. */
const NOT_FOR_TEXT = /embed|rerank|whisper|(^|[/:-])(bge|gte|e5|nomic)-/i;

/** The first program on this computer that answers, with its text models. An empty list: it runs, but has no model yet. */
export async function findLocal(endpoints: readonly string[], signal: AbortSignal): Promise<Result<{ endpoint: string; models: string[] }>> {
    for (const endpoint of new Set(endpoints.map((e) => e.trim()).filter(Boolean))) {
        if (signal.aborted) break;
        const limit = new AbortController();
        const stop = (): void => limit.abort();
        signal.addEventListener('abort', stop, { once: true });
        const timer = window.setTimeout(stop, FIND_MS);
        try {
            const { url, headers } = extractAuthFromUrl(endpoint);
            const base = url.replace(/\/+$/, '').replace(/\/v1(\/.*)?$/, '');
            const reply = await abortableRequestUrl({ url: `${base}/v1/models`, headers, throw: false }, { signal: limit.signal });
            const listed = reply.status === 200 ? (JSON.parse(reply.text) as { data?: unknown } | null) : null;
            if (!listed || typeof listed !== 'object' || !('data' in listed)) continue;
            const names = (Array.isArray(listed.data) ? listed.data as Array<{ id?: unknown } | null> : [])
                .map((model) => model?.id).filter((id): id is string => typeof id === 'string' && !NOT_FOR_TEXT.test(id));
            return ok({ endpoint, models: names });
        } catch {
            // Not running at this address: try the next one.
        } finally {
            window.clearTimeout(timer);
            signal.removeEventListener('abort', stop);
        }
    }
    return err(signal.aborted ? 'stopped' : 'local-ai-not-running');
}
