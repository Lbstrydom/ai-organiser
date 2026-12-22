// @vitest-environment happy-dom
/**
 * The Slides settings say which model writes and which one reviews, and the chat runs on the same answer.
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
import { SlidesSettingsSection } from '../src/ui/settings/SlidesSettingsSection';
import { describeReview } from '../src/services/presentationIr/slideRoles';
import { mockNotices, clearMockNotices } from './mocks/obsidian';

const m = en.presentationModels;
const DEPS = { Plugin: AIOrganiserPlugin, defaults: DEFAULT_SETTINGS, t: en };
const NO_ROLES = { storyboardGenerator: null, independentCritic: null, slideDesigner: null };
const reviewer = (id: string) => ({ presentationModelRoles: { ...NO_ROLES, independentCritic: id } });
const AZURE = SETTINGS_FIXTURES['azure model-based (Claude main)'];
const direct = (type: string, model: string, others: string[] = []) => ({
    serviceType: 'cloud', cloudServiceType: type, cloudModel: model, cloudApiKey: '',
    providerSettings: Object.fromEntries([type, ...others].map((p) => [p, { apiKey: `test-${p}` }])),
});

beforeAll(setupSettingsDom);
beforeEach(() => { recordedSettings.length = 0; clearMockNotices(); });

async function plugin(settings: Record<string, unknown>, designer = true) {
    return (await makeSettingsPlugin(DEPS, structuredClone({ presentationModelRoles: NO_ROLES, ...settings, presentationDesignerFramework: designer }))).plugin;
}
const pairing = async (settings: Record<string, unknown>, designer = true) => describeReview(await plugin(settings, designer) as never);

async function screen(settings: Record<string, unknown>, designer = true) {
    const p = await plugin(settings, designer);
    const container = document.createElement('div');
    document.body.appendChild(container);
    new SlidesSettingsSection(p as never, container, { containerEl: container, display: vi.fn() } as never).display();
    await flushRender();
    const control = (name: string) => recordedSettings.find((s) => s.name === name)!.controls[0];
    return { p, container, control, line: () => container.querySelector('.ai-organiser-settings-status')!.textContent ?? '' };
}

describe('who reviews, per writer', () => {
    const cases: Array<[string, Record<string, unknown>, string, string]> = [
        ['Azure Claude', AZURE, 'azure-claude', 'azure-openai'],
        ['Azure GPT', { ...AZURE, cloudServiceType: 'azure-openai', cloudModel: 'gpt-5.5' }, 'azure-openai', 'azure-claude'],
        ['direct Claude', direct('claude', 'latest-sonnet', ['openai']), 'claude', 'openai'],
        ['direct OpenAI', direct('openai', 'latest-gpt', ['claude']), 'openai', 'claude'],
        ['Gemini', direct('gemini', 'latest-pro', ['openai']), 'gemini', 'openai'],
        ['an unknown family', direct('groq', 'some-open-model', ['claude']), 'groq', 'claude'],
    ];
    for (const [name, settings, writer, other] of cases) {
        it(`${name}, a second model set up: that one reviews`, async () => {
            const now = await pairing(settings);
            expect(now).toMatchObject({ writer: { provider: writer }, reviewer: { provider: other }, chosen: false, automatic: true });
            expect(now?.fallback).toBeUndefined();
            expect(now?.relation).toBe(writer === 'groq' ? 'unknown' : 'different');
        });
        it(`${name}, framework off: the main model reviews`, async () => {
            const now = await pairing(settings, false);
            expect(now).toMatchObject({ writer: { provider: writer }, reviewer: { provider: writer }, relation: 'same-model', automatic: false });
        });
    }

    const alone: Array<[string, Record<string, unknown>]> = [
        ['Azure Claude', { ...AZURE, azureOpenAIEndpoint: '', providerSettings: { openai: { apiKey: 'test-personal' } } }],
        ['Azure GPT', { ...AZURE, cloudServiceType: 'azure-openai', cloudModel: 'gpt-5.5', azureAIEndpoint: '', providerSettings: { claude: { apiKey: 'test-personal' } } }],
        ['direct Claude', direct('claude', 'latest-sonnet')],
        ['direct OpenAI', direct('openai', 'latest-gpt')],
        ['Gemini', direct('gemini', 'latest-pro')],
        ['an unknown family', direct('groq', 'some-open-model')],
    ];
    for (const [name, settings] of alone) {
        it(`${name}, no second model: the main model reviews, and it says so`, async () => {
            const now = await pairing(settings);
            expect(now).toMatchObject({ fallback: 'no-other-model', relation: 'same-model' });
            expect(now?.reviewer).toEqual(now?.writer);
        });
    }

    it('a local writer keeps the outline on this computer', async () => {
        const now = await pairing({ serviceType: 'local', localEndpoint: 'http://localhost:11434', localModel: 'my-model', providerSettings: { claude: { apiKey: 'test-claude' } } });
        expect(now).toMatchObject({ fallback: 'local', reviewer: { provider: 'local', model: 'my-model' } });
    });
});

describe('the Slides settings', () => {
    it('names the writer and the reviewer, and calls the default automatic', async () => {
        const s = await screen(AZURE);
        expect(s.control(m.criticName).options?.[0]).toEqual(['main', m.criticAuto]);
        expect(s.control(m.generatorName).options?.[0]).toEqual(['main', m.mainOption]);
        expect(s.line()).toMatch(/^Right now Claude.* writes and GPT.* reviews\.$/i);
    });

    it('framework off: the default is Main, and the line says so', async () => {
        const s = await screen(AZURE, false);
        expect(s.control(m.criticName).options?.[0]).toEqual(['main', m.mainOption]);
        expect(s.line()).toContain(m.reviewFrameworkOff);
    });

    it('no other model: says what to do', async () => {
        expect((await screen(direct('claude', 'latest-sonnet'))).line()).toContain(m.reviewNoOther);
    });

    it('a chosen reviewer of the same model is kept, and said', async () => {
        const s = await screen({ ...direct('openai', 'latest-gpt'), ...reviewer('openai') });
        expect(s.line()).toContain(m.reviewSameModel);
        expect(s.p.settings.presentationModelRoles.independentCritic).toBe('openai');
    });

    it('a chosen reviewer that is not set up', async () => {
        expect((await screen({ ...direct('claude', 'latest-sonnet'), ...reviewer('gemini') })).line()).toContain(m.reviewNotSetUp);
    });

    it('follows a change of the writer, the framework and the main model', async () => {
        const s = await screen(direct('claude', 'latest-sonnet', ['openai']));
        const before = s.line();
        s.control(m.generatorName).change?.('openai');
        await flushRender();
        expect(s.line()).not.toBe(before);
        expect(s.line()).toMatch(/GPT.* writes and Claude.* reviews/i);
        s.control(m.frameworkName).change?.(false);
        await flushRender();
        expect(s.line()).toContain(m.reviewFrameworkOff);
        s.p.settings.cloudServiceType = 'gemini';
        s.p.settings.cloudModel = 'gemini-2.5-pro';
        s.container.dispatchEvent(new Event('change', { bubbles: true }));
        await vi.waitFor(() => expect(s.line()).toMatch(/and Gemini.* reviews/i), { timeout: 2000 });
    });

    it('opening it writes nothing', async () => {
        const s = await screen(AZURE);
        expect(s.p.saveSettings).not.toHaveBeenCalled();
    });

    it('a key in the secret store counts: no notice about a missing key', async () => {
        const s = await screen(direct('claude', 'latest-sonnet'));
        (s.p as unknown as { secretStorageService: unknown }).secretStorageService = {
            isAvailable: () => true, getProviderKey: async () => 'test', getSecret: async () => null,
            resolveApiKey: async (o: { providerFallback?: string }) => (o.providerFallback === 'openai' ? 'test' : null),
        };
        s.control(m.criticName).change?.('openai');
        await flushRender();
        expect(mockNotices).toEqual([]);
        s.control(m.criticName).change?.('gemini');
        await flushRender();
        expect(mockNotices).toHaveLength(1);
    });
});
