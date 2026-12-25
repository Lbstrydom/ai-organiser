// @vitest-environment happy-dom
/**
 * A text-to-speech "bring your own" the user chose must survive the one-time
 * flip of old auto-seeded rows, so audio never moves to Azure on its own.
 */
import { describe, it, expect, vi } from 'vitest';

const http = vi.hoisted(() => vi.fn());
vi.mock('obsidian', async () => ({ ...await import('./mocks/obsidian'), requestUrl: http }));

import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { applyAzureConfigImport } from '../src/services/azure/azureConfigTransfer';
import { applyWay, prepareWay } from '../src/services/aiChoice';
import { readAiFacts } from '../src/services/aiJobFacts';
import { answerJob, type AiWay } from '../src/services/aiJobs';
import type { Result } from '../src/core/result';
import { AZURE, AZURE_KEYS, keyOf, started } from './helpers/aiPerson';
import { AzureCapabilitiesSettingsSection } from '../src/ui/settings/AzureCapabilitiesSettingsSection';

type Stored = Record<string, any>;
const value = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(result.error); return result.value; };

/** First load as a non-Azure user, then a switch to Azure within the session. */
const switchedToAzure = (): Stored => {
    const stored = migrateOldSettings({ ...structuredClone(DEFAULT_SETTINGS), cloudServiceType: 'claude', azureCapabilities: {} } as Stored)!;
    stored.cloudServiceType = 'azure-claude';
    stored.azureFirstMode = true;
    return stored;
};
const nextLoad = (s: Stored): Stored => migrateOldSettings(structuredClone(s))!;

describe('a chosen TTS source survives the next load', () => {
    it('chosen on the settings screen', () => {
        const settings = switchedToAzure();
        const section = new AzureCapabilitiesSettingsSection({ settings } as never, {} as never, {} as never);
        (section as unknown as { setMode(id: string, mode: string): void }).setMode('tts', 'byo');
        expect(nextLoad(settings).azureCapabilities.tts.mode).toBe('byo');
    });

    it('brought in by a setup import', () => {
        const settings = switchedToAzure();
        applyAzureConfigImport(settings as never, { azureCapabilities: { tts: { mode: 'byo' } } });
        expect(nextLoad(settings).azureCapabilities.tts.mode).toBe('byo');
    });

    it('chosen on the page "Your AI"', async () => {
        const plugin = await started({ settings: { ...switchedToAzure(), azureAIEndpoint: AZURE.azureAIEndpoint }, secrets: { ...AZURE_KEYS, ...keyOf('gemini') } });
        const way = answerJob('read-aloud', value(await readAiFacts(plugin))).ready.find((w) => w.route === 'gemini') as AiWay;
        http.mockResolvedValue({ status: 200, headers: {}, text: '{}', json: { candidates: [{ content: { parts: [{ inlineData: { data: 'AAAA' } }] } }] }, arrayBuffer: new ArrayBuffer(0) });
        value(await applyWay(plugin, value(await prepareWay(plugin, 'read-aloud', way, null, new AbortController().signal))));
        expect(plugin.settings.azureCapabilities?.tts?.mode).toBe('byo');
        expect(nextLoad(plugin.settings).azureCapabilities.tts.mode).toBe('byo');
    });

    it('chosen in a new install, before its first load of a file', () => {
        const fresh = { ...structuredClone(DEFAULT_SETTINGS), cloudServiceType: 'azure-claude', azureCapabilities: { tts: { mode: 'byo' } } } as Stored;
        expect(nextLoad(fresh).azureCapabilities.tts.mode).toBe('byo');
    });

    it('a row that an old version put there is moved once, also while another company is the main AI', () => {
        const old = (company: string): Stored => migrateOldSettings({ cloudServiceType: company, azureCapabilities: { tts: { mode: 'byo' } } })!;
        expect(old('azure-claude').azureCapabilities.tts.mode).toBe('azure');
        expect(old('claude').azureCapabilities.tts.mode).toBe('azure');
        expect(nextLoad({ ...old('claude'), cloudServiceType: 'azure-claude', azureCapabilities: { tts: { mode: 'byo' } } }).azureCapabilities.tts.mode).toBe('byo');
    });
});
