/**
 * A key of one company never reaches another company.
 *
 * Every case builds the real plugin wiring (settings, key store, embedding factory, network adapter) with fake keys and
 * looks at the requests themselves: which address was called, and whether a key or the note text was in it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ requests: [] as Array<{ url: string; headers?: Record<string, string>; body?: string }>, notices: [] as string[] }));
vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'),
    Notice: class { constructor(m: unknown) { h.notices.push(String(m)); } hide(): void { /* not shown in a test */ } },
    requestUrl: (p: { url: string }) => {
        h.requests.push(p);
        return Promise.resolve({ status: 401, json: {}, text: '', headers: {} });
    },
}));

import { App } from 'obsidian';
import AIOrganiserPlugin from '../src/main';
import { en } from '../src/i18n/en';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { PLUGIN_SECRET_IDS, STANDARD_SECRET_IDS } from '../src/core/secretIds';
import { SecretStorageService } from '../src/services/secretStorageService';
import { createEmbeddingServiceFromSettings } from '../src/services/embeddings';
import { isByoConfigured } from '../src/services/azure/resolveAzureCapability';
import { companyLabel, keyMayGoTo } from '../src/services/keyCompany';
import { checkMainProviderConfigured, getAudioTranscriptionApiKey, getEmbeddingApiKey, labelSearchKey, resolvePlainTextKey, getFlashcardProviderConfig, getQuickPeekProviderConfig } from '../src/services/apiKeyHelpers';
import { embeddingUnavailableText } from '../src/services/embeddings/embeddingUnavailable';
import { MockSecretStorage } from './mocks/mockSecretStorage';

const NOTE = 'PRIVATE NOTE TEXT';
const MAIN = 'FAKE-MAIN-KEY';

interface Inner {
    initializeEmbeddingService(clearIndex?: boolean, surfaceDenials?: boolean): Promise<boolean>;
    applyEmbeddingSettings(changed: boolean): Promise<void>;
    getProviderApiKey(type: string): Promise<string>;
    initializeLLMService(): Promise<void>;
}

function makePlugin(settings: Partial<AIOrganiserSettings>, secrets: Record<string, string> = {}, storage = true): AIOrganiserPlugin {
    const app = new App();
    const store = new MockSecretStorage();
    for (const [id, value] of Object.entries(secrets)) void store.setSecret(id, value);
    if (storage) (app as unknown as { secretStorage: unknown }).secretStorage = store;
    const plugin = new AIOrganiserPlugin(app as never, { id: 't', version: '1.0.0', name: 'T', author: 'T', minAppVersion: '0.0.0', description: 'T' });
    plugin.settings = { ...structuredClone(DEFAULT_SETTINGS), featureFlags: { 'semantic-search': true }, ...settings };
    plugin.t = en;
    plugin.secretStorageService = new SecretStorageService(app as never, plugin as never);
    return plugin;
}

/** Start the search service the way the plugin does and embed one note with it. */
async function embedNote(plugin: AIOrganiserPlugin): Promise<void> {
    await (plugin as unknown as Inner).initializeEmbeddingService();
    await plugin.embeddingService?.generateEmbedding(NOTE);
}
const sentAnywhere = (): string => JSON.stringify(h.requests);

beforeEach(() => { h.requests.length = 0; h.notices.length = 0; });

describe('search never borrows the main key of another company', () => {
    const mains = [['claude', STANDARD_SECRET_IDS.ANTHROPIC], ['gemini', STANDARD_SECRET_IDS.GOOGLE_AI]] as const;

    it.each(mains)('main %s with the key in secret storage, search on OpenAI: no request', async (main, secretId) => {
        const plugin = makePlugin({ cloudServiceType: main, embeddingProvider: 'openai' }, { [secretId]: MAIN });
        await embedNote(plugin);
        expect(plugin.embeddingService).toBeNull();
        expect(h.requests).toEqual([]);
    });

    it.each(mains)('main %s with the key in plain settings, search on OpenAI: no request, with or without secret storage', async (main) => {
        for (const storage of [true, false]) {
            const plugin = makePlugin({ cloudServiceType: main, cloudApiKey: MAIN, embeddingProvider: 'openai' }, {}, storage);
            await embedNote(plugin);
            expect(plugin.embeddingService).toBeNull();
        }
        expect(h.requests).toEqual([]);
    });

    it('the factory on its own does not take the main key either', async () => {
        const plugin = makePlugin({ cloudServiceType: 'claude', cloudApiKey: MAIN, embeddingProvider: 'openai' });
        expect((await createEmbeddingServiceFromSettings(plugin.settings)).service).toBeNull();
    });

    it('main OpenAI, search on Cohere, Voyage, Gemini or OpenRouter: no request', async () => {
        for (const embeddingProvider of ['cohere', 'voyage', 'gemini', 'openrouter'] as const) {
            await embedNote(makePlugin({ cloudServiceType: 'openai', cloudApiKey: MAIN, embeddingProvider }, { [STANDARD_SECRET_IDS.OPENAI]: MAIN }));
        }
        expect(h.requests).toEqual([]);
    });

    it('company Azure with search on Gemini: the Azure key does not go to Google', async () => {
        await embedNote(makePlugin({ cloudServiceType: 'azure-claude', embeddingProvider: 'gemini' }, { [PLUGIN_SECRET_IDS.AZURE_AI_FOUNDRY]: MAIN }));
        expect(h.requests).toEqual([]);
    });

    it('a copy of the main key that an older version stored as the search key is not used', async () => {
        await embedNote(makePlugin({ cloudServiceType: 'claude', embeddingProvider: 'openai' },
            { [STANDARD_SECRET_IDS.ANTHROPIC]: MAIN, [PLUGIN_SECRET_IDS.EMBEDDING]: MAIN }));
        await embedNote(makePlugin({ cloudServiceType: 'claude', cloudApiKey: MAIN, embeddingApiKey: MAIN, embeddingProvider: 'openai' }));
        for (const [cloudServiceType, cloudEndpoint] of [['openai-compatible', 'https://gateway.example.com/v1/chat/completions'], ['requesty', '']] as const) {
            await embedNote(makePlugin({ cloudServiceType, cloudEndpoint, cloudApiKey: MAIN, embeddingApiKey: MAIN, embeddingProvider: 'openai' }));
        }
        // The main key and the provider's own key can differ; the copy was made from the main key.
        await embedNote(makePlugin({ cloudServiceType: 'claude', cloudApiKey: MAIN, providerSettings: { claude: { apiKey: 'FAKE-OTHER-CLAUDE' } }, embeddingApiKey: MAIN, embeddingProvider: 'openai' }));
        expect(h.requests).toEqual([]);
        // The search company's own key behind the copy is still found.
        await embedNote(makePlugin({ cloudServiceType: 'claude', embeddingProvider: 'openai' },
            { [STANDARD_SECRET_IDS.ANTHROPIC]: MAIN, [PLUGIN_SECRET_IDS.EMBEDDING]: MAIN, [STANDARD_SECRET_IDS.OPENAI]: 'FAKE-OPENAI' }));
        expect(h.requests).toHaveLength(1);
        expect(h.requests[0].headers?.Authorization).toBe('Bearer FAKE-OPENAI');
        expect(sentAnywhere()).not.toContain(MAIN);
        // So is a real search key in the settings behind a stored copy.
        expect(await getEmbeddingApiKey(makePlugin({ cloudServiceType: 'claude', embeddingProvider: 'openai', embeddingApiKey: 'FAKE-OWN' },
            { [STANDARD_SECRET_IDS.ANTHROPIC]: MAIN, [PLUGIN_SECRET_IDS.EMBEDDING]: MAIN }))).toBe('FAKE-OWN');
    });

    it('with Azure as the main AI: a personal key left in the main field may still be the search key, a copy of the Azure key may not', async () => {
        const azure = { cloudServiceType: 'azure-claude', embeddingProvider: 'gemini' } as const;
        expect(await getEmbeddingApiKey(makePlugin({ ...azure, cloudApiKey: 'FAKE-GEMINI', embeddingApiKey: 'FAKE-GEMINI' }))).toBe('FAKE-GEMINI');
        expect(await getEmbeddingApiKey(makePlugin({ ...azure, azureApiKey: MAIN, embeddingApiKey: MAIN }))).toBeNull();
        // It never reaches Azure.
        expect(await getEmbeddingApiKey(makePlugin({ ...azure, embeddingProvider: 'openai', cloudApiKey: 'FAKE-GEMINI', embeddingApiKey: 'FAKE-GEMINI' }))).toBeNull();
    });

    it('such a copy is still recognised after the keys move to secret storage, where the two keys become one', async () => {
        const plugin = makePlugin({ cloudServiceType: 'claude', cloudApiKey: MAIN, providerSettings: { claude: { apiKey: 'FAKE-OTHER-CLAUDE' } }, embeddingApiKey: MAIN, embeddingProvider: 'openai' });
        await plugin.secretStorageService.migrateFromPlainText();
        expect(plugin.settings.embeddingApiKey).toBe('');
        await embedNote(plugin);
        expect(h.requests).toEqual([]);
    });

    it('a copy left from an earlier main AI or search provider is not used either', async () => {
        // The Claude key was copied into search; then the main AI became Gemini, or OpenAI itself.
        const copied = { [STANDARD_SECRET_IDS.ANTHROPIC]: MAIN, [PLUGIN_SECRET_IDS.EMBEDDING]: MAIN };
        await embedNote(makePlugin({ cloudServiceType: 'gemini', embeddingProvider: 'openai' }, { ...copied, [STANDARD_SECRET_IDS.GOOGLE_AI]: 'FAKE-GEMINI' }));
        // An OpenAI key was copied into search; then search moved to Cohere.
        await embedNote(makePlugin({ cloudServiceType: 'claude', embeddingProvider: 'cohere', embeddingApiKey: MAIN, providerSettings: { openai: { apiKey: MAIN } } }));
        expect(h.requests).toEqual([]);
        await embedNote(makePlugin({ cloudServiceType: 'openai', embeddingProvider: 'openai' }, { ...copied, [STANDARD_SECRET_IDS.OPENAI]: 'FAKE-OPENAI' }));
        expect(h.requests.map((r) => r.headers?.Authorization)).toEqual(['Bearer FAKE-OPENAI']);
    });

    it('a main company changed during the key lookup does not hand its key over', async () => {
        const plugin = makePlugin({ cloudServiceType: 'openai', embeddingProvider: 'openai' }, { [STANDARD_SECRET_IDS.ANTHROPIC]: MAIN });
        const lookup = getEmbeddingApiKey(plugin);
        plugin.settings.cloudServiceType = 'claude';
        expect(await lookup).toBeNull();
    });
});

describe('what already worked still works', () => {
    it.each([
        ['the main AI is the search company (secret)', { cloudServiceType: 'openai' }, { [STANDARD_SECRET_IDS.OPENAI]: 'FAKE-OK' }],
        ['the main AI is the search company (plain)', { cloudServiceType: 'openai', cloudApiKey: 'FAKE-OK' }, {}],
        ['search has its own key (secret)', { cloudServiceType: 'claude', cloudApiKey: MAIN }, { [PLUGIN_SECRET_IDS.EMBEDDING]: 'FAKE-OK' }],
        ['search has its own key (plain)', { cloudServiceType: 'claude', cloudApiKey: MAIN, embeddingApiKey: 'FAKE-OK' }, {}],
        ['a key of the search company is stored', { cloudServiceType: 'claude', cloudApiKey: MAIN, providerSettings: { openai: { apiKey: 'FAKE-OK' } } }, {}],
        ['the main AI is a compatible service at the address of the search company (plain)', { cloudServiceType: 'openai-compatible', cloudEndpoint: 'https://api.openai.com/v1/chat/completions', cloudApiKey: 'FAKE-OK' }, {}],
        ['the main AI is a compatible service at the address of the search company (secret)', { cloudServiceType: 'openai-compatible', cloudEndpoint: 'https://api.openai.com/v1/chat/completions' }, { [STANDARD_SECRET_IDS.OPENAI_COMPATIBLE]: 'FAKE-OK' }],
        ['a compatible service at the address of the search company shares its key', { cloudServiceType: 'openai-compatible', cloudEndpoint: 'https://api.openai.com/v1/chat/completions', cloudApiKey: 'FAKE-OK', embeddingApiKey: 'FAKE-OK' }, {}],
    ] as Array<[string, Partial<AIOrganiserSettings>, Record<string, string>]>)('%s', async (_name, settings, secrets) => {
        await embedNote(makePlugin({ embeddingProvider: 'openai', ...settings }, secrets));
        expect(h.requests.map((r) => [r.url, r.headers?.Authorization])).toEqual([['https://api.openai.com/v1/embeddings', 'Bearer FAKE-OK']]);
        expect(h.notices).toEqual([]);
    });

    it('company Azure uses its own key and address', async () => {
        await embedNote(makePlugin({ cloudServiceType: 'azure-claude', embeddingProvider: 'openai', cloudApiKey: MAIN, azureOpenAIEndpoint: 'https://example.openai.azure.com' },
            { [PLUGIN_SECRET_IDS.AZURE_AI_FOUNDRY]: 'FAKE-AZURE' }));
        expect(h.requests).toHaveLength(1);
        expect(new URL(h.requests[0].url).host).toBe('example.openai.azure.com');
        expect(h.requests[0].headers?.['api-key']).toBe('FAKE-AZURE');
        expect(sentAnywhere()).not.toContain(MAIN);
    });

    it('company Azure without an Azure key sends nothing, also not a copy of a personal key; a search key of its own still works', async () => {
        const azure = { cloudServiceType: 'azure-claude', embeddingProvider: 'openai', azureOpenAIEndpoint: 'https://example.openai.azure.com' } as const;
        await embedNote(makePlugin({ ...azure }, { [STANDARD_SECRET_IDS.OPENAI]: 'FAKE-PERSONAL' }));
        await embedNote(makePlugin({ ...azure, embeddingApiKey: 'FAKE-PERSONAL' }, { [STANDARD_SECRET_IDS.OPENAI]: 'FAKE-PERSONAL' }));
        expect(h.requests).toEqual([]);
        await embedNote(makePlugin({ ...azure, embeddingApiKey: 'FAKE-AZURE' }));
        expect(h.requests.map((r) => r.headers?.['api-key'])).toEqual(['FAKE-AZURE']);
    });

    it('Ollama needs no key and is asked at its own address, not under the chat address', async () => {
        await embedNote(makePlugin({ cloudServiceType: 'claude', cloudApiKey: MAIN, embeddingProvider: 'ollama', embeddingModel: 'nomic-embed-text' }));
        expect(h.requests.map((r) => r.url)).toEqual(['http://localhost:11434/api/embeddings']);
        expect(sentAnywhere()).not.toContain(MAIN);
    });

    it('built-in search on this computer needs no key', async () => {
        const plugin = makePlugin({ cloudServiceType: 'claude', cloudApiKey: MAIN, embeddingProvider: 'local-onnx', embeddingModel: 'Xenova/all-MiniLM-L6-v2', enableLocalOnnxEmbeddings: true });
        const { service } = await createEmbeddingServiceFromSettings(plugin.settings, '');
        expect(service).not.toBeNull();
        expect(h.requests).toEqual([]);
    });
});

describe('without a usable key the person is told once', () => {
    const affected = (): AIOrganiserPlugin => makePlugin({ cloudServiceType: 'claude', embeddingProvider: 'openai' }, { [STANDARD_SECRET_IDS.ANTHROPIC]: MAIN });

    it('a changed search setting shows one message that says what to do; starting and unrelated saves show none', async () => {
        const plugin = affected();
        await (plugin as unknown as Inner).initializeEmbeddingService(false, false); // plugin start
        await (plugin as unknown as Inner).applyEmbeddingSettings(false);            // an unrelated save
        await (plugin as unknown as Inner).applyEmbeddingSettings(false);
        expect(h.notices).toEqual([]);
        await (plugin as unknown as Inner).applyEmbeddingSettings(true);
        expect(h.notices).toHaveLength(1);
        expect(h.notices[0]).toContain(en.guidance['search-key-missing'].nextStep);
    });

    it('losing the key by a change of main AI keeps the stored index', async () => {
        const plugin = makePlugin({ cloudServiceType: 'openai', cloudApiKey: 'FAKE-OK', embeddingProvider: 'openai' });
        await (plugin as unknown as Inner).initializeEmbeddingService(false, false);
        const updateEmbeddingService = vi.fn(async (_service: unknown, _clear: boolean) => undefined);
        plugin.vectorStoreService = { updateEmbeddingService } as never;
        plugin.settings.cloudServiceType = 'claude';
        plugin.settings.cloudApiKey = MAIN;
        await (plugin as unknown as Inner).applyEmbeddingSettings(false);
        expect(updateEmbeddingService.mock.calls).toEqual([[null, false]]);
        expect(h.notices).toHaveLength(1);
        await (plugin as unknown as Inner).applyEmbeddingSettings(false);
        expect(h.notices).toHaveLength(1);
    });

    it('the search windows show the same advice, and keep their own text for other causes', async () => {
        const said = async (plugin: AIOrganiserPlugin): Promise<string> => {
            await (plugin as unknown as Inner).initializeEmbeddingService(false, false);
            return embeddingUnavailableText(plugin, 'other');
        };
        expect(await said(affected())).toBe(`${en.guidance['search-key-missing'].message} ${en.guidance['search-key-missing'].nextStep}`);
        expect(await said(makePlugin({ embeddingProvider: 'local-onnx' }))).toBe('other');
        expect(await said(makePlugin({ cloudServiceType: 'azure-openai', embeddingProvider: 'openai' }))).toBe('other');
        expect(await said(makePlugin({ embeddingProvider: 'unknown' as never, embeddingApiKey: 'FAKE-OK' }))).toBe('other');
        // A key added later ends the advice.
        const plugin = affected();
        await said(plugin);
        plugin.settings.embeddingApiKey = 'FAKE-OK';
        expect(await said(plugin)).toBe('other');
    });
});

describe('the same rule elsewhere: a plain-text main key stays with its company', () => {
    const plainClaude = { cloudServiceType: 'claude', cloudApiKey: MAIN } as const;

    it('transcription, flashcards and Quick peek', async () => {
        const plugin = makePlugin({ ...plainClaude, audioTranscriptionProvider: 'openai', flashcardProvider: 'openai', quickPeekProvider: 'gemini' });
        expect(await getAudioTranscriptionApiKey(plugin)).toBeNull();
        expect(await getFlashcardProviderConfig(plugin)).toBeNull();
        expect(await getQuickPeekProviderConfig(plugin)).toBeNull();
    });

    it('the phone fallback', async () => {
        const plugin = makePlugin(plainClaude) as unknown as Inner;
        expect(await plugin.getProviderApiKey('openai')).toBe('');
        expect(await plugin.getProviderApiKey('claude')).toBe(MAIN);
    });

    it('the main AI: a provider changed during the key lookup does not get its key sent to the old one', async () => {
        const plugin = makePlugin({ cloudServiceType: 'claude', cloudApiKey: '' });
        let answer: (k: null) => void = () => undefined;
        vi.spyOn(plugin.secretStorageService, 'getProviderKey').mockImplementationOnce(() => new Promise((r) => { answer = r; }));
        const run = (plugin as unknown as Inner).initializeLLMService();
        await vi.waitFor(() => expect(plugin.secretStorageService.getProviderKey).toHaveBeenCalled());
        plugin.settings.cloudServiceType = 'openai';
        plugin.settings.cloudApiKey = MAIN;
        answer(null);
        await run;
        const adapter = (plugin.llmService as unknown as { adapter: { config: { apiKey: string } } }).adapter;
        expect(adapter.config.apiKey).toBe('');
    });

    it('the same company still gets its key', async () => {
        const plugin = makePlugin({ cloudServiceType: 'openai', cloudApiKey: 'FAKE-OK', audioTranscriptionProvider: 'openai', flashcardProvider: 'openai' });
        expect((await getAudioTranscriptionApiKey(plugin))?.key).toBe('FAKE-OK');
        expect((await getFlashcardProviderConfig(plugin))?.apiKey).toBe('FAKE-OK');
    });
});

describe('the company of the search key is remembered', () => {
    const SEARCH = PLUGIN_SECRET_IDS.EMBEDDING;
    const keyOf = async (plugin: AIOrganiserPlugin): Promise<string | null> => getEmbeddingApiKey(plugin);

    it('a copied key whose original is gone is not used: known by its form, or by what was seen while the original was there', async () => {
        await embedNote(makePlugin({ cloudServiceType: 'gemini', embeddingProvider: 'openai' }, { [SEARCH]: 'sk-ant-FAKE' }));
        await embedNote(makePlugin({ cloudServiceType: 'gemini', embeddingProvider: 'openai', embeddingApiKey: 'sk-ant-FAKE' }));
        const plugin = makePlugin({ cloudServiceType: 'claude', embeddingProvider: 'openai' }, { [STANDARD_SECRET_IDS.ANTHROPIC]: MAIN, [SEARCH]: MAIN });
        await labelSearchKey(plugin);
        await plugin.secretStorageService.removeSecret(STANDARD_SECRET_IDS.ANTHROPIC);
        await embedNote(plugin);
        expect(h.requests).toEqual([]);
        // It is kept, not deleted.
        expect(await plugin.secretStorageService.getSecret(SEARCH)).toBe(MAIN);
    });

    it('a key of one search company is not sent to the next one, and works again on the way back', async () => {
        const plugin = makePlugin({ cloudServiceType: 'claude', embeddingProvider: 'openai' }, { [SEARCH]: 'FAKE-OWN' });
        await labelSearchKey(plugin);
        plugin.settings.embeddingProvider = 'cohere';
        await embedNote(plugin);
        expect(h.requests).toEqual([]);
        await labelSearchKey(plugin); // the next start changes nothing
        plugin.settings.embeddingProvider = 'openai';
        expect(await keyOf(plugin)).toBe('FAKE-OWN');
    });

    it('a key typed for the new company replaces it; one that an older version wrote counts as new', async () => {
        const plugin = makePlugin({ cloudServiceType: 'claude', embeddingProvider: 'openai' }, { [SEARCH]: 'FAKE-OWN' });
        await labelSearchKey(plugin);
        plugin.settings.embeddingProvider = 'cohere';
        await plugin.secretStorageService.setSecret(SEARCH, 'FAKE-COHERE');
        expect(await keyOf(plugin)).toBe('FAKE-COHERE');
        plugin.settings.embeddingProvider = 'voyage';
        await labelSearchKey(plugin, true);
        expect(await keyOf(plugin)).toBe('FAKE-COHERE');
        plugin.settings.embeddingProvider = 'cohere';
        expect(await keyOf(plugin)).toBeNull();
    });

    it('nothing is remembered while search does not use the key', async () => {
        for (const settings of [{ embeddingProvider: 'ollama' }, { embeddingProvider: 'local-onnx' }, { embeddingProvider: 'openai', cloudServiceType: 'azure-openai' }] as const) {
            const plugin = makePlugin(settings, { [SEARCH]: 'FAKE-OWN' });
            await labelSearchKey(plugin);
            plugin.settings.cloudServiceType = 'claude';
            plugin.settings.embeddingProvider = 'openai';
            expect(await keyOf(plugin)).toBe('FAKE-OWN');
        }
    });

    it('moving the keys out of the settings keeps the company', async () => {
        const plugin = makePlugin({ cloudServiceType: 'claude', cloudApiKey: MAIN, embeddingProvider: 'openai', embeddingApiKey: 'FAKE-OWN' });
        plugin.saveSettings = async () => undefined;
        await plugin.secretStorageService.migrateFromPlainText();
        expect(await keyOf(plugin)).toBe('FAKE-OWN');
        plugin.settings.embeddingProvider = 'gemini';
        expect(await keyOf(plugin)).toBeNull();
    });
});

describe('a key is kept back whichever way its company is known', () => {
    it('also when it is still in the settings, and when label and form disagree', async () => {
        const plugin = makePlugin({ cloudServiceType: 'claude', embeddingProvider: 'openai', embeddingApiKey: 'FAKE-OWN' }, { [PLUGIN_SECRET_IDS.EMBEDDING]: 'FAKE-OWN' });
        await labelSearchKey(plugin);
        plugin.settings.embeddingProvider = 'cohere';
        expect(await getEmbeddingApiKey(plugin)).toBeNull();
        expect(await keyMayGoTo('voyage', 'sk-ant-FAKE', await companyLabel('voyage', 'sk-ant-FAKE'))).toBe(false);
    });

    it('with Azure as the main AI, and where the settings say whether a key is there', async () => {
        const plugin = makePlugin({ cloudServiceType: 'claude', embeddingProvider: 'cohere', embeddingApiKey: 'FAKE-OWN' }, { [PLUGIN_SECRET_IDS.EMBEDDING]: 'FAKE-OWN' });
        await labelSearchKey(plugin);
        expect(await isByoConfigured(plugin, 'embedding')).toBe(true);
        plugin.settings.embeddingProvider = 'openai';
        expect(await isByoConfigured(plugin, 'embedding')).toBe(false);
        plugin.settings.cloudServiceType = 'azure-openai';
        expect(await getEmbeddingApiKey(plugin)).toBeNull();
    });

    it('a key whose company cannot be stored stays in the settings until it can', async () => {
        const plugin = makePlugin({ cloudServiceType: 'claude', embeddingProvider: 'openai', embeddingApiKey: 'FAKE-OWN' });
        plugin.saveSettings = async () => undefined;
        const set = plugin.secretStorageService.setSecret.bind(plugin.secretStorageService);
        plugin.secretStorageService.setSecret = async (id, value) => { if (id === PLUGIN_SECRET_IDS.EMBEDDING_COMPANY) throw new Error('no'); await set(id, value); };
        await plugin.secretStorageService.migrateFromPlainText();
        expect(plugin.settings.embeddingApiKey).toBe('FAKE-OWN');
        plugin.secretStorageService.setSecret = set;
        await plugin.secretStorageService.migrateFromPlainText();
        expect(plugin.settings.embeddingApiKey).toBe('');
        plugin.settings.embeddingProvider = 'cohere';
        expect(await getEmbeddingApiKey(plugin)).toBeNull();
    });
});

describe('with Azure as the main AI, a personal key in the main key field is never an Azure key', () => {
    const azure = { cloudServiceType: 'azure-openai', cloudApiKey: 'FAKE-PERSONAL', embeddingProvider: 'openai', azureOpenAIEndpoint: 'https://example.openai.azure.com' } as const;

    it('search, the settings check and the key lookups', async () => {
        const plugin = makePlugin({ ...azure });
        await embedNote(plugin);
        await embedNote(makePlugin({ ...azure, embeddingApiKey: 'FAKE-PERSONAL' }));
        await embedNote(makePlugin({ ...azure, cloudApiKey: '', embeddingApiKey: 'sk-proj-FAKE' }));
        expect(h.requests).toEqual([]);
        expect(await checkMainProviderConfigured(plugin)).toContain('No API key');
        expect(resolvePlainTextKey(plugin.settings, 'azure-openai')).toBeNull();
        expect(await getFlashcardProviderConfig(makePlugin({ ...azure, flashcardProvider: 'azure-openai' as never }))).toBeNull();
        expect(await checkMainProviderConfigured(makePlugin({ ...azure }, { [PLUGIN_SECRET_IDS.AZURE_AI_FOUNDRY]: 'FAKE-AZURE' }))).toBeNull();
        expect(await checkMainProviderConfigured(makePlugin({ ...azure, azureApiKey: 'FAKE-AZURE' }))).toBeNull();
    });

    it('moving the keys out of the settings leaves it where it is', async () => {
        const plugin = makePlugin({ ...azure });
        plugin.saveSettings = async () => undefined;
        await plugin.secretStorageService.migrateFromPlainText();
        expect(await plugin.secretStorageService.getSecret(PLUGIN_SECRET_IDS.AZURE_OPENAI)).toBeNull();
        expect(plugin.settings.cloudApiKey).toBe('FAKE-PERSONAL');
    });
});
