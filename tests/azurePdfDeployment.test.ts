// @vitest-environment happy-dom
/**
 * In Azure mode a person can choose which Claude deployment reads PDFs. Unset, nothing changes.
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
import { SpecialistProvidersSettingsSection } from '../src/ui/settings/SpecialistProvidersSettingsSection';
import { buildAzureConfigExport, applyAzureConfigImport } from '../src/services/azure/azureConfigTransfer';
import { getAzureModelPresets } from '../src/core/modelCatalog';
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

describe('unset: PDFs go where they went before', () => {
    it('is the default', () => {
        expect(DEFAULT_SETTINGS.azurePdfDeployment).toBe('');
    });

    it('sends the Claude deployment through the main service', async () => {
        const { plugin, mainSend } = make();
        expect(await getPdfProviderConfig(plugin as never))
            .toMatchObject({ model: 'team-sonnet', capabilityModel: 'claude-opus-5-5' });
        await translatePdfWithLLM(plugin as never, pdf, 'p');
        expect(mainSend).toHaveBeenCalledTimes(1);
        expect(built).toHaveLength(0);
    });

    it('treats the Claude deployment chosen by name as the main one', async () => {
        const { plugin, mainSend } = make({ azurePdfDeployment: 'team-sonnet' });
        await translatePdfWithLLM(plugin as never, pdf, 'p');
        expect(mainSend).toHaveBeenCalledTimes(1);
    });

    it('is ignored outside Azure', async () => {
        const { plugin } = make({
            cloudServiceType: 'claude', cloudModel: 'claude-main', cloudApiKey: 'k', azurePdfDeployment: 'team-haiku',
        });
        expect(await getPdfProviderConfig(plugin as never)).toMatchObject({ provider: 'claude', model: 'claude-main' });
    });
});

describe('a chosen PDF deployment', () => {
    it('is what the request carries, without the main deployment\'s model description', async () => {
        const { plugin } = make({ azurePdfDeployment: 'team-haiku' });
        const config = await getPdfProviderConfig(plugin as never);
        expect(config).toMatchObject({ provider: 'azure-claude', model: 'team-haiku' });
        expect(config!.capabilityModel).toBeUndefined();
    });

    for (const main of ['azure-claude', 'azure-openai'] as const) {
        it(`answers on its own service, not the main one (${main} as main)`, async () => {
            const { plugin, mainSend } = make({ cloudServiceType: main, azurePdfDeployment: 'team-haiku' });
            await translatePdfWithLLM(plugin as never, pdf, 'p');
            expect(mainSend).not.toHaveBeenCalled();
            expect(built).toEqual([expect.objectContaining({ type: 'azure-claude', modelName: 'team-haiku' })]);
        });
    }

    for (const [gateway, header] of [[true, 'api-key'], [false, 'bearer']] as const) {
        it(`authenticates like the main Claude requests (gateway ${gateway})`, async () => {
            const { plugin } = make({ azurePdfDeployment: 'team-haiku', azureClaudeViaOpenAIGateway: gateway });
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

    it('travels with the shared Azure setup, blank included', () => {
        const source = make({ azurePdfDeployment: 'team-haiku' }).settings;
        const target = make({ azurePdfDeployment: 'old' }).settings;
        applyAzureConfigImport(target, JSON.parse(JSON.stringify(buildAzureConfigExport(source))));
        expect(target.azurePdfDeployment).toBe('team-haiku');
        applyAzureConfigImport(target, JSON.parse(JSON.stringify(buildAzureConfigExport(make().settings))));
        expect(target.azurePdfDeployment).toBe('');
    });
});

describe('the Azure PDF deployment picker', () => {
    async function render(overrides: Partial<AIOrganiserSettings> = {}) {
        const { plugin } = make(overrides);
        new SpecialistProvidersSettingsSection(plugin as never, document.createElement('div'), { display: vi.fn() } as never).display();
        await flushRender();
        const row = recordedSettings.find(r => r.name === en.settings.llm.azure.pdfDeployment);
        if (!row) throw new Error('no PDF deployment row');
        return { plugin, dropdown: row.controls.find(c => c.kind === 'dropdown')!, text: row.controls.find(c => c.kind === 'text')! };
    }

    it('offers the Claude deployment, the catalog presets and a typed name', async () => {
        const { plugin, dropdown } = await render();
        expect(dropdown.options!.map(o => o[0])).toEqual(['', ...getAzureModelPresets('claude').map(p => p.id), '__custom__']);
        expect(dropdown.options![0][1]).toContain('team-sonnet');
        expect(dropdown.value).toBe('');
        expect(plugin.saveSettings).not.toHaveBeenCalled();
    });

    it('stores the choice, and clears it again', async () => {
        const { plugin, dropdown, text } = await render();
        dropdown.change!('claude-haiku-5-5');
        expect(plugin.settings.azurePdfDeployment).toBe('claude-haiku-5-5');
        dropdown.change!('__custom__');
        text.change!(' team-haiku ');
        expect(plugin.settings.azurePdfDeployment).toBe('team-haiku');
        dropdown.change!('');
        expect(plugin.settings.azurePdfDeployment).toBe('');
        expect(plugin.settings.cloudModel).toBe('team-sonnet');
    });

    it('keeps a stored name that is not a preset', async () => {
        const { dropdown } = await render({ azurePdfDeployment: 'team-haiku' });
        expect(dropdown.value).toBe('team-haiku');
        expect(dropdown.options!.map(o => o[0])).toContain('team-haiku');
    });
});
