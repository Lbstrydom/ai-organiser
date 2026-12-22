/**
 * An opt-in model reaches the automatic paths only once the person has chosen that
 * exact model (main model or a task model). Nobody else's requests change.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('obsidian', async () => {
    const mod = await import('./mocks/obsidian');
    return { ...mod, requestUrl: vi.fn() };
});

import { requestUrl } from 'obsidian';
import { ClaudeWebSearchAdapter } from '../src/services/research/adapters/claudeWebSearchAdapter';
import { disposeAzurePacers } from '../src/services/azure/azureRequestPacer';
import { chosenAzureClaudeIds, resolveDepthModel } from '../src/core/modelCatalog';
import { resolveStoryboardModelOverride } from '../src/ui/chat/presentation/speedPillModel';
import { DEFAULT_SETTINGS } from '../src/core/settings';

const mockRequestUrl = requestUrl as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
    vi.clearAllMocks();
    disposeAzurePacers();
    mockRequestUrl.mockResolvedValue({ status: 200, headers: {}, text: '', json: { content: [{ type: 'text', text: 'ok' }] } });
});

const settings = (cloudModel: string, task: Partial<typeof DEFAULT_SETTINGS.taskModels> = {}, cloudServiceType = 'azure-claude') =>
    ({ cloudServiceType, cloudModel, taskModels: { ...DEFAULT_SETTINGS.taskModels, ...task } }) as Parameters<typeof chosenAzureClaudeIds>[0];

describe('what counts as chosen', () => {
    it('is nothing on the defaults', () => {
        expect(chosenAzureClaudeIds(settings('claude-sonnet-5-5'))).toEqual([]);
    });
    it('is the Azure Claude main model or a task model', () => {
        expect(chosenAzureClaudeIds(settings('claude-sonnet-5-6'))).toEqual(['claude-sonnet-5-6']);
        expect(chosenAzureClaudeIds(settings('gpt-6.2-sol', { research: 'claude-opus-5-6' }, 'azure-openai'))).toEqual(['claude-opus-5-6']);
    });
    it('is not the main model of a provider outside Azure', () => {
        expect(chosenAzureClaudeIds(settings('claude-sonnet-5-6', {}, 'claude'))).toEqual([]);
    });
});

async function searched(model: string, chosen: string[]) {
    mockRequestUrl.mockClear();
    const adapter = new ClaudeWebSearchAdapter(async () => 'k', { model, azureEndpointBase: 'https://r.services.ai.azure.com', azureChosenModels: chosen });
    await adapter.searchAndSynthesize('question');
    return (JSON.parse((mockRequestUrl.mock.calls[0][0] as { body: string }).body) as { model: string }).model;
}

describe('Azure web search', () => {
    it.each([
        ['latest-sonnet', [], 'claude-sonnet-5-5'],
        ['latest-sonnet', ['claude-sonnet-5-6'], 'claude-sonnet-5-6'],
        ['latest-sonnet', ['claude-opus-5-6'], 'claude-sonnet-5-5'],
        ['latest-opus', ['claude-opus-5-6'], 'claude-opus-5-6'],
        ['latest-opus', ['claude-sonnet-5-6'], 'claude-opus-5-5'],
    ])('%s with %j sends %s', async (model, chosen, expected) => {
        expect(await searched(model, chosen)).toBe(expected);
    });
});

describe('Quality speed', () => {
    const pick = (chosen: string[]) => resolveStoryboardModelOverride({
        roleOverride: '', isMainContext: true, isLocal: false, adapterType: 'azure-claude',
        speedTier: 'quality', mainModel: 'claude-sonnet-5-6', chosenModels: chosen,
    });

    it('uses Opus 5.6 only when Opus 5.6 itself was chosen', () => {
        expect(pick([])).toBe('claude-opus-5-5');
        expect(pick(['claude-sonnet-5-6'])).toBe('claude-opus-5-5');
        expect(pick(['claude-sonnet-5-6', 'claude-opus-5-6'])).toBe('claude-opus-5-6');
    });

    it('still keeps to the deployments it knows', () => {
        expect(resolveDepthModel({ adapterType: 'azure-claude', tier: 'quality', availableIds: ['claude-opus-5-5'], chosenModels: ['claude-opus-5-6'] })).toBe('claude-opus-5-5');
    });
});
