// @vitest-environment happy-dom
/** What was just set up is tested straight away. Opening the settings by itself sends nothing; the page "Your AI" does (`yourAi.test.ts`). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const http = vi.hoisted(() => vi.fn());
vi.mock('obsidian', async () => ({ ...await import('./mocks/obsidian'), requestUrl: http }));
vi.mock('../src/services/vector/hashUtils', async (orig) => (await import('./helpers/plainHash')).plainHash(await orig<object>()));

import { PLUGIN_SECRET_IDS as OWN, PROVIDER_TO_SECRET_ID } from '../src/core/secretIds';
import { HEARD_KEY } from '../src/services/aiHeard';
import type AIOrganiserPlugin from '../src/main';
import type { Retest } from '../src/services/aiRetest';
import { good, host, reply, type Reply, type Sent } from './helpers/aiServer';
import { AZURE, AZURE_KEYS, keyOf, started, type Person } from './helpers/aiPerson';

let answer: (req: Sent) => Reply | Promise<Reply> = good;
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    document.body.replaceChildren();
    answer = good;
    http.mockReset();
    http.mockImplementation(async (req: Sent & { throw?: boolean }) => reply(await answer(req), req));
});
afterEach(() => { vi.useRealTimers(); });

const OPENAI = PROVIDER_TO_SECRET_ID.openai as string;
/** Promises that wait for each other need a few turns after the clock. */
const later = async (ms = 1000): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r)); };

async function open(who: Person) {
    const plugin = await started({ ...who, settings: { featureFlags: { 'semantic-search': true, digitisation: true, minutes: true, research: false } as never, ...who.settings } });
    // As the plugin does after every save.
    const save = vi.fn(async () => { await (plugin as unknown as { initializeLLMService(): Promise<void> }).initializeLLMService(); plugin.aiRetest.changed(); });
    plugin.saveSettings = save;
    const news: Array<{ jobs: readonly string[]; waiting: string[] }> = [];
    const close = plugin.aiRetest.open((run: Retest) => news.push({ jobs: run.jobs, waiting: [...run.waiting] }), document);
    await later();
    return { plugin, news, close, save, last: () => news.at(-1) };
}
const CLAUDE: Person = { settings: { cloudServiceType: 'claude', embeddingProvider: 'openai' }, secrets: keyOf('claude') };
const field = (type = 'text'): HTMLInputElement => Object.assign(document.body.appendChild(document.createElement('input')), { type });
const write = (input: HTMLInputElement, value: string): void => { input.focus(); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); };
const leave = (input: HTMLInputElement): void => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); input.blur(); };
const noted = async (plugin: AIOrganiserPlugin) => plugin.app.loadLocalStorage(HEARD_KEY) as unknown;

describe('after a change', () => {
    it('opening the settings sends nothing', async () => {
        await open(CLAUDE);
        await later(60_000);
        expect(http).not.toHaveBeenCalled();
    });
    it('a new key: the jobs that it does, and only these', async () => {
        const { plugin, last } = await open(CLAUDE);
        await plugin.secretStorageService.setSecret(OPENAI, 'sk-new');
        await later();
        expect(last()).toEqual({ jobs: ['recordings', 'search'], waiting: [] });
        expect(http.mock.calls.map(([req]) => host(req as Sent))).toEqual(['api.openai.com', 'api.openai.com']);
        expect(JSON.stringify(await noted(plugin))).toContain('"at"');
    });
    it('after the plugin stopped nothing starts, also not what was already waiting', async () => {
        const { plugin, close } = await open(CLAUDE);
        await plugin.secretStorageService.setSecret(OPENAI, 'sk-new');
        plugin.aiRetest.end();
        close();
        await later(60_000);
        expect(http).not.toHaveBeenCalled();
    });
    it('a page that cannot be drawn does not leave a test that never ends', async () => {
        const { plugin } = await open(CLAUDE);
        plugin.aiRetest.open(() => { throw new Error('gone'); }, document);
        await plugin.secretStorageService.setSecret(OPENAI, 'sk-new');
        await later();
        expect(http).toHaveBeenCalledTimes(2);
        expect(plugin.aiRetest.now).toBeNull();
    });
    it('the same key again is asked again; saving something else asks nothing', async () => {
        const { plugin, save, last } = await open(CLAUDE);
        await plugin.secretStorageService.setSecret(PROVIDER_TO_SECRET_ID.claude as string, 'KEY-claude');
        await later();
        expect(last()?.jobs).toContain('text');
        http.mockClear();
        plugin.settings.maxTags = 7;
        await save();
        await later();
        expect(http).not.toHaveBeenCalled();
    });
    it('turning on a feature is no change of the AI', async () => {
        const { plugin, save } = await open(CLAUDE);
        plugin.settings.featureFlags = { ...plugin.settings.featureFlags, research: true } as never;
        await save();
        await later();
        expect(http).not.toHaveBeenCalled();
    });
    it('several changes in a row are one test, and a newer one ends the older', async () => {
        const { plugin, save, news } = await open(CLAUDE);
        answer = () => new Promise(() => undefined);
        await plugin.secretStorageService.setSecret(OPENAI, 'sk-1');
        await save();
        await later();
        expect(http).toHaveBeenCalledTimes(2);
        answer = good;
        await plugin.secretStorageService.setSecret(OPENAI, 'sk-2');
        await later();
        expect(http).toHaveBeenCalledTimes(4);
        expect(news.at(-1)?.waiting).toEqual([]);
    });
    it('storing the picture test of Azure starts no new round', async () => {
        const { plugin, save, last } = await open({ settings: { ...AZURE, featureFlags: { 'semantic-search': true, 'visual-search': true } as never }, secrets: AZURE_KEYS });
        plugin.settings.azureCapabilities = { 'visual-embeddings': { mode: 'azure', deployment: 'embed-x' } } as never;
        await save();
        await later();
        await later(5000);
        expect(last()?.jobs).toEqual(['page-pictures']);
        expect(plugin.settings.azureVisualImageProbe?.status).toBe('supported');
        expect(http).toHaveBeenCalledTimes(1);
    });
});

describe('while somebody is typing', () => {
    it('half an address gets no key; leaving the field tests the whole one, once', async () => {
        const { plugin, save, last } = await open({ settings: { ...AZURE, azureOpenAIEndpoint: '', embeddingProvider: 'openai' }, secrets: AZURE_KEYS });
        const address = field();
        for (const part of ['https://example', 'https://example-resource.openai', 'https://example-resource.openai.azure.com']) {
            write(address, part);
            plugin.settings.azureOpenAIEndpoint = part;
            await save();
            await later(3000);
        }
        expect(http).not.toHaveBeenCalled();
        leave(address);
        await later();
        expect(last()?.jobs).toContain('search');
        expect(new Set(http.mock.calls.map(([req]) => host(req as Sent)))).toEqual(new Set(['example-resource.openai.azure.com']));
    });
    it('typing again while it looks up what changed: nothing is sent until the field is left', async () => {
        const { plugin, save } = await open({ settings: { ...AZURE, azureOpenAIEndpoint: '', embeddingProvider: 'openai' }, secrets: AZURE_KEYS });
        const address = field();
        plugin.settings.azureOpenAIEndpoint = 'https://example-resource.openai.azure.com';
        const find = plugin.secretStorageService.getSecret.bind(plugin.secretStorageService);
        const slow = vi.spyOn(plugin.secretStorageService, 'getSecret').mockImplementation(async (id: string) => { write(address, 'https://ex'); return find(id); });
        await save();
        await later(3000);
        expect(slow).toHaveBeenCalled();
        expect(http).not.toHaveBeenCalled();
        slow.mockRestore();
        leave(address);
        await later();
        expect(http).toHaveBeenCalled();
    });
    it('typing again at the last moment, while it looks up the earlier results', async () => {
        const { plugin, save } = await open({ settings: { ...AZURE, azureOpenAIEndpoint: '', embeddingProvider: 'openai' }, secrets: AZURE_KEYS });
        const address = field();
        plugin.settings.azureOpenAIEndpoint = 'https://example-resource.openai.azure.com';
        const slow = vi.spyOn(plugin.aiHeard, 'of').mockImplementation(async () => { write(address, 'https://ex'); return null; });
        await save();
        await later(3000);
        expect(slow).toHaveBeenCalled();
        expect(http).not.toHaveBeenCalled();
        slow.mockRestore();
        leave(address);
        await later();
        expect(http).toHaveBeenCalled();
    });
    it('a key that was stored with Enter is tested although its field still has the focus', async () => {
        const { plugin, last } = await open(CLAUDE);
        const key = field('password');
        write(key, 'sk-new');
        await plugin.secretStorageService.setSecret(OPENAI, 'sk-new');
        key.value = '';
        await later();
        expect(last()?.jobs).toContain('recordings');
    });
});

describe('leaving', () => {
    it('what was entered just before is still tested and noted; later changes are not', async () => {
        const { plugin, close, save, news } = await open(CLAUDE);
        await plugin.secretStorageService.setSecret(OPENAI, 'sk-new');
        close();
        await later();
        expect(http).toHaveBeenCalledTimes(2);
        expect(news).toEqual([]);
        await plugin.secretStorageService.setSecret(OPENAI, 'sk-other');
        await save();
        await later();
        expect(http).toHaveBeenCalledTimes(2);
    });
    it('a key store that cannot be read: nothing is asked', async () => {
        const { plugin } = await open(CLAUDE);
        plugin.secretStorageService.getSecret = () => Promise.reject(new Error('locked'));
        plugin.aiRetest.changed('x');
        await later();
        expect(http).not.toHaveBeenCalled();
    });
    it('a key for something else than an AI asks nothing', async () => {
        const { plugin } = await open(CLAUDE);
        await plugin.secretStorageService.setSecret(OWN.GOOGLE_TASKS, 'x');
        await later();
        expect(http).not.toHaveBeenCalled();
    });
});
