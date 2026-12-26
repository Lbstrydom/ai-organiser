// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { SimpleVectorStore } from '../src/services/vector/simpleVectorStore';
import { VectorStoreService } from '../src/services/vector/vectorStoreService';
import { DEFAULT_SETTINGS, isKeptOutOfSearch } from '../src/core/settings';
import { RAGService } from '../src/services/ragService';
import type { VectorDocument } from '../src/services/vector/types';
import { TFile } from 'obsidian';

const doc = (filePath: string, over: Partial<VectorDocument['metadata']> = {}, i = 0): VectorDocument => ({
    id: `${filePath}-${i}`, filePath, chunkIndex: i, content: `words of ${filePath} ${i}`, embedding: new Float32Array([1, 0]),
    metadata: { title: 't', ...over } as VectorDocument['metadata'],
});
const embedding = { generateEmbedding: vi.fn(async () => ({ success: true, embedding: [1, 0] })), getModelInfo: () => ({ provider: 'openai', model: 'm', dimensions: 2 }), getModelName: () => 'm', getModelDimensions: () => 2 };

async function world(excluded: string[] = []) {
    const settings = { ...structuredClone(DEFAULT_SETTINGS), excludedFolders: excluded };
    const file = (path: string) => Object.assign(new TFile(), { path, basename: path, extension: 'md', stat: { mtime: 1, size: 1 } });
    const files = ['0 Inbox/a.md', '0 Inbox archive/b.md', 'Notes/c.md'].map(file);
    const app = { metadataCache: { resolvedLinks: { 'Notes/c.md': { '0 Inbox/s.pdf': 1 } } }, vault: { getMarkdownFiles: () => files, getAbstractFileByPath: () => null, getFileByPath: () => null, read: async () => 'body' } };
    const service = new VectorStoreService(app as never, settings, embedding as never);
    const store = new SimpleVectorStore();
    (service as unknown as { vectorStore: SimpleVectorStore }).vectorStore = store;
    await store.upsert([...files.map((f) => doc(f.path)), doc('Notes/c.md', { sourceAttachment: { name: 's', path: '0 Inbox/s.pdf', contentHash: 'h' } }, 1)]);
    const found = async () => (await service.search('words', 10)).map((r) => r.document.id).sort();
    return { settings, service, store, found };
}
const ALL = ['0 Inbox archive/b.md-0', '0 Inbox/a.md-0', 'Notes/c.md-0', 'Notes/c.md-1'];
const LEFT = ['0 Inbox archive/b.md-0', 'Notes/c.md-0'];

describe('a folder kept out after it was indexed', () => {
    it('is in no result from the moment the list changes, whole folder names only, its PDF text too', async () => {
        const { settings, found } = await world();
        expect(await found()).toEqual(ALL);
        settings.excludedFolders = ['0 Inbox/'];
        expect(await found()).toEqual(LEFT);
    });

    it('is left out of a search that was running when it was put on the list', async () => {
        const { settings, store } = await world();
        store.keptOut = (path) => isKeptOutOfSearch(settings, path);
        await store.upsert(Array.from({ length: 2000 }, (_, i) => doc('Notes/c.md', {}, i + 2)));
        let looks = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => (++looks < 3 ? 0 : looks * 100)); // it pauses only after the first note
        const running = store.search([1, 0], 3000);
        settings.excludedFolders = ['0 Inbox'];
        expect((await running).filter((r) => r.document.filePath.startsWith('0 Inbox/'))).toEqual([]);
        vi.restoreAllMocks();
    });

    it('leaves the index without asking an AI', async () => {
        const { settings, service, store } = await world();
        settings.excludedFolders = ['0 Inbox'];
        embedding.generateEmbedding.mockClear();
        await service.applyKeptOut();
        expect(embedding.generateEmbedding).not.toHaveBeenCalled();
        expect((await store.getDocumentsByFile('0 Inbox/a.md')).length).toBe(0);
        expect((await store.getDocumentsByFile('Notes/c.md')).map((d) => d.id)).toEqual(['Notes/c.md-0']);
    });

    it('does not push other hits out of the best ones', async () => {
        const { settings, service } = await world();
        settings.excludedFolders = ['0 Inbox'];
        expect(await service.search('words', 2)).toHaveLength(2);
    });

    it('is not taken in again when such a note changes', async () => {
        const { service, store } = await world(['0 Inbox']);
        await service.indexNote(Object.assign(new TFile(), { path: '0 Inbox/a.md', basename: 'a', extension: 'md' }));
        expect((await store.getDocumentsByFile('0 Inbox/a.md')).length).toBe(0);
    });

    it('is taken in again when taken off the list, the note that lost its PDF text too', async () => {
        const { settings, service } = await world();
        (service as unknown as { fileEventRefs: unknown[] }).fileEventRefs = [{}]; // notes are indexed as they change
        const taken = vi.spyOn(service, 'indexNote').mockResolvedValue(true);
        const again = vi.spyOn(service, 'forceReindexNote').mockResolvedValue(true);
        settings.indexAttachmentText = true;
        settings.excludedFolders = ['0 Inbox'];
        await service.applyKeptOut();
        expect(taken).not.toHaveBeenCalled();
        vi.useFakeTimers();
        settings.excludedFolders = [];
        await service.applyKeptOut();
        await vi.advanceTimersByTimeAsync(30_000);
        vi.useRealTimers();
        expect(taken.mock.calls.map(([f]) => f.path)).toEqual(['0 Inbox/a.md']);
        expect(again.mock.calls.map(([f]) => f.path)).toEqual(['Notes/c.md']);
    });

    it('sends nothing while the list is still being typed', async () => {
        vi.useFakeTimers();
        const { settings, service } = await world(['0 Inbox']);
        (service as unknown as { fileEventRefs: unknown[] }).fileEventRefs = [{}];
        const taken = vi.spyOn(service, 'indexNote').mockResolvedValue(true);
        await service.applyKeptOut();
        for (const typed of ['0 Inboxx', '0 Inbox']) {
            settings.excludedFolders = [typed];
            await service.applyKeptOut();
            await vi.advanceTimersByTimeAsync(1_000);
        }
        await vi.advanceTimersByTimeAsync(60_000);
        vi.useRealTimers();
        expect(taken).not.toHaveBeenCalled();
    });

    it('has no related notes of its own: its words are not sent as the question', async () => {
        const { service, store } = await world(['0 Inbox']);
        const asked = vi.spyOn(store, 'searchByContent');
        const rag = new RAGService(store, (service as unknown as { settings: never }).settings, embedding as never);
        expect(await rag.getRelatedNotes(Object.assign(new TFile(), { path: '0 Inbox/a.md', basename: 'a' }), 'secret words')).toEqual([]);
        expect(asked).not.toHaveBeenCalled();
    });

    it('is part of the next whole run once taken off the list', async () => {
        const { settings, service } = await world(['0 Inbox']);
        expect(service.notesToIndex().map((f) => f.path)).toEqual(['0 Inbox archive/b.md', 'Notes/c.md']);
        settings.excludedFolders = [];
        expect(service.notesToIndex()).toHaveLength(3);
    });
});
