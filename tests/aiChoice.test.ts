// @vitest-environment happy-dom
/** Giving a job another AI: asked first, stored whole or not at all, and only what was asked. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
const http = vi.hoisted(() => vi.fn());
vi.mock('obsidian', async () => ({ ...await import('./mocks/obsidian'), requestUrl: http }));

import { PLUGIN_SECRET_IDS as OWN, PROVIDER_TO_SECRET_ID } from '../src/core/secretIds';
import type AIOrganiserPlugin from '../src/main';
import { askOf, checkJobs } from '../src/services/aiCheck';
import { applyWay, prepareWay, proposeAddress, proposeAzure, type Proposal } from '../src/services/aiChoice';
import { readAiFacts } from '../src/services/aiJobFacts';
import { answerJob, wayByRoute, type AiJobId, type AiWay } from '../src/services/aiJobs';
import { labelKeys, labelTypedKey } from '../src/services/apiKeyHelpers';
import type { Result } from '../src/core/result';
import { AZURE, AZURE_KEYS, keyOf, own, person, started, type Person } from './helpers/aiPerson';

const never = new AbortController().signal;
let status = 200;
beforeEach(() => {
    status = 200;
    http.mockReset();
    http.mockImplementation(async () => ({
        status, headers: {}, text: status === 200 ? '{"choices":[{}],"content":[{}]}' : '{"error":{"message":"no"}}', arrayBuffer: new ArrayBuffer(0),
        json: { text: 'x', data: [{ embedding: [1], index: 0 }], embedding: { values: [1] }, results: [] },
    }));
});
const way = (job: AiJobId, route: string): AiWay => wayByRoute(job, route) as AiWay;
const value = <T,>(r: Result<T>): T => { if (!r.ok) throw new Error(r.error); return r.value; };
const secret = (p: AIOrganiserPlugin, id: string): Promise<string | null> => p.secretStorageService.getSecret(id);
const company = (id: 'openai' | 'gemini' | 'claude'): string => PROVIDER_TO_SECRET_ID[id] as string;
const now = async (p: AIOrganiserPlugin, job: AiJobId): Promise<string | null> => { const a = answerJob(job, value(await readAiFacts(p))).now; return a === 'azure' ? a : a?.company ?? null; };
const IDS = [...Object.values(PROVIDER_TO_SECRET_ID), ...Object.values(OWN)];
const everything = async (p: AIOrganiserPlugin): Promise<string> => JSON.stringify([p.settings, await Promise.all(IDS.map((id) => secret(p, id ?? '')))]);

describe('a new key', () => {
    it('is asked before anything is stored, then lands in the one place of its company and the job uses it', async () => {
        const p = await started({ settings: { cloudServiceType: 'claude', embeddingProvider: 'openai' }, secrets: keyOf('claude') });
        const before = await everything(p);
        const proposal = value(await prepareWay(p, 'search', way('search', 'gemini'), 'AIza-new', never));
        expect(proposal.told).toBeNull();
        expect(await everything(p)).toBe(before);
        expect(await applyWay(p, proposal)).toMatchObject({ ok: true });
        expect(await secret(p, company('gemini'))).toBe('AIza-new');
        expect(await now(p, 'search')).toBe('gemini');
        const ask = await askOf(p, 'search');
        const heard = ask && await p.aiHeard.of(ask.use); // and that it answered is what was noted
        expect(heard).toMatchObject({ at: expect.any(Number) as number });
        expect(heard?.failure).toBeUndefined();
        expect(await now(p, 'youtube')).toBe('gemini'); // one key, every job
    });
    it('a refused key gives no way to look like it worked', async () => {
        status = 401;
        const p = await started({ secrets: keyOf('claude') });
        const refused = value(await prepareWay(p, 'recordings', way('recordings', 'openai'), 'sk-proj-x', never));
        expect(refused.told).toBe('key-refused');
        expect(await applyWay(p, refused)).toEqual({ ok: false, error: 'ai-key-refused' });
        expect(await secret(p, company('openai'))).toBeNull();
    });
    it('of another company is refused before it is sent anywhere', async () => {
        const p = await started({});
        expect(await prepareWay(p, 'recordings', way('recordings', 'openai'), 'gsk_x', never)).toEqual({ ok: false, error: 'ai-key-other-company' });
        expect(http).not.toHaveBeenCalled();
    });
    it('goes before an older key that was entered for this job alone', async () => {
        const p = await started({ settings: { audioTranscriptionProvider: 'openai' }, secrets: { [OWN.AUDIO]: 'sk-old' } });
        await applyWay(p, value(await prepareWay(p, 'recordings', way('recordings', 'openai'), 'sk-new', never)));
        expect((await askOf(p, 'recordings'))?.use.key).toBe('sk-new');
    });
    it('and leaves the key of all the other jobs as it is', async () => {
        const p = await started({ settings: { audioTranscriptionProvider: 'openai' }, secrets: { ...keyOf('openai'), [OWN.AUDIO]: 'sk-old' } });
        await applyWay(p, value(await prepareWay(p, 'recordings', way('recordings', 'openai'), 'sk-new', never)));
        expect((await askOf(p, 'recordings'))?.use.key).toBe('sk-new');
        expect(await secret(p, PROVIDER_TO_SECRET_ID.openai as string)).toBe('KEY-openai');
    });
    it.each<[AiJobId, string, string]>([['web-research', 'tavily', OWN.RESEARCH_TAVILY_API_KEY], ['speakers', 'deepgram', OWN.DEEPGRAM], ['search', 'voyage', OWN.EMBEDDING]])('%s with %s has a place of its own', async (job, route, id) => {
        const p = await started({});
        await applyWay(p, value(await prepareWay(p, job, way(job, route), 'some-key', never)));
        expect(await secret(p, id)).toBe('some-key');
        expect(await now(p, job)).toBe(route);
    });
    it('stopped: nothing', async () => {
        const run = new AbortController();
        const p = await started({});
        http.mockImplementation(() => new Promise(() => undefined));
        const asking = prepareWay(p, 'recordings', way('recordings', 'openai'), 'sk-x', run.signal);
        await vi.waitFor(() => expect(http).toHaveBeenCalled());
        run.abort();
        expect(await asking).toEqual({ ok: false, error: 'stopped' });
    });
});

describe('company Azure', () => {
    it('one part goes outside by choice, the rest stays, and it can be given back', async () => {
        const p = await started({ settings: { ...AZURE, azureCapabilities: { tts: { mode: 'azure', deployment: 'my-voice' } } }, secrets: AZURE_KEYS });
        expect(await now(p, 'recordings')).toBeNull();
        await applyWay(p, value(await prepareWay(p, 'recordings', way('recordings', 'openai'), 'sk-x', never)));
        expect(await now(p, 'recordings')).toBe('openai');
        expect(await now(p, 'read-aloud')).toBe('azure');
        expect(await now(p, 'text')).toBe('azure');
        expect(p.settings.azureCapabilities.tts).toEqual({ mode: 'azure', deployment: 'my-voice' });
        expect(await applyWay(p, proposeAzure(p, 'recordings'))).toMatchObject({ ok: true });
        expect(p.settings.azureCapabilities.transcription?.mode).toBe('azure');
        expect(await secret(p, company('openai'))).toBe('sk-x'); // the key stays
    });
    it('YouTube can only be stopped', async () => {
        const p = await started({ settings: AZURE, secrets: { ...AZURE_KEYS, ...keyOf('gemini') } });
        expect(await now(p, 'youtube')).toBe('gemini');
        await applyWay(p, proposeAzure(p, 'youtube'));
        expect(await now(p, 'youtube')).toBeNull();
    });
    it('the address that answered is used; after a change of the main address the offer is refused', async () => {
        const who: Person = { settings: { ...AZURE, azureOpenAIEndpoint: '' }, secrets: AZURE_KEYS };
        const p = await started(who);
        const offer = async (plugin: AIOrganiserPlugin): Promise<Proposal> => {
            const [found] = value(await checkJobs(plugin, ['recordings'], never)).found;
            return proposeAddress(plugin, found);
        };
        await applyWay(p, await offer(p));
        expect(await now(p, 'recordings')).toBe('azure');

        const other = await started(who);
        const stale = await offer(other);
        other.settings.azureAIEndpoint = 'https://other.services.ai.azure.com';
        expect(await applyWay(other, stale)).toEqual({ ok: false, error: 'ai-settings-changed' });
        expect(other.settings.azureSpeechEndpoint).toBe('');
    });
});

describe('storing', () => {
    it('a save that fails puts settings and key back', async () => {
        const p = await started({ secrets: keyOf('openai') });
        const before = await everything(p);
        const proposal = value(await prepareWay(p, 'search', way('search', 'gemini'), 'AIza-new', never));
        p.saveSettings = () => Promise.reject(new Error('full'));
        expect(await applyWay(p, proposal)).toEqual({ ok: false, error: 'setting-not-saved' });
        expect((await everything(p)).replace(/""/g, 'null')).toBe(before.replace(/""/g, 'null')); // an emptied place counts as none
    });
    it('a key that was typed elsewhere while the save failed stays', async () => {
        const p = await started({});
        const proposal = value(await prepareWay(p, 'search', way('search', 'gemini'), 'AIza-new', never));
        p.saveSettings = async () => { await p.secretStorageService.setSecret(company('gemini'), 'AIza-later'); throw new Error('full'); };
        await applyWay(p, proposal);
        expect(await secret(p, company('gemini'))).toBe('AIza-later');
    });
    it('two choices at once: the second was made for settings that are gone', async () => {
        const p = await started({ secrets: { ...keyOf('openai'), ...keyOf('gemini') } });
        const [a, b] = [value(await prepareWay(p, 'search', way('search', 'gemini'), null, never)), value(await prepareWay(p, 'search', way('search', 'cohere'), 'co-key', never))];
        const [first, second] = await Promise.all([applyWay(p, a), applyWay(p, b)]);
        expect([first.ok, second]).toEqual([true, { ok: false, error: 'ai-settings-changed' }]);
        expect(p.settings.embeddingProvider).toBe('gemini');
        expect(await secret(p, PROVIDER_TO_SECRET_ID.cohere as string)).toBeNull();
    });
});

describe('a box that can hold a key of two companies', () => {
    const box = { settings: { audioTranscriptionProvider: 'groq' as const }, secrets: { [OWN.AUDIO]: 'plain-key' } };
    it('the key keeps the company it was entered for, also after the company is changed', async () => {
        const p = person(box);
        await labelKeys(p);
        expect(await now(p, 'recordings')).toBe('groq');
        p.settings.audioTranscriptionProvider = 'openai';
        expect(await now(p, 'recordings')).toBe('groq');
        expect((await askOf(p, 'recordings'))?.use.company).toBe('groq');
    });
    it('a newly typed key is of the company that is set then', async () => {
        const p = person(box);
        await labelKeys(p);
        p.settings.audioTranscriptionProvider = 'openai';
        await p.secretStorageService.setSecret(OWN.AUDIO, 'typed');
        await labelTypedKey(p, OWN.AUDIO);
        expect(await now(p, 'recordings')).toBe('openai');
    });
    it('a key that an older version writes later has no company of its own', async () => {
        const p = person(box);
        await labelKeys(p);
        await p.secretStorageService.setSecret(OWN.AUDIO, 'later');
        p.settings.audioTranscriptionProvider = 'openai';
        expect(await now(p, 'recordings')).toBe('openai');
    });
    it('PDFs on automatic: nothing says whose key it is, so it is not used', async () => {
        const p = person({ settings: { cloudServiceType: 'openai', pdfProvider: 'auto' }, secrets: own(OWN.PDF) });
        await labelKeys(p);
        expect(await now(p, 'pdf')).toBeNull();
        p.settings.pdfProvider = 'gemini';
        expect(await now(p, 'pdf')).toBe('gemini');
    });
});
