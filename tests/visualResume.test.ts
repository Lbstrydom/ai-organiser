// @vitest-environment happy-dom
/**
 * Picture reading goes on after a restart: it starts when Obsidian knows the files and links, says when it has stopped
 * with PDFs left, counts each PDF once, and a question closed without an answer is not a "Not now".
 */
import { describe, it, expect, vi } from 'vitest';
import { VisualIndexService } from '../src/services/visualEmbedding/visualIndexService';
import { backfillWhenLinked } from '../src/services/visualEmbedding/visualStart';
import { createTFile } from './mocks/obsidian';

/** A vault whose links may not be known yet. */
function vault(notes: Record<string, string[]>) {
    const files = new Map(Object.entries(notes).flatMap(([n, pdfs]) => [n, ...pdfs]).map((p) => [p, createTFile(p)]));
    const state = { ready: false, linked: false, onReady: [] as Array<() => void>, onResolved: [] as Array<() => void>, read: new Set<string>() };
    const app = {
        vault: {
            getMarkdownFiles: () => state.linked ? Object.keys(notes).map((p) => files.get(p)) : [],
            getAbstractFileByPath: (p: string) => files.get(p) ?? null,
        },
        metadataCache: {
            getFileCache: (f: { path: string }) => state.linked ? { embeds: (notes[f.path] ?? []).map((link) => ({ link })) } : null,
            getFirstLinkpathDest: (link: string) => files.get(link) ?? null,
            on: (_: string, fn: () => void) => { state.onResolved.push(fn); return fn; },
            offref: (fn: () => void) => { state.onResolved = state.onResolved.filter((f) => f !== fn); },
        },
        workspace: { onLayoutReady: (fn: () => void) => { if (state.ready) fn(); else state.onReady.push(fn); } },
    };
    const purged: string[] = [];
    const repository = {
        needsRebuild: false,
        indexedPdfsOf: (n: string) => (n === 'a.md' ? ['one.pdf'] : []),
        getCacheEntry: (n: string, p: string) => (state.read.has(`${n}>${p}`) ? {} : undefined),
        purgeForHost: async (_: string, p: string) => { purged.push(p); return { ok: true }; },
    };
    const service = new VisualIndexService({ app, repository, queue: {}, pool: {}, isEnabled: () => true, isPaused: () => true } as never);
    return { app, state, service, purged, repository };
}

describe('reading after a restart', () => {
    it('waits for the layout, and looks again when the links are resolved', async () => {
        const { app, state, service } = vault({ 'a.md': ['one.pdf'] });
        const backfill = vi.spyOn(service, 'backfillVault');
        const looked = vi.spyOn(service, 'indexHostNote').mockResolvedValue({ ok: true, value: undefined });
        backfillWhenLinked(app as never, service, () => {}, () => true);
        expect(backfill).not.toHaveBeenCalled();
        state.ready = true;
        state.onReady.forEach((f) => f());
        expect(looked).not.toHaveBeenCalled(); // nothing is known yet, so the first look finds nothing
        state.linked = true;
        state.onResolved.forEach((f) => f());
        expect(backfill).toHaveBeenCalledTimes(2);
        await vi.waitFor(() => expect(looked).toHaveBeenCalledWith('a.md'));
        expect(state.onResolved).toHaveLength(0);
    });

    it('does not drop what was read for a note Obsidian has not read yet', async () => {
        const { service, purged } = vault({ 'a.md': ['one.pdf'] });
        await service.indexHostNote('a.md');
        expect(purged).toEqual([]);
    });

    it('looks again when it is asked while it runs', async () => {
        const { state, service } = vault({ 'a.md': ['one.pdf'] });
        state.linked = true;
        const index = vi.spyOn(service, 'indexHostNote').mockImplementation(async () => {
            if (index.mock.calls.length === 1) void service.backfillVault();
            return { ok: true, value: undefined };
        });
        await service.backfillVault();
        expect(index).toHaveBeenCalledTimes(2);
    });
});

describe('the count', () => {
    it('is per PDF, and a PDF is read when it is read for every note that shows it', () => {
        const { state, service } = vault({ 'a.md': ['one.pdf'], 'b.md': ['one.pdf', 'two.pdf'] });
        state.linked = true;
        state.read.add('a.md>one.pdf');
        expect(service.progress()).toEqual({ done: 0, total: 2 });
        state.read.add('b.md>one.pdf');
        expect(service.progress()).toEqual({ done: 1, total: 2 });
    });
});

describe('a PDF that is already on its way', () => {
    it('is not queued a second time', async () => {
        const { app, state, repository } = vault({ 'a.md': ['one.pdf'] });
        state.linked = true;
        const waiting = new Set<string>();
        const enqueueKeyed = vi.fn((key: string) => { waiting.add(key); return Promise.resolve(); });
        const handle = { detectFigurePages: async () => ({ pages: [{ page: 1 }], capped: false }), getPageText: async () => '' };
        const service = new VisualIndexService({
            app: { ...app, vault: { ...app.vault, readBinary: async () => new ArrayBuffer(1) } }, repository,
            queue: { enqueueKeyed, has: (k: string) => waiting.has(k), removePath: () => {} },
            pool: { lease: async () => ({ ok: true, value: { handle, release: () => {} } }) },
            isEnabled: () => true, getIdentity: () => ({ backend: 'cohere-native', modelId: 'm', dim: 1 }), getMaxPagesPerAttachment: () => 5,
        } as never);
        await service.indexHostNote('a.md');
        await service.indexHostNote('a.md');
        expect(enqueueKeyed).toHaveBeenCalledTimes(1);
    });
});
