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
