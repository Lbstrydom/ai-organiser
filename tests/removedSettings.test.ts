// @vitest-environment happy-dom
/**
 * Settings that the app decides now: what a stored value turns into, the copy that is made first, and an older version that writes them back.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

const h = vi.hoisted(() => ({ notices: [] as string[] }));
vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'), requestUrl: vi.fn(),
    Notice: class { constructor(text: string) { h.notices.push(text); } },
}));

import { REMOVED_SETTINGS } from '../src/core/removedSettings';
import { DOCUMENT_CHARS, documentChars } from '../src/core/fixedValues';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { effectiveAzureClaudeDeployment } from '../src/services/azure/azureModelSync';
import { en } from '../src/i18n/en';
import { person } from './helpers/aiPerson';

type Bag = Record<string, unknown>;

/** A value that differs from the old standard, for every removed name. */
const CHANGED: Record<(typeof REMOVED_SETTINGS)[number], unknown> = {
    azureFirstMode: true, preAzureFirstProvider: 'gemini', youtubeGeminiModel: 'g-own', pdfModel: 'p-own', researchClaudeUseDynamicFiltering: false,
    llmEnhancerReuseYoutubeKey: false, flashcardProvider: 'openai', flashcardModel: 'f-own', quickPeekProvider: 'groq', quickPeekModel: 'q-own', auditModel: 'a-own',
    embeddingEndpoint: 'http://other:11434', enableResearchQualityScoring: false, researchVaultPrecheckMinSimilarity: 0.4, researchWarnThresholdPercent: 55,
    enableResearchStreamingSynthesis: true, digitiseMaxDimension: 800, digitiseImageQuality: 0.4, mermaidChatExportScale: 4, azureMaxConcurrentRequests: 9,
    azurePdfDeployment: 'team-haiku', enableVaultChat: true, aichatRefinementPasses: 2, aichatBrandToggleDefault: false, includeModelInMetadata: false,
    newsletterSource: 'gmail-api', chatAutoCompaction: false, ragIncludeMetadata: false, cloudInventoryMaxFolders: 7, cloudInventoryMaxFiles: 8,
    cloudInventoryDeadlineMinutes: 2, sweepMaxChars: 900, captureMinWords: 12, aiWorkspaceLiveDelayMinutes: 44, claudeImportStabilitySeconds: 90,
    claudeImportMaxKB: 77, upkeepRunCapSeconds: 111,
};

/** What a person set themselves and must keep. */
const OWN: Bag = {
    ...structuredClone(DEFAULT_SETTINGS), settingsSchemaVersion: undefined, cloudServiceType: 'claude', cloudModel: 'own-model', cloudApiKey: 'FAKE-MAIN', youtubeGeminiApiKey: 'FAKE-YT',
    azureApiKey: '', pdfApiKey: 'FAKE-PDF', providerSettings: { openai: { apiKey: 'FAKE-OPENAI', model: 'own-openai' } }, localEndpoint: 'http://mine:11434', localModel: 'own-local',
    pluginFolder: 'My config', summaryLanguage: 'fi', researchMonthlyBudgetUsd: 3.5, chunkSize: 1234, chunkOverlap: 77, visualEmbeddingDim: 512, maxChunksPerNote: 33,
    captureInboxConsent: { version: 1 }, featureFlags: { newsletter: true, kindle: false },
};

/** One device: its files, and the plugin class that loads and saves them. */
function device(file: Bag, files: Record<string, string> = {}, broken = false) {
    const disk = { data: structuredClone(file), files };
    async function load() {
        const plugin = person({});
        Object.assign(plugin.app.vault, {
            adapter: {
                exists: async (p: string) => p in files, read: async (p: string) => files[p],
                write: async (p: string, text: string) => { if (broken) throw new Error('disk full'); files[p] = text; },
            },
        });
        Object.assign(plugin.app.workspace, { onLayoutReady: (run: () => void) => run() });
        Object.assign(plugin.manifest, { dir: 'plugins/t' });
        Object.assign(plugin, { loadData: async () => structuredClone(disk.data), saveData: async (data: Bag) => { disk.data = structuredClone(data); }, migrateAzureSecretOnLoad: async () => undefined });
        await plugin.loadSettings();
        return plugin.settings as unknown as Bag;
    }
    return { disk, load };
}
const COPY = 'plugins/t/settings-before-clean-up.json';
const LATER = 'plugins/t/settings-before-clean-up-later.json';
const copyOf = (files: Record<string, string>, path = COPY) => JSON.parse(files[path]) as { savedAt: string; settings: Bag };
const leftover = (settings: Bag): string[] => REMOVED_SETTINGS.filter((name) => name in settings);

beforeEach(() => { h.notices.length = 0; });

describe('taking the old settings out', () => {
    it('every old value goes, and is in the copy exactly as it was', async () => {
        const { disk, load } = device({ ...OWN, ...CHANGED });
        expect(leftover(await load())).toEqual([]);
        expect(copyOf(disk.files).settings).toMatchObject(CHANGED);
    });

    it('nothing else changes: company, addresses, models, keys, folders, consents, limits, language', async () => {
        const without = await device(OWN).load();
        const { azureFirstMode: _a, preAzureFirstProvider: _b, ...rest } = CHANGED; // these two choose the company: tested below
        const withOld = await device({ ...OWN, ...rest }).load();
        expect(withOld).toEqual(without);
        for (const name of ['cloudServiceType', 'cloudModel', 'cloudApiKey', 'youtubeGeminiApiKey', 'pdfApiKey', 'localEndpoint', 'localModel', 'pluginFolder', 'summaryLanguage',
            'researchMonthlyBudgetUsd', 'chunkSize', 'chunkOverlap', 'visualEmbeddingDim', 'maxChunksPerNote', 'captureInboxConsent']) expect(withOld[name], name).toEqual(OWN[name]);
        expect(withOld.providerSettings).toMatchObject({ openai: { apiKey: 'FAKE-OPENAI', model: 'own-openai' } });
        expect(withOld.featureFlags).toMatchObject({ newsletter: true, kindle: false });
    });

    it('running it again changes nothing, neither the settings nor the copy', async () => {
        const { disk, load } = device({ ...OWN, ...CHANGED });
        const first = await load();
        const copy = disk.files[COPY];
        disk.data = structuredClone(first);
        expect(await load()).toEqual(first);
        disk.data = { ...OWN, ...CHANGED }; // the same old file once more, as after a sync
        await load();
        expect(disk.files[COPY]).toBe(copy);
    });

    it('a new install makes no copy and gets no message', async () => {
        const { disk, load } = device({});
        await load();
        expect(disk.files).toEqual({});
        expect(h.notices).toEqual([]);
    });
});

describe('the copy', () => {
    it('has no key in it, wherever it stood', async () => {
        const { disk, load } = device({ ...OWN, ...CHANGED, someService: [{ refreshToken: 'FAKE-DEEP', name: 'x' }], kindleCookies: 'FAKE-COOKIE' });
        await load();
        expect(disk.files[COPY]).not.toContain('FAKE-');
        expect(copyOf(disk.files).settings).toMatchObject({ cloudModel: 'own-model', someService: [{ name: 'x' }] });
    });

    it('cannot be written: nothing is taken out, and the next start tries again', async () => {
        const files: Record<string, string> = {};
        const stuck = await device({ ...OWN, ...CHANGED }, files, true).load();
        expect(stuck).toMatchObject({ pdfModel: 'p-own', flashcardProvider: 'openai' });
        expect(h.notices).toEqual([]);
        expect(leftover(await device(stuck, files).load())).toEqual([]);
        expect(copyOf(files).settings).toMatchObject({ pdfModel: 'p-own' });
    });

    it('an older version on another device writes old names back: they go again, the first copy is not touched, the newest value is kept in a second file', async () => {
        const { disk, load } = device({ ...OWN, ...CHANGED });
        const first = await load();
        const before = disk.files[COPY];
        disk.data = { ...structuredClone(first), pdfModel: 'changed-there', captureMinWords: 12 };
        expect(await load()).toEqual(first);
        expect(copyOf(disk.files, LATER).settings).toEqual({ pdfModel: 'changed-there' });
        disk.data = { ...structuredClone(first), pdfModel: 'and-again' };
        await load();
        expect(copyOf(disk.files, LATER).settings).toEqual({ pdfModel: 'and-again' });
        expect(disk.files[COPY]).toBe(before);
    });

    it('a save of later values that stops halfway loses none of them', async () => {
        const { disk, load } = device({ ...OWN, ...CHANGED });
        const first = await load();
        disk.data = { ...structuredClone(first), pdfModel: 'changed-there' };
        await load();
        disk.files[LATER] = disk.files[LATER].slice(0, 20);
        disk.data = { ...structuredClone(first), captureMinWords: 99 };
        await load();
        expect(copyOf(disk.files, LATER).settings).toEqual({ pdfModel: 'changed-there', captureMinWords: 99 });
    });

    it('a half written copy is replaced, not trusted', async () => {
        const files = { [COPY]: '{"savedAt": "x", "sett' };
        expect(leftover(await device({ ...OWN, ...CHANGED }, files).load())).toEqual([]);
        expect(copyOf(files).settings).toMatchObject({ pdfModel: 'p-own' });
    });
});

describe('what lives on under another name', () => {
    it('Azure-first with another company stored: Azure stays the company', async () => {
        expect(await device({ ...OWN, azureFirstMode: true, azureApiKey: 'FAKE-AZ', azureAIEndpoint: 'https://a.services.ai.azure.com' }).load()).toMatchObject({ cloudServiceType: 'azure-claude' });
        expect(await device({ ...OWN, cloudServiceType: 'azure-openai', cloudModel: 'team-gpt', azureFirstMode: false }).load()).toMatchObject({ cloudServiceType: 'azure-openai', cloudModel: 'team-gpt' });
    });

    it('the name of a deployment that only read PDFs becomes the Claude name, only while GPT is the main AI and no other name was given', async () => {
        const gpt = { ...OWN, cloudServiceType: 'azure-openai', cloudModel: 'team-gpt', azurePdfDeployment: ' team-haiku ' };
        const claudeName = (settings: Bag) => effectiveAzureClaudeDeployment(settings as never);
        expect(claudeName(await device(gpt).load())).toBe('team-haiku');
        expect(claudeName(await device({ ...gpt, taskModels: { ...DEFAULT_SETTINGS.taskModels, chat: 'team-sonnet' } }).load())).toBe('team-sonnet');
        expect(claudeName(await device({ ...gpt, cloudServiceType: 'azure-claude', cloudModel: 'team-opus' }).load())).toBe('team-opus');
    });

    it('documents: at least 100,000 characters, and more for somebody who had set more', async () => {
        expect(DOCUMENT_CHARS).toBeGreaterThanOrEqual(100_000);
        for (const [stored, used] of [[50_000, 100_000], [250_000, 250_000]]) {
            const s = await device({ ...OWN, maxDocumentChars: stored, multiSourceMaxDocumentChars: stored }).load();
            expect([documentChars(s.maxDocumentChars as number), documentChars(s.multiSourceMaxDocumentChars as number)]).toEqual([used, used]);
        }
        expect(documentChars(undefined)).toBe(DOCUMENT_CHARS);
    });
});

describe('flashcards and quick peek had another company', () => {
    it('says once that the main AI does them now, and not to people who had the main AI', async () => {
        const { disk, load } = device({ ...OWN, flashcardProvider: 'openai' });
        const after = await load();
        expect(h.notices).toEqual([en.messages.oneAiForSmallJobs]);
        disk.data = { ...structuredClone(after), quickPeekProvider: 'groq' };
        await load();
        expect(h.notices).toHaveLength(1);
        h.notices.length = 0;
        for (const same of ['main', 'claude']) await device({ ...OWN, flashcardProvider: same, quickPeekProvider: '' }).load();
        expect(h.notices).toEqual([]);
    });
});

it('no source file still reads an old name, outside the two places that take them out', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
    const names = new RegExp(`\\b(${REMOVED_SETTINGS.join('|')})\\b`);
    const found = files('src').filter((f) => f.endsWith('.ts') && !/removedSettings\.ts$|core.settings\.ts$/.test(f) && names.test(readFileSync(f, 'utf8')));
    expect(found).toEqual([]);
    for (const name of REMOVED_SETTINGS) expect(name in DEFAULT_SETTINGS, name).toBe(false);
});
