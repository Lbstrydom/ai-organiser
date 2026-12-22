/**
 * What an Azure user gets, recorded before the direct-Claude lists moved to the
 * 5.6 models. Azure follows its own catalog and deployments, never the direct
 * registry: a change to the direct lists must leave this snapshot alone.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('obsidian', async () => {
    const mod = await import('./mocks/obsidian');
    return { ...mod, requestUrl: vi.fn() };
});

const liveCache = vi.hoisted(() => ({ claude: null as null | { id: string }[] }));
vi.mock('../src/services/adapters/dynamicModelService', async (original) => ({
    ...await original<typeof import('../src/services/adapters/dynamicModelService')>(),
    getCachedModels: (provider: string) => provider === 'claude' ? liveCache.claude : null,
}));

import { requestUrl, App } from 'obsidian';
import { CloudLLMService, computeAvailableModelIds } from '../src/services/cloudService';
import { ClaudeWebSearchAdapter } from '../src/services/research/adapters/claudeWebSearchAdapter';
import { disposeAzurePacers } from '../src/services/azure/azureRequestPacer';
import { PROVIDER_DEFAULT_MODEL } from '../src/services/adapters/providerRegistry';
import * as azureDefaults from '../src/core/azureDefaults';
import { getAzureClaudeModels, getAzureModelPresets, getCapabilities, resolveDepthModel } from '../src/core/modelCatalog';
import { DEFAULT_AZURE_DEPLOYMENT_RPM, DEFAULT_SETTINGS } from '../src/core/settings';
import { claudeMinCacheableTokens, claudeThinkingAlwaysOn } from '../src/services/adapters/modelCapabilities';

const mockRequestUrl = requestUrl as unknown as ReturnType<typeof vi.fn>;
const BASE = 'https://r.services.ai.azure.com';
const STABLE = 'Stable instructions. '.repeat(600);

beforeEach(() => {
    vi.clearAllMocks();
    disposeAzurePacers();
    liveCache.claude = null;
    mockRequestUrl.mockResolvedValue({ status: 200, headers: {}, text: '', json: { content: [{ type: 'text', text: 'ok' }] } });
});

const sent = () => mockRequestUrl.mock.calls[0][0] as { url: string; headers: unknown; body: string };

describe('Azure is untouched by the direct-Claude model lists', () => {
    it('defaults, model lists, deployments and pacing', () => {
        const ids = getAzureClaudeModels().map(m => m.id);
        expect({
            azureDefaults: { ...azureDefaults },
            providerDefaults: [PROVIDER_DEFAULT_MODEL['azure-claude'], PROVIDER_DEFAULT_MODEL['azure-openai']],
            claudeModels: getAzureClaudeModels(),
            presets: (['chat', 'embedding', 'claude'] as const).map(k => getAzureModelPresets(k)),
            capabilities: ids.map(id => [id, getCapabilities(id), claudeMinCacheableTokens(id), claudeThinkingAlwaysOn(id)]),
            depth: [
                resolveDepthModel({ adapterType: 'azure-claude', tier: 'quality', availableIds: [] }),
                resolveDepthModel({ adapterType: 'azure-claude', tier: 'quality', availableIds: ids }),
            ],
            pool: computeAvailableModelIds('azure-claude'),
            rpm: DEFAULT_AZURE_DEPLOYMENT_RPM,
            settings: Object.fromEntries(Object.entries(DEFAULT_SETTINGS).filter(([k]) => k.startsWith('azure'))),
        }).toMatchSnapshot();
    });

    it('text requests for every catalog model', async () => {
        const out: Record<string, string> = {};
        for (const modelName of getAzureClaudeModels().map(m => m.id)) {
            for (const thinkingMode of ['standard', 'adaptive'] as const) {
                mockRequestUrl.mockClear();
                const service = new CloudLLMService({
                    type: 'azure-claude', endpoint: `${BASE}/anthropic/v1/messages`,
                    apiKey: 'k', modelName, language: 'en', thinkingMode,
                }, {} as App);
                await service.summarizeText('hello', { stablePrefix: STABLE });
                out[`${modelName} ${thinkingMode}`] = sent().body;
            }
        }
        expect(out).toMatchSnapshot();
    });

    // The web-search surface is the one Azure path that reads a `latest-*` name.
    it.each([undefined, 'latest-sonnet', 'latest-opus', 'latest-haiku', 'team-sonnet'])(
        'web search request, model %s', async (model) => {
            const adapter = new ClaudeWebSearchAdapter(async () => 'k', { model, azureEndpointBase: BASE });
            await adapter.searchAndSynthesize('question');
            const { url, headers, body } = sent();
            expect({ url, headers, body }).toMatchSnapshot();
        });

    it.each(['latest-sonnet', 'latest-opus'])(
        'a refreshed direct-Claude list does not reach Azure web search, model %s', async (model) => {
            const send = async () => {
                mockRequestUrl.mockClear();
                const adapter = new ClaudeWebSearchAdapter(async () => 'k', { model, azureEndpointBase: BASE });
                await adapter.searchAndSynthesize('question');
                return sent().body;
            };
            const before = await send();
            liveCache.claude = [{ id: 'claude-opus-5-6' }, { id: 'claude-sonnet-5-6' }];
            expect(await send()).toBe(before);
        });
});
