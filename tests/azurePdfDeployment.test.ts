// @vitest-environment happy-dom
/**
 * In Azure mode the Claude deployment of the texts reads PDFs, also while GPT is the main AI.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'),
    ...(await import('./helpers/settingsHarness')).settingsObsidianOverrides(),
    requestUrl: vi.fn(),
}));

const { built, tempSend } = vi.hoisted(() => ({
    built: [] as Array<Record<string, unknown>>,
    tempSend: vi.fn(async () => ({ success: true, content: 'from the temporary service' })),
}));
vi.mock('../src/services/cloudService', () => ({
    CloudLLMService: class {
        constructor(config: Record<string, unknown>) { built.push(config); }
        sendMultimodal = tempSend;
        dispose = async () => {};
    },
}));

import { getPdfProviderConfig, translatePdfWithLLM } from '../src/services/pdfTranslationService';
import { ContentExtractionService } from '../src/services/contentExtractionService';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { setupSettingsDom, flushRender, recordedSettings } from './helpers/settingsHarness';

beforeAll(setupSettingsDom);
beforeEach(() => { recordedSettings.length = 0; built.length = 0; tempSend.mockClear(); });

function make(overrides: Partial<AIOrganiserSettings> = {}) {
    const settings: AIOrganiserSettings = {
        ...structuredClone(DEFAULT_SETTINGS),
        serviceType: 'cloud', cloudServiceType: 'azure-claude', cloudModel: 'team-sonnet', azureClaudeModel: 'claude-opus-5-5',
        azureAIEndpoint: 'https://r.services.ai.azure.com', azureOpenAIEndpoint: 'https://r.openai.azure.com', azureApiKey: 'k',
        ...overrides,
    };
    const mainSend = vi.fn(async () => ({ success: true, content: 'from the main service' }));
    const plugin = {
        settings, t: en, saveSettings: vi.fn(async () => {}),
        llmService: { sendMultimodal: mainSend },
        secretStorageService: {
            isAvailable: () => false, hasSecret: async () => false, getSecret: async () => null,
            getProviderKey: async () => null, resolveApiKey: async () => 'k',
        },
    };
    return { plugin, settings, mainSend };
}
const pdf = { base64Data: 'AA==' } as never;

describe('Claude as the main AI', () => {
    it('sends the Claude deployment through the main service', async () => {
        const { plugin, mainSend } = make();
        expect(await getPdfProviderConfig(plugin as never))
            .toMatchObject({ model: 'team-sonnet', capabilityModel: 'claude-opus-5-5' });
        await translatePdfWithLLM(plugin as never, pdf, 'p');
        expect(mainSend).toHaveBeenCalledTimes(1);
        expect(built).toHaveLength(0);
    });
});

describe('GPT as the main AI', () => {
    const gpt = { cloudServiceType: 'azure-openai', cloudModel: 'team-gpt', taskModels: { ...DEFAULT_SETTINGS.taskModels, chat: 'team-haiku' } } as const;

    it('answers on a service of its own, with the name of the Claude deployment', async () => {
        const { plugin, mainSend } = make({ ...gpt });
        await translatePdfWithLLM(plugin as never, pdf, 'p');
        expect(mainSend).not.toHaveBeenCalled();
        expect(built).toEqual([expect.objectContaining({ type: 'azure-claude', modelName: 'team-haiku' })]);
    });

    for (const [gateway, header] of [[true, 'api-key'], [false, 'bearer']] as const) {
        it(`authenticates like the main Claude requests (gateway ${gateway})`, async () => {
            const { plugin } = make({ ...gpt, azureClaudeViaOpenAIGateway: gateway });
            await translatePdfWithLLM(plugin as never, pdf, 'p');
            expect(built[0].azureClaudeAuthHeader).toBe(header);
        });
    }

    it('keeps that authentication when sources are integrated', async () => {
        const reader = { readPdfAsBase64: async () => ({ success: true, content: { base64Data: 'AA==' } }) };
        const service = new ContentExtractionService(
            { vault: { getAbstractFileByPath: () => null } } as never, reader as never, {} as never);
        service.setPdfExtractionConfig({
            provider: 'azure-claude', apiKey: 'k', model: 'team-haiku', endpoint: 'https://e', azureClaudeAuthHeader: 'api-key',
        });
        await (service as unknown as { extractPdfWithMultimodal(item: unknown): Promise<unknown> })
            .extractPdfWithMultimodal({ url: 'a.pdf', displayName: 'a', isExternal: false, resolvedFile: {} });
        expect(built).toEqual([expect.objectContaining({ modelName: 'team-haiku', azureClaudeAuthHeader: 'api-key' })]);
    });
});
