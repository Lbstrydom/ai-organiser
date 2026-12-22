/**
 * Claude 5.6 on Azure is offered, never assumed: many tenants have no 5.6
 * deployment, and Opus 5.6 keeps prompts for 30 days. A person chooses it; no
 * default, `latest-*` name or speed setting reaches it on its own.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('obsidian', async () => {
    const mod = await import('./mocks/obsidian');
    return { ...mod, requestUrl: vi.fn() };
});

import { requestUrl } from 'obsidian';
import { ClaudeWebSearchAdapter } from '../src/services/research/adapters/claudeWebSearchAdapter';
import { disposeAzurePacers } from '../src/services/azure/azureRequestPacer';
import { AZURE_DEFAULT_CLAUDE_HEAVY_MODEL, AZURE_DEFAULT_CLAUDE_MODEL } from '../src/core/azureDefaults';
import { getAzureClaudeModels, getAzureModelPresets, getCapabilities, resolveDepthModel } from '../src/core/modelCatalog';
import { DEFAULT_AZURE_DEPLOYMENT_RPM, DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';

const mockRequestUrl = requestUrl as unknown as ReturnType<typeof vi.fn>;
const NEW = ['claude-sonnet-5-6', 'claude-opus-5-6'];

beforeEach(() => {
    vi.clearAllMocks();
    disposeAzurePacers();
    mockRequestUrl.mockResolvedValue({ status: 200, headers: {}, text: '', json: { content: [{ type: 'text', text: 'ok' }] } });
});

describe('Claude 5.6 is offered', () => {
    it('is in the deployment and model lists with its capabilities', () => {
        for (const id of NEW) {
            expect(getAzureModelPresets('claude').map(m => m.id)).toContain(id);
            expect(getAzureClaudeModels().map(m => m.id)).toContain(id);
            expect(getCapabilities(id).maxContextK).toBe(1024);
        }
    });

    it('says in its name that Opus 5.6 keeps data', () => {
        expect(getAzureClaudeModels().find(m => m.id === 'claude-opus-5-6')?.name).toContain('at least 30 days');
    });

    it('is paced at its own rate', () => {
        for (const id of NEW) expect(DEFAULT_AZURE_DEPLOYMENT_RPM[id]).toBe(250);
    });
});

describe('Claude 5.6 is never assumed', () => {
    it('is no default', () => {
        expect([AZURE_DEFAULT_CLAUDE_MODEL, AZURE_DEFAULT_CLAUDE_HEAVY_MODEL]).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5']);
        expect(Object.values(DEFAULT_SETTINGS.taskModels ?? {}).filter(m => NEW.includes(m as string))).toEqual([]);
    });

    it.each([[[] as string[]], [NEW.concat('claude-opus-5-5')]])('the quality speed stays on Opus 5.5 (deployments %j)', (availableIds) => {
        expect(resolveDepthModel({ adapterType: 'azure-claude', tier: 'quality', availableIds })).toBe('claude-opus-5-5');
    });

    it('the quality speed leaves a chosen Opus 5.6 main model alone', () => {
        expect(resolveDepthModel({ adapterType: 'azure-claude', tier: 'quality', availableIds: [], mainModel: 'claude-opus-5-6' })).toBe('');
    });

    it.each([['latest-sonnet', 'claude-sonnet-5-5'], ['latest-opus', 'claude-opus-5-5']])('Azure web search reads %s as %s', async (model, expected) => {
        const adapter = new ClaudeWebSearchAdapter(async () => 'k', { model, azureEndpointBase: 'https://r.services.ai.azure.com' });
        await adapter.searchAndSynthesize('question');
        expect(JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body).model).toBe(expected);
    });
});

describe('the pacing rows reach a saved Azure setup', () => {
    const azure = {
        cloudServiceType: 'azure-claude', cloudModel: 'claude-sonnet-5-5', azureModelDefaultsV3: true,
        azureDeploymentRpmSeededV1: true, azureSpeechRpmSeedV1: true, azureDeploymentRpmSeedV2: true, azureDeploymentRpmSeedV3: true,
    };
    const run = (extra: Record<string, unknown>) => migrateOldSettings({ ...azure, ...extra })! as unknown as {
        cloudModel: string; azurePerDeploymentRpm: Record<string, number>; azureDeploymentRpmSeedV4: boolean;
    };

    it('adds them once and keeps the chosen model and tuned rows', () => {
        const r = run({ azurePerDeploymentRpm: { whisper: 3, ' claude-opus-5-6 ': 40 } });
        expect(r.cloudModel).toBe('claude-sonnet-5-5');
        expect(r.azurePerDeploymentRpm).toEqual({ whisper: 3, 'claude-opus-5-6': 40, 'claude-sonnet-5-6': 250 });
        expect(r.azureDeploymentRpmSeedV4).toBe(true);
    });

    it('leaves a cleared map empty and a deleted row deleted', () => {
        expect(run({ azurePerDeploymentRpm: {} }).azurePerDeploymentRpm).toEqual({});
        expect(run({ azurePerDeploymentRpm: { whisper: 3 }, azureDeploymentRpmSeedV4: true }).azurePerDeploymentRpm).toEqual({ whisper: 3 });
    });
});
