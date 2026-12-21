// @vitest-environment happy-dom
/** Two things at once, and a step that fails half way: each run keeps its own state, the newest choice wins, and what is left can be finished. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('obsidian', async () => ({ ...(await import('./mocks/obsidian')), requestUrl: vi.fn() }));
vi.mock('../src/utils/desktopRequire', async (orig) => ({ ...(await orig<typeof import('../src/utils/desktopRequire')>()), getFs: () => ({ readFileSync: () => Buffer.from('audio'), existsSync: () => false }) }));
const statusBar = vi.hoisted(() => ({ onCancel: (_f: () => void): void => undefined }));
vi.mock('../src/ui/components/TagProgressStatusBar', async (orig) => ({ ...(await orig<object>()), createTagProgressStatusBar: (_p: unknown, cancel: () => void) => { statusBar.onCancel(cancel); return { update: () => undefined, dispose: () => undefined }; } }));
const key = vi.hoisted(() => ({ read: async (): Promise<string> => 'k' }));
vi.mock('../src/services/apiKeyHelpers', async (orig) => ({ ...(await orig<typeof import('../src/services/apiKeyHelpers')>()), getAzureApiKey: () => key.read() }));

import { App, Notice, TFile, requestUrl } from 'obsidian';
import AIOrganiserPlugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { __resetChainForTests } from '../src/core/pluginDataStore';
import { putBack } from '../src/core/settingsRollback';
import { clearMockNotices, createTFile, createTFolder, mockNotices } from './mocks/obsidian';
import { World } from './helpers/raiseWorld';
import { ConfigurationService } from '../src/services/configurationService';
import { TagUtils } from '../src/utils/tagUtils';
import { ResearchOrchestrator } from '../src/services/research/researchOrchestrator';
import { inTurn, saveSetting } from '../src/ui/settings/saveSetting';
import { bringBack, firstFailure } from '../src/services/filing/laterNote';
import { undoMove, type FilingDeps, type Receipt } from '../src/services/filing/fileNote';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { ok } from '../src/core/result';
import { VectorStoreService } from '../src/services/vector/vectorStoreService';
import { RelatedNotesView } from '../src/ui/views/RelatedNotesView';
import { transcribeAudioFromData, transcribeChunkedAudio } from '../src/services/audioTranscriptionService';

const send = requestUrl as unknown as ReturnType<typeof vi.fn>;
const makePlugin = (): AIOrganiserPlugin => {
    const plugin = new AIOrganiserPlugin(new App() as never, { id: 't', version: '1.0.0', name: 'T', author: 'T', minAppVersion: '0.0.0', description: 'T' });
    plugin.settings = { ...DEFAULT_SETTINGS };
    return plugin;
};
const note = (path: string): TFile => Object.assign(new TFile(), { path, basename: path.replace('.md', '') });
const gate = (): { wait: Promise<void>; open: () => void } => { let open = (): void => undefined; const wait = new Promise<void>((r) => { open = r; }); return { wait, open }; };
const tick = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

beforeEach(() => { vi.clearAllMocks(); key.read = async () => 'k'; });

describe('two tagging runs at the same time', () => {
    it('each reports only its own new disciplines, whichever ends first', async () => {
        const plugin = makePlugin();
        const slow = gate();
        const appended: string[][] = [];
        Object.assign(plugin, {
            settings: { ...DEFAULT_SETTINGS, enableTaxonomyGuardrail: true, autoAddNovelDisciplines: true },
            configService: { getTaxonomyForPrompt: async () => 'x', getExcludedTags: async () => [], getTaxonomy: async () => ({ themes: [], disciplines: [] }), appendDisciplines: async (d: Array<{ name: string }>) => { appended.push(d.map((e) => e.name)); return d.length; } },
            getTaggingService: async () => ({ generateTags: async (prompt: string) => { if (prompt.includes('SLOW')) await slow.wait; return { success: true, tags: ['t', prompt.includes('SLOW') ? 'geology' : 'botany'] }; } }),
            taxonomyGuardrailService: { validateTags: async (tags: string[]) => ({ success: true, tags, theme: {}, discipline: { classification: 'novel', resolved: tags[1] } }), enforceTagConstraints: (tags: string[]) => ({ data: tags, issues: [] }) },
            handleTagUpdateResult: () => undefined,
        });
        vi.spyOn(TagUtils, 'updateNoteTags').mockResolvedValue({ success: true, message: 'ok' });
        plugin.app.vault.read = vi.fn(async (f: TFile) => (f.path === 'slow.md' ? 'SLOW words' : 'quick words')) as never;
        const first = plugin.analyzeAndTagFiles([note('slow.md')]);
        await tick();
        await plugin.analyzeAndTagFiles([note('quick.md')]);
        slow.open();
        await first;
        expect(appended).toEqual([['botany'], ['geology']]);
    });

    it('both write their disciplines to the taxonomy file', async () => {
        const files = new Map<string, unknown>();
        let text = '## Disciplines\n\n| Name | Description | Use When |\n|---|---|---|\n| Law | d | u |\n';
        const app = { vault: { getAbstractFileByPath: (p: string) => files.get(p) ?? null, read: async () => { const now = text; await tick(); return now; }, process: async (_f: unknown, fn: (c: string) => string) => { await tick(); text = fn(text); return text; } } };
        const service = new ConfigurationService(app as never, 'AI-Organiser/Config');
        files.set((service as unknown as { getConfigPaths(): { taxonomyFile: string } }).getConfigPaths().taxonomyFile, createTFile('AI-Organiser/Config/taxonomy.md'));
        await Promise.all(['Botany', 'Geology'].map((name) => service.appendDisciplines([{ name, description: 'd', useWhen: 'u' }])));
        expect(text).toContain('| Botany |');
        expect(text).toContain('| Geology |');
    });

    it('a row the person adds during the lookup is not added twice', async () => {
        const files = new Map<string, unknown>();
        let text = '## Disciplines\n\n| Name | Description | Use When |\n|---|---|---|\n| Law | d | u |\n';
        const app = { vault: { getAbstractFileByPath: (p: string) => files.get(p) ?? null, read: async () => text, process: async (_f: unknown, fn: (c: string) => string) => { text += '| Botany | mine | u |\n'; text = fn(text); return text; } } };
        const service = new ConfigurationService(app as never, 'AI-Organiser/Config');
        files.set((service as unknown as { getConfigPaths(): { taxonomyFile: string } }).getConfigPaths().taxonomyFile, createTFile('AI-Organiser/Config/taxonomy.md'));
        const added = await service.appendDisciplines(['botany', 'Geology'].map((name) => ({ name, description: 'd', useWhen: 'u' })));
        expect(added).toBe(1);
        expect(text.toLowerCase().split('| botany |')).toHaveLength(2);
        expect(text).toContain('| Geology |');
    });
});

describe('the fast tagging service', () => {
    const azure = (plugin: AIOrganiserPlugin, model: string): void => { Object.assign(plugin.settings, { cloudServiceType: 'azure-openai', serviceType: 'cloud', azureOpenAIEndpoint: 'https://r.openai.azure.com', azureFastModel: { openai: model } }); };
    const inner = (plugin: AIOrganiserPlugin) => plugin as unknown as { getTaggingService(): Promise<unknown>; disposeAzureTriageService(): Promise<void>; azureTriageIdentity: { route: string } | null; azureTriageService: unknown };

    it('a lookup that a settings change overtook serves the new deployment, not the old one', async () => {
        const plugin = makePlugin();
        azure(plugin, 'fast-old');
        const held = gate();
        key.read = async () => { await held.wait; return 'k'; };
        const run = inner(plugin).getTaggingService();
        await tick();
        azure(plugin, 'fast-new');
        await inner(plugin).disposeAzureTriageService();
        held.open();
        expect(await run).toBe(inner(plugin).azureTriageService);
        expect(inner(plugin).azureTriageIdentity?.route).toContain('fast-new');
    });

    it('also when the settings are changed but not applied yet', async () => {
        const plugin = makePlugin();
        azure(plugin, 'fast-old');
        const held = gate();
        key.read = async () => { await held.wait; return 'k'; };
        const run = inner(plugin).getTaggingService();
        await tick();
        azure(plugin, 'fast-new');
        held.open();
        await run;
        expect(inner(plugin).azureTriageIdentity?.route).toContain('fast-new');
    });

    it('two callers at once share one service', async () => {
        const plugin = makePlugin();
        azure(plugin, 'fast');
        const [a, b] = await Promise.all([inner(plugin).getTaggingService(), inner(plugin).getTaggingService()]);
        expect(a).toBe(b);
    });
});

describe('the tag network', () => {
    it('takes its "building" notice away when building fails', async () => {
        const plugin = makePlugin();
        const hide = vi.spyOn(Notice.prototype, 'hide');
        Object.assign(plugin, { getNonExcludedMarkdownFiles: () => [], tagNetworkManager: { buildTagNetwork: async () => { throw new Error('x'); } } });
        await plugin.showTagNetwork();
        expect(hide).toHaveBeenCalled();
    });
});

describe('saving a setting that changes again while it is saved', () => {
    const world = () => { const saves: Array<{ value: string; ok: () => void; fail: () => void }> = []; const plugin = { settings: { peopleNotesFolder: 'A' }, saveSettings: () => new Promise<void>((resolve, reject) => { saves.push({ value: plugin.settings.peopleNotesFolder, ok: () => resolve(), fail: () => reject(new Error('disk')) }); }) }; return { plugin, saves }; };

    it('an older save that fails leaves the newer choice', async () => {
        const { plugin, saves } = world();
        const b = saveSetting(plugin as never, 'peopleNotesFolder', 'B');
        await tick();
        const c = saveSetting(plugin as never, 'peopleNotesFolder', 'C');
        saves[0].fail();
        expect(await b).toBe('overtaken');
        await tick();
        saves[1].ok();
        expect(await c).toBe('saved');
        expect(plugin.settings.peopleNotesFolder).toBe('C');
    });
    it('a newer save that fails goes back to the older one that was saved', async () => {
        const { plugin, saves } = world();
        const b = saveSetting(plugin as never, 'peopleNotesFolder', 'B');
        await tick();
        const c = saveSetting(plugin as never, 'peopleNotesFolder', 'C');
        saves[0].ok();
        await b;
        await tick();
        saves[1].fail();
        expect(await c).toBe('failed');
        expect(plugin.settings.peopleNotesFolder).toBe('B');
    });
    it('a save that fails leaves a value that something else has set since', async () => {
        const held = gate();
        const settings = { a: 1 };
        const run = saveSetting({ settings, saveSettings: async () => { await held.wait; throw new Error('disk'); } } as never, 'a' as never, 2 as never);
        await tick();
        settings.a = 3;
        held.open();
        await run;
        expect(settings.a).toBe(3);
    });

    it('a change that was overtaken before its turn is never saved', async () => {
        const { plugin, saves } = world();
        const all = ['B', 'C', 'D'].map((v) => saveSetting(plugin as never, 'peopleNotesFolder', v));
        await tick();
        while (saves.length > 0) { saves.shift()!.ok(); await tick(); }
        expect(await Promise.all(all)).toEqual(['overtaken', 'overtaken', 'saved']);
        expect(plugin.settings.peopleNotesFolder).toBe('D');
    });
});

describe('a return date', () => {
    it('Undo puts it back on a note that has lost it since', async () => {
        const w = new World();
        w.add('0 Inbox/a.md', '---\ntitle: A\n---\nx\n');
        const r = await bringBack(w.plugin() as never, ['0 Inbox/a.md'], '2099-01-05');
        expect(r.items).toEqual([{ path: '0 Inbox/a.md', state: 'changed' }]);
        expect(w.disk.get('0 Inbox/a.md')).toMatch(/aio-later: "?2099-01-05/);
    });
    it('a protected note says it is protected, not that filing failed', async () => {
        const w = new World();
        w.add('Private/a.md', '---\naio-later: 2099-01-05\n---\nx\n');
        const r = await bringBack(w.plugin({ protectedFolders: ['Private'] }) as never, ['Private/a.md']);
        expect(firstFailure(r)).toBe('protected-path');
        expect(w.disk.get('Private/a.md')).toContain('aio-later');
    });
    it('an Undo that could not write it is finished by a second Undo, without moving the note again', async () => {
        const f = createTFile('2 Areas/a.md') as { path: string };
        const files = new Map<string, unknown>([['2 Areas/a.md', f], ['0 Inbox', createTFolder('0 Inbox')]]);
        const renameFile = vi.fn(async (_f: unknown, to: string) => { files.delete(f.path); f.path = to; files.set(to, f); });
        const plugin = { settings: { protectedFolders: [], paraRoots: [], sweepInboxFolders: [], outputRoot: 'x' }, app: { vault: { getAbstractFileByPath: (p: string) => files.get(p) ?? null, read: async () => '' }, fileManager: { renameFile, trashFile: vi.fn() }, metadataCache: { resolvedLinks: {} } } };
        const putLater = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
        const deps: FilingDeps = { busy: () => false, leftOut: async () => false, undecided: async () => false, takeLater: async () => ({ ok: true, value: null }), putLater, moved: async () => undefined };
        const receipt: Receipt = { file: f as never, from: '0 Inbox/a.md', to: '2 Areas/a.md', later: '2099-01-01', renames: 0 };
        expect(await undoMove(plugin as never, receipt, deps)).toEqual({ ok: false, error: 'filing-undo-date' });
        expect(f.path).toBe('0 Inbox/a.md');
        expect((await undoMove(plugin as never, receipt, deps)).ok).toBe(true);
        expect(renameFile).toHaveBeenCalledTimes(1);
        expect(putLater).toHaveBeenCalledTimes(2);
        // Done: a third one is an ordinary refusal.
        expect((await undoMove(plugin as never, receipt, deps)).ok).toBe(false);
        // A date chosen between the two tries is not written over.
        receipt.dateOwed = true;
        plugin.app.vault.read = async () => '---\naio-later: 2099-05-05\n---\n';
        expect((await undoMove(plugin as never, receipt, deps)).ok).toBe(true);
        expect(putLater).toHaveBeenCalledTimes(2);
    });
});

describe('stopping a plain transcription', () => {
    const chunks = [0, 1, 2].map((i) => ({ path: `c${i}.mp3`, index: i, duration: 60, startTime: i * 60 }));
    const answer = { status: 200, headers: {}, json: { text: 'one two three four five six seven eight nine ten' }, text: '' };
    it('sends no further part once stopped', async () => {
        const stop = new AbortController();
        send.mockImplementation(async () => { stop.abort(); return answer; });
        const r = await transcribeChunkedAudio(chunks as never, { provider: 'openai', apiKey: 'k', signal: stop.signal });
        expect(r.success).toBe(false);
        expect(send).toHaveBeenCalledTimes(1);
    });
    it('sends nothing when it was stopped before', async () => {
        const r = await transcribeAudioFromData(new Uint8Array(10), 'a.mp3', { provider: 'openai', apiKey: 'k', signal: AbortSignal.abort() });
        expect(r.success).toBe(false);
        expect(send).not.toHaveBeenCalled();
    });
    it('without a signal every part is sent, as before', async () => {
        send.mockResolvedValue(answer);
        expect((await transcribeChunkedAudio(chunks as never, { provider: 'openai', apiKey: 'k' })).success).toBe(true);
        expect(send).toHaveBeenCalledTimes(3);
    });
});

describe('switching semantic search off', () => {
    it('attachment changes no longer reach the closed index', () => {
        const plugin = makePlugin();
        const store = { dispose: vi.fn(async () => undefined) };
        const unregister = vi.fn();
        Object.assign(plugin, { vectorStoreService: store, attachmentCoordinator: { unregister } });
        plugin.app.workspace.detachLeavesOfType = vi.fn() as never;
        (plugin as unknown as { teardownFeature(id: string): void }).teardownFeature('semantic-search');
        expect(unregister).toHaveBeenCalledWith(store);
    });
});

describe('records of a meeting note', () => {
    const proto = ProcessingRuntime.prototype as unknown as { settleRenames(this: unknown): Promise<void>; keepBrief(this: unknown, id: string, w: string, b: unknown): Promise<void>; briefStore(this: unknown, id: string): Promise<unknown>; briefStorePath(this: unknown, id: string): string };
    const meeting = (id: string): string => `---\naio-note-type: meeting\naio-meeting-id: ${id}\n---\nx\n`;

    it('a filing whose journal could not be saved is put right at the next start', async () => {
        const id = '5a6c7129-3898-49d1-9037-84f268a5ddb5';
        const journal = { v: 1, entries: { p1: { plaudId: 'p1', meetingId: id, stage: 'written', notePath: '0 Inbox/a.md' } } };
        const save = vi.fn(async () => ok(undefined));
        const followed = vi.fn();
        const files: Record<string, string> = { '2 Areas/a.md': meeting(id) };
        const self = { renamePorts: () => ({}), entries: () => Object.values(journal.entries), store: { get: () => journal, save }, deps: { notePathMoved: followed, plaudLedger: () => ({ entries: { p1: { state: 'imported', path: '2 Areas/a.md' } } }) }, vault: { readText: async (p: string) => ok(files[p] ?? null) } };
        await proto.settleRenames.call(self);
        expect(journal.entries.p1.notePath).toBe('2 Areas/a.md');
        expect(save).toHaveBeenCalledTimes(1);
        expect(followed).not.toHaveBeenCalled();
    });

    it('stored briefs that cannot be read right now are not overwritten; damaged ones are replaced', async () => {
        const write = vi.fn(async () => undefined);
        const make = (read: () => Promise<string>) => ({ briefStore: proto.briefStore, briefStorePath: proto.briefStorePath, plugin: { manifest: { dir: 'p' }, app: { vault: { adapter: { exists: async () => true, read, write } } } } });
        await proto.keepBrief.call(make(async () => { throw new Error('locked'); }), 'm', 'w', {});
        expect(write).not.toHaveBeenCalled();
        await proto.keepBrief.call(make(async () => '{"v":1,'), 'm', 'w', {});
        expect(write).toHaveBeenCalledTimes(1);
        // One read only: a read that fails can never be followed by a write that starts an empty store.
        write.mockClear();
        let reads = 0;
        await proto.keepBrief.call(make(async () => { if (reads++ === 0) throw new Error('locked'); return 'x'; }), 'm', 'w', {});
        expect(write).not.toHaveBeenCalled();
    });
});

describe('building the search index', () => {
    const make = () => {
        const app = new App();
        app.vault.getMarkdownFiles = vi.fn().mockReturnValue(['a.md', 'b.md', 'c.md'].map((p) => createTFile(p)));
        const service = new VectorStoreService(app as never, { ...DEFAULT_SETTINGS }, {} as never);
        const clear = vi.fn(async () => undefined);
        const steps: Array<() => void> = [];
        const seen: string[] = [];
        Object.assign(service, { vectorStore: { clear, save: async () => undefined, dispose: async () => undefined, getMetadata: async () => null }, embeddingService: {}, loadPromise: null, hasWarnedIndexVersion: true, ensureIndexLoaded: async () => undefined,
            indexNoteInternal: (f: { path: string }) => { seen.push(f.path); return new Promise<boolean>((r) => { steps.push(() => r(true)); }); } });
        const drain = async (): Promise<void> => { await tick(); while (steps.length > 0) { steps.shift()!(); await tick(); } };
        return { service, clear, steps, seen, drain };
    };
    it('a second Build joins the one that runs', async () => {
        const { service, clear, seen, drain } = make();
        const both = Promise.all([service.rebuildVault(), service.rebuildVault()]);
        await drain();
        expect(await both).toEqual([{ indexed: 3, failed: 0 }, { indexed: 3, failed: 0 }]);
        expect(clear).toHaveBeenCalledTimes(1);
        expect(seen).toHaveLength(3);
        expect(service.isCurrentlyIndexing()).toBe(false);
    });
    it('a rebuild after the model changed stops the old one and covers every note', async () => {
        const { service, seen, steps, drain } = make();
        const old = service.rebuildVault();
        await tick();
        steps.shift()!();
        await tick();
        await service.updateEmbeddingService({} as never, true);
        const fresh = service.rebuildVault();
        await drain();
        expect(await old).toMatchObject({ stopped: true });
        expect(await fresh).toEqual({ indexed: 3, failed: 0 });
        expect(seen).toEqual(['a.md', 'b.md', 'a.md', 'b.md', 'c.md']);
        expect(service.isCurrentlyIndexing()).toBe(false);
    });
    it('a run that fails does not block the next one', async () => {
        const { service, drain } = make();
        Object.assign(service, { ensureIndexLoaded: vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(undefined) });
        await expect(service.rebuildVault()).rejects.toThrow('x');
        const next = service.rebuildVault();
        await drain();
        expect(await next).toEqual({ indexed: 3, failed: 0 });
    });
    it('emptying the index stops the run', async () => {
        const { service, seen, drain } = make();
        const run = service.indexVault();
        await tick();
        await service.clearIndex();
        await drain();
        expect(await run).toMatchObject({ stopped: true });
        expect(seen).toHaveLength(1);
    });
});

describe('fetching newsletters', () => {
    it('a second fetch does not start while one runs, and can afterwards, also after a failure', async () => {
        const plugin = makePlugin();
        const held = gate();
        const first = plugin.runNewsletterFetchAlone(async () => { await held.wait; return 1; });
        const second = vi.fn(async () => 2);
        expect(await plugin.runNewsletterFetchAlone(second)).toBeNull();
        expect(second).not.toHaveBeenCalled();
        held.open();
        expect(await first).toBe(1);
        await expect(plugin.runNewsletterFetchAlone(async () => { throw new Error('x'); })).rejects.toThrow('x');
        expect(await plugin.runNewsletterFetchAlone(second)).toBe(2);
    });
});

describe('related notes', () => {
    it('a slow search for the note before does not replace the list of the open one', async () => {
        const held = gate();
        let active = note('a.md');
        active.extension = 'md';
        const b = Object.assign(note('b.md'), { extension: 'md' });
        const drawn: string[] = [];
        const self = Object.assign(Object.create(RelatedNotesView.prototype) as object, {
            searchToken: 0, state: { results: [] as string[], isLoading: false, folderScope: null, scopePinned: false },
            plugin: { settings: { ...DEFAULT_SETTINGS, featureFlags: { 'semantic-search': true } }, embeddingService: {}, vectorStore: {}, t: {} },
            app: { workspace: { getActiveFile: () => active }, vault: { cachedRead: async () => 'words' } },
            initializeRAGService(this: { ragService: unknown }) { this.ragService = { getRelatedNotes: async (f: TFile) => { if (f.path === 'a.md') await held.wait; return [`for ${f.path}`]; } }; },
            renderLoadingState: () => undefined, renderScopedEmptyState: () => undefined, renderEmptyState: () => undefined, renderDisabledState: (m: string) => { drawn.push(m); }, renderErrorState: () => { drawn.push('error'); },
            renderResults(this: { state: { results: string[] } }) { drawn.push(...this.state.results); },
        }) as unknown as { updateRelatedNotes(force?: boolean): Promise<void>; state: { isLoading: boolean } };
        const first = self.updateRelatedNotes();
        await tick();
        active = b;
        await self.updateRelatedNotes();
        held.open();
        await first;
        expect(drawn).toEqual(['for b.md']);
        expect(self.state.isLoading).toBe(false);
        // Something that is not a note, then back: the list is drawn again instead of "no note open" staying.
        active = Object.assign(note('c.canvas'), { extension: 'canvas' });
        await self.updateRelatedNotes();
        active = b;
        await self.updateRelatedNotes();
        expect(drawn).toEqual(['for b.md', 'for b.md']);
        await self.updateRelatedNotes();
        expect(drawn).toHaveLength(2);
    });
});

describe('the settings files', () => {
    it('a load that a change overtook does not become the cache', async () => {
        const service = new ConfigurationService({ vault: { getAbstractFileByPath: () => null } } as never, 'C');
        const held = gate();
        let n = 0;
        Object.assign(service, { loadTaxonomyFromFile: async () => { const mine = ++n; if (mine === 1) await held.wait; return { themes: [], disciplines: [{ name: `v${mine}` }] }; } });
        const stale = service.getTaxonomy();
        await tick();
        service.invalidateCache();
        held.open();
        await stale;
        expect((await service.getTaxonomy()).disciplines[0].name).toBe('v2');
    });
});

describe('settings that belong together', () => {
    it('a change waits for the one before it, also when that one fails', async () => {
        const plugin = {} as never;
        const held = gate();
        const steps: string[] = [];
        const first = inTurn(plugin, 'k', async () => { steps.push('first'); await held.wait; steps.push('first back'); throw new Error('disk'); });
        const second = inTurn(plugin, 'k', async () => { steps.push('second'); });
        const failed = expect(first).rejects.toThrow('disk');
        await tick();
        expect(steps).toEqual(['first']);
        held.open();
        await failed;
        await second;
        expect(steps).toEqual(['first', 'first back', 'second']);
    });
});

describe('leaving research while it reads the sources', () => {
    it('starts no source once stopped, not even in the same group, and no paid try after the free one', async () => {
        const stop = new AbortController();
        const orch = new ResearchOrchestrator({ getProvider: () => null } as never, { settings: {}, secretStorageService: { getSecret: vi.fn() } } as never);
        const paid = vi.fn(async () => '<p>x</p>');
        const free = vi.fn(async () => { stop.abort(); return null; });
        Object.assign(orch, { fetchWithReadability: free, webUnlocker: { isConfigured: async () => true, fetchHTML: paid }, scrapingBrowser: { isConfigured: async () => true, fetchHTML: paid } });
        await orch.extractSources(['1', '2', '3'], [], 'q', undefined, undefined, async () => true, stop.signal);
        expect(free).toHaveBeenCalledTimes(1);
        expect(paid).not.toHaveBeenCalled();
    });

    it('reads no further source', async () => {
        const stop = new AbortController();
        const orch = new ResearchOrchestrator({ getProvider: () => null } as never, { settings: {}, secretStorageService: { getSecret: vi.fn() } } as never);
        const fetched: string[] = [];
        Object.assign(orch, { fetchContent: async (url: string) => { fetched.push(url); stop.abort(); return { content: 'words', method: 'readability' }; } });
        const out = await orch.extractSources(['1', '2', '3', '4', '5'], [], 'q', undefined, undefined, undefined, stop.signal);
        expect(fetched).toEqual(['1']);
        expect(out).toEqual([]);
    });
});

describe('every setting, saved the ordinary way', () => {
    /** The real save step, with a disk that fails as often as asked. Applying the settings is left out. */
    const world = (failures: number) => {
        const plugin = makePlugin();
        const disk: { now: Record<string, unknown> } = { now: {} };
        let left = failures;
        Object.assign(plugin, {
            loadData: async () => ({ ...disk.now }),
            saveData: async (data: Record<string, unknown>) => { await tick(); if (left > 0) { left--; throw new Error('locked'); } disk.now = structuredClone(data); },
            applySavedSettings: async () => ({ failed: [] }),
        });
        return { plugin, disk };
    };
    beforeEach(() => { __resetChainForTests(); vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('a save that waits does not store the value the failed one before it puts back', async () => {
        const { plugin, disk } = world(1);
        const s = plugin.settings;
        const was = s.maxTags;
        const first = (async () => { s.maxTags = 99; try { await plugin.saveSettings(); } catch { s.maxTags = was; } })();
        s.debugMode = true;
        const second = plugin.saveSettings();
        await vi.advanceTimersByTimeAsync(10);
        await Promise.all([first, second]);
        expect(disk.now).toMatchObject({ maxTags: was, debugMode: true });
    });

    it('a control that ignores the result is saved a moment later', async () => {
        const { plugin, disk } = world(1);
        plugin.settings.maxTags = 7;
        await expect(plugin.saveSettings()).rejects.toThrow('locked');
        expect(disk.now).toEqual({});
        await vi.advanceTimersByTimeAsync(1100);
        expect(disk.now).toMatchObject({ maxTags: 7 });
    });

    it('a disk that stays locked is tried once more and no further, and nothing is written after unloading', async () => {
        const { plugin } = world(99);
        const write = vi.spyOn(plugin as unknown as { saveData(d: unknown): Promise<void> }, 'saveData');
        await expect(plugin.saveSettings()).rejects.toThrow('locked');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(write).toHaveBeenCalledTimes(2);
        await expect(plugin.saveSettings()).rejects.toThrow('locked');
        Object.assign(plugin, { unloaded: true });
        await vi.advanceTimersByTimeAsync(10_000);
        expect(write).toHaveBeenCalledTimes(3);
    });

    it('a service that does not start again is not a failed save', async () => {
        const { plugin, disk } = world(0);
        delete (plugin as unknown as Record<string, unknown>).applySavedSettings;
        const timer = vi.fn();
        Object.assign(plugin, { initializeLLMService: async () => { throw new Error('no service'); }, startNewsletterScheduler: timer });
        plugin.settings.maxTags = 8;
        plugin.settings.newsletterAutoFetchIntervalMins += 1;
        await plugin.saveSettings();
        expect(disk.now).toMatchObject({ maxTags: 8 });
        // The parts after it are applied all the same.
        expect(timer).toHaveBeenCalledTimes(1);
        // A timer that did not restart is tried again by the next save, and then no more.
        plugin.settings.newsletterAutoFetchIntervalMins += 1;
        timer.mockImplementationOnce(() => { throw new Error('timer'); });
        for (let i = 0; i < 3; i++) await plugin.saveSettings();
        expect(timer).toHaveBeenCalledTimes(3);
    });

    it('putting back leaves alone what someone else changed since', () => {
        const s = { ...DEFAULT_SETTINGS, maxTags: 9, debugMode: true };
        putBack(s, { maxTags: 8, debugMode: true }, { maxTags: 5, debugMode: false });
        expect(s).toMatchObject({ maxTags: 9, debugMode: false });
    });
});

describe('tagging several notes', () => {
    it('says how many were not tagged and why', async () => {
        const plugin = makePlugin();
        Object.assign(plugin, { analyzeAndTagNote: async (f: TFile) => (f.path === 'bad.md' ? { success: false, message: 'The key was refused' } : { success: true, message: 'ok' }), handleTagUpdateResult: () => undefined, suggestBackNovelDisciplines: async () => undefined });
        plugin.app.vault.read = vi.fn(async () => 'words') as never;
        clearMockNotices();
        await plugin.analyzeAndTagFiles([note('good.md'), note('bad.md')]);
        expect(mockNotices.at(-1)).toContain('1 not tagged. The first reason: The key was refused');
    });

    it('a stop during the last note adds no disciplines afterwards', async () => {
        const plugin = makePlugin();
        const suggest = vi.fn(async () => undefined);
        let stop = (): void => undefined;
        statusBar.onCancel = (f) => { stop = f; };
        Object.assign(plugin, { analyzeAndTagNote: async () => { stop(); return { success: true, message: 'ok' }; }, handleTagUpdateResult: () => undefined, suggestBackNovelDisciplines: suggest });
        plugin.app.vault.read = vi.fn(async () => 'words') as never;
        await plugin.analyzeAndTagFiles([note('last.md')]);
        expect(suggest).not.toHaveBeenCalled();
    });

    it('a stop that ends the request with an error is not reported as a failure', async () => {
        const plugin = makePlugin();
        let stop = (): void => undefined;
        statusBar.onCancel = (f) => { stop = f; };
        Object.assign(plugin, { analyzeAndTagNote: async () => { stop(); throw new Error('Aborted'); } });
        plugin.app.vault.read = vi.fn(async () => 'words') as never;
        clearMockNotices();
        await plugin.analyzeAndTagFiles([note('last.md')]);
        expect(mockNotices.filter((n) => n.startsWith('Error processing'))).toEqual([]);
    });
});
