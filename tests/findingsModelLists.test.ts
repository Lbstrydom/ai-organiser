// @vitest-environment happy-dom
/**
 * The specialist PDF model list comes from the model registry, and the Azure
 * catalog can describe a Claude Haiku deployment.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'),
    ...(await import('./helpers/settingsHarness')).settingsObsidianOverrides(),
    requestUrl: vi.fn(),
}));

import { SpecialistProvidersSettingsSection } from '../src/ui/settings/SpecialistProvidersSettingsSection';
import { getProviderModels } from '../src/services/adapters/modelRegistry';
import { getAzureClaudeModels, getAzureModelPresets, getCapabilities, resolveDepthModel } from '../src/core/modelCatalog';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { setupSettingsDom, flushRender, recordedSettings } from './helpers/settingsHarness';

beforeAll(setupSettingsDom);
beforeEach(() => { recordedSettings.length = 0; });

async function pdfDropdown(pdfProvider: 'claude' | 'gemini', pdfModel = '') {
    const settings = { ...structuredClone(DEFAULT_SETTINGS), cloudServiceType: 'openai', pdfProvider, pdfModel };
    const plugin = {
        settings, t: en, saveSettings: vi.fn(async () => {}),
        secretStorageService: { isAvailable: () => false, hasSecret: async () => false, getSecret: async () => null, getProviderKey: async () => null },
    };
    new SpecialistProvidersSettingsSection(plugin as never, document.createElement('div'), { display: vi.fn() } as never).display();
    await flushRender();
    const row = recordedSettings.find(r => r.name === (en.settings.pdf?.model || 'Model') && r.controls.some(c => c.options?.[0]?.[0] === ''));
    if (!row) throw new Error('no PDF model dropdown');
    return { plugin, dropdown: row.controls.find(c => c.kind === 'dropdown')! };
}

describe('specialist PDF model list', () => {
    for (const provider of ['claude', 'gemini'] as const) {
        it(`offers the default and the registry's ${provider} models`, async () => {
            const { dropdown } = await pdfDropdown(provider);
            expect(dropdown.options!.map(o => o[0])).toEqual(['', ...Object.keys(getProviderModels(provider))]);
        });
    }

    it('keeps a stored model the registry no longer lists, unchanged', async () => {
        const stored = 'claude-tenant-pinned';
        expect(Object.keys(getProviderModels('claude'))).not.toContain(stored);
        const { plugin, dropdown } = await pdfDropdown('claude', stored);
        expect(dropdown.options!.map(o => o[0])).toContain(stored);
        expect(dropdown.value).toBe(stored);
        expect(plugin.settings.pdfModel).toBe(stored);
        expect(plugin.saveSettings).not.toHaveBeenCalled();
    });
});

describe('Azure Claude Haiku', () => {
    it('is offered as a current deployment preset and describes older Haiku too', () => {
        expect(getAzureModelPresets('claude').map(p => p.id)).toContain('claude-haiku-5-5');
        expect(getAzureClaudeModels().map(p => p.id)).toEqual(expect.arrayContaining(['claude-haiku-5-5', 'claude-haiku-4-5']));
    });

    it('lists Sonnet, then Opus, then Haiku within a version', () => {
        expect(getAzureModelPresets('claude').map(p => p.id).filter(id => id.endsWith('5-5')))
            .toEqual(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5']);
    });

    it('has its own limits and is never picked for the deeper tier', () => {
        expect(getCapabilities('claude-haiku-5-5').maxContextK).toBe(200);
        expect(resolveDepthModel({ adapterType: 'azure-claude', tier: 'quality', availableIds: ['claude-haiku-5-5'] })).toBe('');
    });
});
