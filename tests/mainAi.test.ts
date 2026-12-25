// @vitest-environment happy-dom
/** Checking an AI before it is used, and making it the main one. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { requestUrl } from 'obsidian';
import type AIOrganiserPlugin from '../src/main';
import { PLUGIN_SECRET_IDS, PROVIDER_TO_SECRET_ID } from '../src/core/secretIds';
import type { AIOrganiserSettings } from '../src/core/settings';
import { getClaudeMessagesEndpoint, getOpenAIChatEndpoint } from '../src/services/azure/endpointResolver';
import {
    azureCandidates, checkMainAi, findLocal, keyCandidate, keyCompanies, ownServerCandidate, readAzureAddress, switchMainProvider, useMainAi, type MainAi,
} from '../src/services/mainAi';
import { makeFullSettings } from './helpers/fullSettingsFixtures';
import { asPlugin } from './helpers/pluginFixtures';

vi.mock('obsidian', async (orig) => ({ ...await orig() as object, requestUrl: vi.fn() }));

const http = requestUrl as unknown as ReturnType<typeof vi.fn>;
const APP = {} as App;
const ANSWER = { status: 200, headers: {}, text: '{"choices":[{"message":{"content":"ok"}}],"content":[{"type":"text","text":"ok"}]}' };
const GONE = { status: 404, headers: {}, text: '{"error":{"code":"model_not_found","message":"The model does not exist"}}' };
const REFUSED = { status: 401, headers: {}, text: '{"error":{"message":"invalid x-api-key"}}' };
const never = new AbortController().signal;
const sent = (i: number): { url: string; headers: Record<string, string>; body: { model?: string } } => {
    const request = http.mock.calls[i][0] as { url: string; headers: Record<string, string>; body: string };
    return { ...request, body: JSON.parse(request.body ?? '{}') as { model?: string } };
};
const after = (s: AIOrganiserSettings, candidate: MainAi): AIOrganiserSettings => ({ ...s, ...candidate.set });
const value = <T,>(r: { ok: true; value: T } | { ok: false; error: string }): T => { if (!r.ok) throw new Error(r.error); return r.value; };

beforeEach(() => { http.mockReset(); http.mockResolvedValue(ANSWER); });

describe('switchMainProvider', () => {
    it('keeps the key and model of the old company and brings those of the new one back', () => {
        const s = makeFullSettings({ cloudServiceType: 'openai', cloudApiKey: 'old', cloudModel: 'mine', providerSettings: { claude: { apiKey: 'c', model: 'cm' } } });
        switchMainProvider(s, false, 'claude');
        expect(s).toMatchObject({ cloudServiceType: 'claude', cloudApiKey: 'c', cloudModel: 'cm', providerSettings: { openai: { apiKey: 'old', model: 'mine' } } });
        switchMainProvider(s, false, 'openai');
        expect(s).toMatchObject({ cloudServiceType: 'openai', cloudApiKey: 'old', cloudModel: 'mine' });
    });
    it('writes no key into the settings when there is a key store, and leaves Azure-first', () => {
        const s = makeFullSettings({ cloudServiceType: 'azure-claude', azureFirstMode: true, cloudApiKey: 'plain', providerSettings: {} });
        switchMainProvider(s, true, 'gemini');
        expect(s.azureFirstMode).toBe(false);
        expect(JSON.stringify(s.providerSettings)).not.toContain('plain');
        expect(s.cloudApiKey).toBe('');
    });
});

describe('keyCandidate', () => {
    it('a new key for the same company keeps its model and an address of one\'s own, not a left-over address of another company', () => {
        const own = makeFullSettings({ cloudServiceType: 'openai', cloudModel: 'mine', cloudEndpoint: 'https://proxy.example/v1/chat/completions', azureFirstMode: false });
        expect(keyCandidate(own, true, 'openai', 'x').set).toEqual({});
        const stale = makeFullSettings({ cloudServiceType: 'openai', cloudEndpoint: 'https://api.anthropic.com/v1/messages' });
        expect(keyCandidate(stale, true, 'openai', 'x').set.cloudEndpoint).toContain('api.openai.com');
    });
});

describe('the companies for a key', () => {
    it('leaves out those that need more than a key', () => {
        const companies = keyCompanies();
        expect(companies).toEqual(expect.arrayContaining(['gemini', 'openai', 'claude', 'groq']));
        expect(companies.filter((c) => c.startsWith('azure-') || ['bedrock', 'vertex', 'openai-compatible', 'own-server'].includes(c))).toEqual([]);
    });
});

describe('addresses of Azure', () => {
    it.each([
        ['https://res.services.ai.azure.com/anthropic/v1/messages?x=1', 'https://res.services.ai.azure.com', false],
        ['res.openai.azure.com', 'https://res.services.ai.azure.com', true],
        ['https://res.cognitiveservices.azure.com/', 'https://res.services.ai.azure.com', false],
    ])('%s', (typed, claude, openaiFirst) => {
        expect(value(readAzureAddress(typed))).toEqual({ claude, openai: 'https://res.openai.azure.com', gateway: false, openaiFirst });
    });
    it('a gateway keeps its own path and loses the path of a call', () => {
        expect(value(readAzureAddress('https://example-apim.azure-api.net/foundry/openai/deployments/x/chat/completions?api-version=1'))).toMatchObject({
            claude: 'https://example-apim.azure-api.net/foundry', gateway: true,
        });
    });
    it.each([
        'http://res.openai.azure.com', 'https://example.com', 'https://res.openai.azure.com.evil.example', 'https://evil.example/.openai.azure.com',
        'https://a@example-resource.openai.azure.com', 'https://example.notazure-api.net', '', 'not an address',
    ])('refuses %s', (typed) => { expect(readAzureAddress(typed).ok).toBe(false); });
});

describe('azureCandidates', () => {
    const typed = { address: 'https://res.services.ai.azure.com', key: 'K' };

    it('both calls of one resource, each with its own address', () => {
        const s = makeFullSettings();
        const [claude, openai] = value(azureCandidates(s, true, typed));
        expect([claude.company, openai.company]).toEqual(['azure-claude', 'azure-openai']);
        expect(getClaudeMessagesEndpoint(after(s, claude))).toContain('https://res.services.ai.azure.com/anthropic/');
        expect(getOpenAIChatEndpoint(after(s, openai))).toContain('https://res.openai.azure.com/');
        expect(after(s, claude)).toMatchObject({ serviceType: 'cloud', azureFirstMode: true, azureKeyStored: true });
        expect(JSON.stringify(claude.set)).not.toContain('"K"');
    });
    it('a name goes to the fields that are sent', () => {
        const s = makeFullSettings();
        const all = value(azureCandidates(s, true, { ...typed, name: 'our-gpt' }));
        expect(all[0].company).toBe('azure-openai');
        expect(after(s, all[0])).toMatchObject({ cloudModel: 'our-gpt', azureGPTModel: 'our-gpt' });
        expect(after(s, all[1]).cloudModel).toBe('our-gpt');
    });
    it('clears the address of another resource, and keeps one of the same', () => {
        const other = makeFullSettings({ azureOpenAIEndpoint: 'https://example-resource.openai.azure.com' });
        expect(after(other, value(azureCandidates(other, true, typed))[0]).azureOpenAIEndpoint).toBe('');
        const same = makeFullSettings({ azureOpenAIEndpoint: 'https://res.openai.azure.com' });
        expect(after(same, value(azureCandidates(same, true, typed))[0]).azureOpenAIEndpoint).toBe('https://res.openai.azure.com');
    });
    it('a set-up text keeps its two addresses and its names', () => {
        const s = makeFullSettings();
        const setup = { azureAIEndpoint: 'https://example-resource.services.ai.azure.com', azureOpenAIEndpoint: 'https://example.openai.azure.com', azureClaudeDeployment: 'claude-ours', azureSpeechRequired: true };
        const [first] = value(azureCandidates(s, true, { address: setup.azureAIEndpoint, key: 'K', setup }));
        expect(after(s, first)).toMatchObject({ azureAIEndpoint: setup.azureAIEndpoint, azureOpenAIEndpoint: setup.azureOpenAIEndpoint, cloudModel: 'claude-ours', azureSpeechRequired: true });
        expect(s.azureSpeechRequired).toBeFalsy();
    });
    it.each(['https://example.com', 'nonsense', 'https://other.openai.azure.com'])('an earlier address %s never stays beside the new key', (old) => {
        const s = makeFullSettings({ azureOpenAIEndpoint: old, azureAIEndpoint: old });
        for (const [address, own] of [['https://res.services.ai.azure.com', /^https:\/\/res\./], ['https://example-apim.azure-api.net/foundry', /^https:\/\/example-apim\./]] as const) {
            for (const c of value(azureCandidates(s, true, { address, key: 'K' }))) {
                const { azureAIEndpoint, azureOpenAIEndpoint } = after(s, c);
                for (const left of [azureAIEndpoint, azureOpenAIEndpoint].filter(Boolean)) expect(left).toMatch(own);
            }
        }
    });
    it('a set-up text with an address that is not Azure is refused', () => {
        const setup = { azureAIEndpoint: 'https://example-resource.services.ai.azure.com', azureOpenAIEndpoint: 'https://example.com' };
        expect(azureCandidates(makeFullSettings(), true, { address: setup.azureAIEndpoint, key: 'K', setup })).toEqual({ ok: false, error: 'azure-address-invalid' });
    });
    it('a set-up text whose addresses are taken out: only the typed address counts, its names stay', () => {
        const s = makeFullSettings({ azureAIEndpoint: 'https://other.services.ai.azure.com' });
        const setup = { azureAIEndpoint: '', azureOpenAIEndpoint: '', azureClaudeDeployment: 'claude-ours' };
        const [claude, openai] = value(azureCandidates(s, true, { address: 'https://res.services.ai.azure.com', key: 'K', setup }));
        expect(after(s, claude)).toMatchObject({ azureAIEndpoint: 'https://res.services.ai.azure.com', azureOpenAIEndpoint: '', cloudModel: 'claude-ours' });
        expect(after(s, openai)).toMatchObject({ azureAIEndpoint: '', azureOpenAIEndpoint: 'https://res.openai.azure.com' });
    });
    it('a gateway gets the settings a gateway needs', () => {
        const s = makeFullSettings();
        const [openai, claude] = value(azureCandidates(s, true, { address: 'https://example-apim.azure-api.net/foundry', key: 'K' }));
        expect(openai.company).toBe('azure-openai');
        expect(after(s, openai)).toMatchObject({ azureRoutingMode: 'deployment-based', azureOpenAIEndpoint: 'https://example-apim.azure-api.net/foundry' });
        expect(after(s, claude).azureClaudeViaOpenAIGateway).toBe(true);
    });
});

describe('checkMainAi', () => {
    it('one request, with the key only in its header, and nothing stored', async () => {
        const s = makeFullSettings();
        const before = JSON.stringify(s);
        const candidate = keyCandidate(s, true, 'claude', 'sk-ant-x');
        expect(value(await checkMainAi(APP, s, [candidate], never))).toBe(candidate);
        expect(http).toHaveBeenCalledTimes(1);
        expect(sent(0).url).toBe('https://api.anthropic.com/v1/messages');
        expect(JSON.stringify(sent(0).headers)).toContain('sk-ant-x');
        expect(JSON.stringify(sent(0).body)).not.toContain('sk-ant-x');
        expect(JSON.stringify(s)).toBe(before);
    });
    it('a refused key: no second request', async () => {
        http.mockResolvedValue(REFUSED);
        const s = makeFullSettings();
        expect(await checkMainAi(APP, s, [keyCandidate(s, true, 'claude', 'x')], never)).toEqual({ ok: false, error: 'key-refused' });
        expect(http).toHaveBeenCalledTimes(1);
    });
    it('the usual model is gone: takes the newest of its kind from the list and saves that name', async () => {
        const s = makeFullSettings({ cloudServiceType: 'openai', cloudModel: 'other' });
        http.mockImplementation((request: { url: string; body?: string }) => {
            if (request.url.includes('/models')) return Promise.resolve({ status: 200, text: '', json: { data: [{ id: 'claude-sonnet-99-1', display_name: 'S' }, { id: 'claude-opus-99-1', display_name: 'O' }] } });
            return Promise.resolve(request.body?.includes('claude-sonnet-99-1') ? ANSWER : GONE);
        });
        const candidate = keyCandidate(s, true, 'claude', 'sk-ant-x');
        expect(candidate.set.cloudModel).toMatch(/^latest-/);
        const answered = value(await checkMainAi(APP, s, [candidate], never));
        expect(answered.set.cloudModel).toBe('claude-sonnet-99-1');
        expect(http).toHaveBeenCalledTimes(3);
    });
    it('a model somebody chose is never replaced', async () => {
        http.mockResolvedValue(GONE);
        const s = makeFullSettings({ cloudServiceType: 'openai', providerSettings: { claude: { model: 'my-own-model' } } });
        expect(await checkMainAi(APP, s, [keyCandidate(s, true, 'claude', 'x')], never)).toEqual({ ok: false, error: 'model-unknown' });
        expect(http).toHaveBeenCalledTimes(1);
    });
    it('Azure: the first call that answers wins, and an unknown name says more than a refused key', async () => {
        const s = makeFullSettings();
        const both = value(azureCandidates(s, true, { address: 'https://res.services.ai.azure.com', key: 'K' }));
        http.mockResolvedValueOnce(GONE).mockResolvedValueOnce(ANSWER);
        expect(value(await checkMainAi(APP, s, both, never)).company).toBe('azure-openai');
        http.mockReset();
        http.mockResolvedValueOnce(GONE).mockResolvedValueOnce(REFUSED);
        expect(await checkMainAi(APP, s, both, never)).toEqual({ ok: false, error: 'model-unknown' });
        expect(http).toHaveBeenCalledTimes(2);
    });
    it('stopped: says so, and starts nothing more', async () => {
        const stop = new AbortController();
        http.mockImplementation(() => new Promise(() => undefined));
        const s = makeFullSettings();
        const check = checkMainAi(APP, s, value(azureCandidates(s, true, { address: 'https://res.services.ai.azure.com', key: 'K' })), stop.signal);
        await vi.waitFor(() => expect(http).toHaveBeenCalled());
        stop.abort();
        expect(await check).toEqual({ ok: false, error: 'stopped' });
        expect(http).toHaveBeenCalledTimes(1);
    });
    it('gives up after its time', async () => {
        vi.useFakeTimers();
        try {
            http.mockImplementation(() => new Promise(() => undefined));
            const s = makeFullSettings();
            const check = checkMainAi(APP, s, value(azureCandidates(s, true, { address: 'https://res.services.ai.azure.com', key: 'K' })), never);
            await vi.advanceTimersByTimeAsync(46_000);
            expect(await check).toEqual({ ok: false, error: 'no-connection' });
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('useMainAi', () => {
    function world(o: Partial<AIOrganiserSettings> = {}, secrets: Record<string, string> = {}, keyStore = true) {
        const settings = makeFullSettings(o);
        const store = new Map(Object.entries(secrets));
        const secretStorageService = {
            isAvailable: () => keyStore,
            getSecret: vi.fn(async (id: string) => store.get(id) ?? null),
            setSecret: vi.fn(async (id: string, v: string) => { store.set(id, v); }),
        };
        const plugin = asPlugin({ settings, secretStorageService, saveSettings: vi.fn(async () => undefined) }) as AIOrganiserPlugin;
        return { settings, store, plugin, secretStorageService };
    }
    const ID = PROVIDER_TO_SECRET_ID.gemini as string;

    it('stores the key where it is read, switches, and saves once', async () => {
        const w = world({ cloudServiceType: 'openai', serviceType: 'local' });
        expect((await useMainAi(w.plugin, keyCandidate(w.settings, true, 'gemini', 'G'))).ok).toBe(true);
        expect(w.store.get(ID)).toBe('G');
        expect(w.settings).toMatchObject({ serviceType: 'cloud', cloudServiceType: 'gemini', cloudApiKey: '' });
        expect(w.plugin.saveSettings).toHaveBeenCalledTimes(1);
    });
    it('without a key store the key goes into the settings', async () => {
        const w = world({}, {}, false);
        await useMainAi(w.plugin, keyCandidate(w.settings, false, 'gemini', 'G'));
        expect(w.settings.cloudApiKey).toBe('G');
        expect(w.secretStorageService.setSecret).not.toHaveBeenCalled();
    });
    it('a separate key for OpenAI in Azure is the one that is replaced, because it is read first', async () => {
        const w = world({}, { [PLUGIN_SECRET_IDS.AZURE_OPENAI]: 'old', [PLUGIN_SECRET_IDS.AZURE_AI_FOUNDRY]: 'shared' });
        const both = value(azureCandidates(w.settings, true, { address: 'https://res.openai.azure.com', key: 'K' }));
        await useMainAi(w.plugin, both[0]);
        expect(w.store.get(PLUGIN_SECRET_IDS.AZURE_OPENAI)).toBe('K');
        expect(w.store.get(PLUGIN_SECRET_IDS.AZURE_AI_FOUNDRY)).toBe('shared');
    });
    it('the save fails: settings and the earlier key are as before', async () => {
        const w = world({ cloudServiceType: 'openai', cloudModel: 'mine' }, { [ID]: 'before' });
        const settingsBefore = JSON.stringify(w.settings);
        vi.mocked(w.plugin.saveSettings).mockRejectedValue(new Error('disk full'));
        expect(await useMainAi(w.plugin, keyCandidate(w.settings, true, 'gemini', 'G'))).toEqual({ ok: false, error: 'setting-not-saved' });
        expect(JSON.stringify(w.settings)).toBe(settingsBefore);
        expect(w.store.get(ID)).toBe('before');
    });
    it('the save fails and the earlier key cannot be put back: says so', async () => {
        const w = world({}, { [ID]: 'before' });
        vi.mocked(w.plugin.saveSettings).mockRejectedValue(new Error('disk full'));
        w.secretStorageService.setSecret.mockImplementationOnce(async (id: string, v: string) => { w.store.set(id, v); }).mockRejectedValueOnce(new Error('locked'));
        expect(await useMainAi(w.plugin, keyCandidate(w.settings, true, 'gemini', 'G'))).toEqual({ ok: false, error: 'ai-setup-unfinished' });
    });
    it('the key cannot be stored: nothing changes', async () => {
        const w = world();
        const before = JSON.stringify(w.settings);
        w.secretStorageService.setSecret.mockRejectedValue(new Error('locked'));
        expect(await useMainAi(w.plugin, keyCandidate(w.settings, true, 'gemini', 'G'))).toEqual({ ok: false, error: 'key-not-saved' });
        expect(JSON.stringify(w.settings)).toBe(before);
        expect(w.plugin.saveSettings).not.toHaveBeenCalled();
    });
    it('the store cannot be read: a failure with a code, and nothing changes', async () => {
        const w = world();
        w.secretStorageService.getSecret.mockRejectedValue(new Error('locked'));
        expect(await useMainAi(w.plugin, keyCandidate(w.settings, true, 'gemini', 'G'))).toEqual({ ok: false, error: 'key-not-saved' });
        expect(w.plugin.saveSettings).not.toHaveBeenCalled();
    });
    it('two at once: the first one that fails does not undo the second', async () => {
        const w = world({}, { [ID]: 'before' });
        let fail: (error: Error) => void = () => undefined;
        vi.mocked(w.plugin.saveSettings).mockImplementationOnce(() => new Promise((_r, reject) => { fail = reject; }));
        const first = useMainAi(w.plugin, keyCandidate(w.settings, true, 'gemini', 'A'));
        const second = useMainAi(w.plugin, keyCandidate(w.settings, true, 'gemini', 'B'));
        await new Promise((r) => setTimeout(r, 0));
        fail(new Error('disk full'));
        expect([(await first).ok, (await second).ok]).toEqual([false, true]);
        expect(w.store.get(ID)).toBe('B');
        expect(w.settings.cloudServiceType).toBe('gemini');
    });
    it('the own server: address and model, no key', async () => {
        const w = world();
        await useMainAi(w.plugin, ownServerCandidate(w.settings, 'http://localhost:1/v1/chat/completions', 'm'));
        expect(w.settings).toMatchObject({ serviceType: 'local', localEndpoint: 'http://localhost:1/v1/chat/completions', localModel: 'm' });
        expect(w.secretStorageService.setSecret).not.toHaveBeenCalled();
    });
});

describe('findLocal', () => {
    const URLS = ['http://localhost:1/v1/chat/completions', 'http://localhost:2/v1/chat/completions'];
    it('goes on to the next address and leaves out models that only search', async () => {
        http.mockRejectedValueOnce(new Error('refused')).mockResolvedValueOnce({ status: 200, text: JSON.stringify({ data: [{ id: 'nomic-embed-text' }, { id: 'writer' }, {}] }) });
        expect(await findLocal(URLS, never)).toEqual({ ok: true, value: { endpoint: URLS[1], models: ['writer'] } });
        expect(sent(1).url).toBe('http://localhost:2/v1/models');
    });
    it('stopped before it began: nothing is asked', async () => {
        expect(await findLocal(URLS, AbortSignal.abort())).toEqual({ ok: false, error: 'stopped' });
        expect(http).not.toHaveBeenCalled();
    });
    it('running without a model is not the same as not running', async () => {
        http.mockResolvedValueOnce({ status: 200, text: '{"object":"list","data":null}' });
        expect(await findLocal(URLS, never)).toEqual({ ok: true, value: { endpoint: URLS[0], models: [] } });
        http.mockReset();
        http.mockRejectedValue(new Error('refused'));
        expect(await findLocal(URLS, never)).toEqual({ ok: false, error: 'local-ai-not-running' });
    });
});
