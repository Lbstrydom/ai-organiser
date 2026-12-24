// @vitest-environment happy-dom
/**
 * Three settings problems a persona test found: overlapping redraws doubled every section, an Azure
 * provider chosen in the standard dropdown had nowhere to enter its details, and the specialist PDF
 * model followed the person to the other vendor.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'),
    ...(await import('./helpers/settingsHarness')).settingsObsidianOverrides(),
    requestUrl: vi.fn(),
}));

import { setupSettingsDom, makeSettingsPlugin, flushRender, recordedSettings } from './helpers/settingsHarness';
import { SETTINGS_FIXTURES } from './helpers/settingsFixtures';
import AIOrganiserPlugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { LLMSettingsSection } from '../src/ui/settings/LLMSettingsSection';
import { SpecialistProvidersSettingsSection } from '../src/ui/settings/SpecialistProvidersSettingsSection';
import { ResearchSettingsSection } from '../src/ui/settings/ResearchSettingsSection';
import { PLUGIN_SECRET_IDS } from '../src/core/secretIds';
import { AIOrganiserSettingTab } from '../src/ui/settings/AIOrganiserSettingTab';

const DEPS = { Plugin: AIOrganiserPlugin, defaults: DEFAULT_SETTINGS, t: en };

beforeAll(setupSettingsDom);
beforeEach(() => { recordedSettings.length = 0; });

describe('settings redraws', () => {
    /** The page is emptied first and filled across awaits, like the real render. */
    function tabWithSlowRender() {
        const tab = new AIOrganiserSettingTab({} as never, { settings: { featureFlags: {} }, t: en } as never);
        const page: string[] = [];
        const internals = tab as unknown as { displayAsync(): Promise<void> };
        let renders = 0;
        internals.displayAsync = async () => {
            renders++;
            page.length = 0;
            page.push('first');
            await new Promise(resolve => setTimeout(resolve, 0));
            page.push('second');
        };
        return { tab, page, renders: () => renders };
    }

    it('never fills the page twice when redraws overlap', async () => {
        const { tab, page, renders } = tabWithSlowRender();

        tab.display();
        tab.display();
        tab.display();
        await flushRender();

        expect(page).toEqual(['first', 'second']);
        // The running render finishes, then one more picks up everything asked for meanwhile.
        expect(renders()).toBe(2);
    });

    it('resolves render() only once the latest request is drawn, and draws again later', async () => {
        const { tab, page, renders } = tabWithSlowRender();

        tab.display();
        await tab.render();
        expect(renders()).toBe(2);
        expect(page).toEqual(['first', 'second']);

        await tab.render();
        expect(renders()).toBe(3);
    });
});

describe('Azure provider without Azure-first mode', () => {
    for (const name of ['azure model-based (Claude main)', 'azure deployment-based (OpenAI main)']) {
        it(`shows the connection and model fields and the provider choice: ${name}`, async () => {
            const { plugin } = await makeSettingsPlugin(DEPS, { ...structuredClone(SETTINGS_FIXTURES[name]), azureFirstMode: false });
            new LLMSettingsSection(plugin as never, document.createElement('div'), { display: vi.fn() } as never).display();
            await flushRender();

            const az = en.settings.llm.azure;
            const names = recordedSettings.map(r => r.name);
            expect(names).toEqual(expect.arrayContaining([
                az.firstMode, az.apiKey, az.aiEndpoint, az.openAIEndpoint, az.defaultModel, az.gptModel,
                en.settings.llm.cloudProvider,
            ]));
            expect(names.filter(n => n === en.settings.llm.cloudProvider)).toHaveLength(1);
            // The choice that Azure-first mode owns stays with that mode.
            expect(names).not.toContain(az.mainProviderChoice);
            expect(plugin.settings.azureFirstMode).toBe(false);
            expect(plugin.saveSettings).not.toHaveBeenCalled();
        });
    }

    it('leaves a local setup on the standard layout, whatever cloud provider is stored', async () => {
        const { plugin } = await makeSettingsPlugin(DEPS, { ...structuredClone(SETTINGS_FIXTURES['local ollama']), cloudServiceType: 'azure-claude' });
        new LLMSettingsSection(plugin as never, document.createElement('div'), { display: vi.fn() } as never).display();
        await flushRender();

        expect(recordedSettings.map(r => r.name)).not.toContain(en.settings.llm.azure.aiEndpoint);
    });
});

describe('specialist PDF provider', () => {
    async function providerDropdown(pdfProvider: 'claude' | 'gemini', pdfModel: string) {
        const settings = { ...structuredClone(DEFAULT_SETTINGS), cloudServiceType: 'openai', pdfProvider, pdfModel };
        const plugin = {
            settings, t: en, saveSettings: vi.fn(async () => {}),
            secretStorageService: { isAvailable: () => false, hasSecret: async () => false, getSecret: async () => null, getProviderKey: async () => null },
        };
        new SpecialistProvidersSettingsSection(plugin as never, document.createElement('div'), { display: vi.fn() } as never).display();
        await flushRender();
        const control = recordedSettings.flatMap(r => r.controls).find(c => c.options?.map(o => o[0]).join() === 'auto,claude,gemini');
        if (!control) throw new Error('no PDF provider dropdown');
        return { plugin, control };
    }

    for (const [from, to] of [['claude', 'gemini'], ['gemini', 'claude'], ['claude', 'auto']] as const) {
        it(`drops the model when the provider changes from ${from} to ${to}`, async () => {
            const { plugin, control } = await providerDropdown(from, `${from}-model`);

            control.change!(to);

            expect(plugin.settings.pdfProvider).toBe(to);
            expect(plugin.settings.pdfModel).toBe('');
        });
    }

    it('keeps the model when the provider is unchanged', async () => {
        const { plugin, control } = await providerDropdown('claude', 'claude-model');

        control.change!('claude');

        expect(plugin.settings.pdfModel).toBe('claude-model');
    });
});

describe('the lines "Using your … key" name the company that the feature uses', () => {
    async function lines(over: Record<string, unknown>) {
        const settings = { ...structuredClone(DEFAULT_SETTINGS), cloudServiceType: 'mistral', ...over };
        const plugin = {
            settings, t: en, saveSettings: vi.fn(async () => {}),
            secretStorageService: { isAvailable: () => false, hasSecret: async () => false, getSecret: async () => null, getProviderKey: async () => null },
        };
        const el = document.createElement('div');
        new SpecialistProvidersSettingsSection(plugin as never, el, { display: vi.fn() } as never).display();
        await flushRender();
        return Array.from(el.querySelectorAll('.ai-organiser-status-success')).map((e) => e.textContent);
    }

    it('PDFs set to Gemini with only a Claude key: Claude', async () => {
        const claude = (await lines({ pdfProvider: 'gemini', providerSettings: { claude: { apiKey: 'k' } } })).join();
        expect(claude).toContain('Claude');
        expect(claude).not.toContain('Gemini');
    });

    it('the short-recording way of OpenAI is OpenAI, not Groq', async () => {
        const said = await lines({ audioTranscriptionProvider: 'openai-gpt-audio', providerSettings: { openai: { apiKey: 'k' } } });
        expect(said).toContain(en.settings.audioTranscription.usingOpenAIKey);
        expect(said).not.toContain(en.settings.audioTranscription.usingGroqKey);
    });
});

describe('"Use main Claude API key"', () => {
    async function press(over: Record<string, unknown>, stored: string | null) {
        const setSecret = vi.fn(async () => {});
        const plugin = {
            settings: { ...structuredClone(DEFAULT_SETTINGS), cloudServiceType: 'claude', researchProvider: 'claude-web-search', ...over }, t: en, saveSettings: vi.fn(async () => {}),
            secretStorageService: {
                isAvailable: () => true, hasSecret: async () => true, setSecret,
                getSecret: async (id: string) => (id === PLUGIN_SECRET_IDS.RESEARCH_CLAUDE_WEB_SEARCH_KEY ? 'old-research-key' : null),
                getProviderKey: async () => stored,
            },
        };
        await new ResearchSettingsSection(plugin as never, document.createElement('div'), { display: vi.fn() } as never).display();
        await flushRender();
        const button = recordedSettings.flatMap((r) => r.controls).find((c) => c.buttonText === en.settings.research.useMainClaudeKey);
        await button!.click!();
        return setSecret.mock.calls;
    }

    it('copies the main key over an older research key', async () => {
        expect(await press({}, 'main-key')).toEqual([[PLUGIN_SECRET_IDS.RESEARCH_CLAUDE_WEB_SEARCH_KEY, 'main-key']]);
    });

    it('also finds a main key that is only in the settings', async () => {
        expect(await press({ providerSettings: { claude: { apiKey: 'plain-key' } } }, null)).toEqual([[PLUGIN_SECRET_IDS.RESEARCH_CLAUDE_WEB_SEARCH_KEY, 'plain-key']]);
    });

    it('copies nothing when there is no main key', async () => {
        expect(await press({}, null)).toEqual([]);
    });
});
