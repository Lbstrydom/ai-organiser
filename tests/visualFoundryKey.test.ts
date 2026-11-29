/**
 * The Foundry Models routes (`/models/*`) call the direct Foundry host, which
 * rejects an API-gateway key. The visual lane must send the Foundry key in every
 * Azure mode, Claude-via-gateway included, and fail closed without one.
 */
import { describe, it, expect } from 'vitest';
import { selectVisualBackend } from '../src/services/visualEmbedding/visualBackendResolver';
import { resolveAzureCapability } from '../src/services/azure/resolveAzureCapability';
import { isGuidanceCode } from '../src/core/friendlyErrors';
import { PLUGIN_SECRET_IDS } from '../src/core/secretIds';

const FOUNDRY = PLUGIN_SECRET_IDS.AZURE_AI_FOUNDRY;
const GATEWAY = PLUGIN_SECRET_IDS.AZURE_OPENAI;

interface MockOpts {
    cloudServiceType?: string;
    gateway?: boolean;
    secrets?: Record<string, string>;
    azureApiKey?: string;
    secretStorage?: boolean;
}

function makePlugin(o: MockOpts = {}): any {
    const secrets = o.secrets ?? {};
    return {
        settings: {
            cloudServiceType: o.cloudServiceType ?? 'azure-claude',
            cloudModel: 'claude-deployment',
            azureRoutingMode: 'model-based',
            azureAIEndpoint: 'https://res.services.ai.azure.com',
            azureOpenAIEndpoint: 'https://example-gateway.azure-api.net/foundry',
            azureClaudeViaOpenAIGateway: o.gateway ?? false,
            azureCapabilities: { 'visual-embeddings': { mode: 'azure', deployment: 'embed-v-4-0' } },
            azureApiVersionOverride: {},
            azureApiKey: o.azureApiKey ?? '',
            azureVisualImageProbe: null,
            visualEmbeddingDim: 1536,
            providerSettings: {},
        },
        secretStorageService: {
            isAvailable: () => o.secretStorage ?? true,
            getSecret: async (id: string) => secrets[id] ?? null,
            getProviderKey: async () => null,
            resolveApiKey: async (opts: { primaryId: string; plainTextFallback?: { primaryKey?: string } }) =>
                secrets[opts.primaryId] ?? (opts.plainTextFallback?.primaryKey || null),
        },
    };
}

const MODES = [
    { cloudServiceType: 'azure-claude', gateway: false },
    { cloudServiceType: 'azure-claude', gateway: true },
    { cloudServiceType: 'azure-openai', gateway: false },
    { cloudServiceType: 'azure-openai', gateway: true },
];

describe.each(MODES)('Foundry Models key — $cloudServiceType, gateway=$gateway', (mode) => {
    it('uses the Foundry key when a gateway key is also saved', async () => {
        const plugin = makePlugin({ ...mode, secrets: { [FOUNDRY]: 'foundry-key', [GATEWAY]: 'gateway-key' } });
        const r = await selectVisualBackend(plugin);
        expect(r.kind).toBe('probe-needed');
        if (r.kind === 'probe-needed') expect(r.cfg.apiKey).toBe('foundry-key');
    });

    it('with only a gateway key → azure-foundry-key-missing, even with a Cohere key saved', async () => {
        const plugin = makePlugin({
            ...mode,
            secrets: { [GATEWAY]: 'gateway-key', [PLUGIN_SECRET_IDS.COHERE_VISUAL]: 'cohere-key' },
        });
        const r = await selectVisualBackend(plugin);
        expect(r).toEqual({ kind: 'unavailable', reason: 'azure-foundry-key-missing' });
        expect(await resolveAzureCapability(plugin, 'visual-embeddings'))
            .toEqual({ kind: 'unavailable', reason: 'no-key' });
    });

    it('uses the plain-text Foundry key when secret storage is unavailable', async () => {
        const r = await selectVisualBackend(makePlugin({ ...mode, secretStorage: false, azureApiKey: 'plain-key' }));
        expect(r.kind).toBe('probe-needed');
        if (r.kind === 'probe-needed') expect(r.cfg.apiKey).toBe('plain-key');
    });
});

describe('Foundry Models key — guidance and other lanes', () => {
    it('the missing-key reason carries guidance', () => {
        expect(isGuidanceCode('azure-foundry-key-missing')).toBe(true);
    });

    it('gateway mode still sends the gateway key to the gateway-served Claude surface', async () => {
        const plugin = makePlugin({ gateway: true, secrets: { [FOUNDRY]: 'foundry-key', [GATEWAY]: 'gateway-key' } });
        const r = await resolveAzureCapability(plugin, 'websearch');
        expect(r.kind === 'azure' && r.key).toBe('gateway-key');
    });

    it('non-Azure main ignores both Azure keys', async () => {
        const r = await selectVisualBackend(makePlugin({
            cloudServiceType: 'claude',
            secrets: { [FOUNDRY]: 'foundry-key', [GATEWAY]: 'gateway-key', [PLUGIN_SECRET_IDS.COHERE_VISUAL]: 'cohere-key' },
        }));
        expect(r).toEqual({
            kind: 'ready',
            cfg: { backend: 'cohere-native', apiKey: 'cohere-key', modelId: 'embed-v4.0', dim: 1536 },
        });
    });
});
