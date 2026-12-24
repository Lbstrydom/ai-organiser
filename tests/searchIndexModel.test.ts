/** An index holds the vectors of one model: with another one no text is sent, nothing is stored and nothing is found. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));
vi.mock('voy-search/voy_search_bg.wasm', async () => ({ default: (await import('node:fs')).readFileSync('node_modules/voy-search/voy_search_bg.wasm') }));

import { en } from '../src/i18n/en';
import { searchProblem } from '../src/services/embeddings/embeddingUnavailable';
import { SimpleVectorStore } from '../src/services/vector/simpleVectorStore';
import { Platform } from './mocks/obsidian';
import { CLOUD, LOCAL, makeIndex, olderIndex, type FakeModel } from './helpers/searchIndexHarness';

const OTHER: FakeModel = { ...CLOUD, model: 'other-model' };
beforeEach(() => { Platform.isMobile = false; });

async function builtIndex(model: FakeModel) {
    const h = makeIndex();
    h.setNote('a.md', 'Apples and pears.');
    await h.start(model);
    await h.service.indexVault();
    return h;
}

describe('an index that says which model made it', () => {
    it.each([['this computer after a company', CLOUD, LOCAL], ['a company after this computer', LOCAL, CLOUD], ['another model of the same size', CLOUD, OTHER]])(
        '%s: nothing is sent, stored or found, and the notes stay as they were', async (_name, first, second) => {
            const h = await builtIndex(first);
            await h.restart(second);
            h.sent.length = 0;
            h.setNote('b.md', 'Bananas.');
            h.setNote('a.md', 'Apples, changed.');
            const run = await h.service.indexVault();
            expect(run).toEqual({ indexed: 0, failed: 2 });
            expect(await h.search('apples')).toEqual([]);
            expect(await h.store.searchByContent('apples', h.serviceFor(second) as never)).toEqual([]);
            expect(h.sent).toEqual([]);
            expect(await h.store.getDocumentsByFile('b.md')).toEqual([]);
            expect((await h.store.getDocumentsByFile('a.md')).map((d) => d.content)).toEqual(['Apples and pears.']);
            expect(h.service.madeByOtherModel).toBe(true);
        });

    it('works again with the first model, and a build takes the new one', async () => {
        const h = await builtIndex(CLOUD);
        await h.restart(LOCAL);
        await h.restart(CLOUD);
        expect(h.service.madeByOtherModel).toBe(false);
        expect(await h.search('apples')).toEqual(['a.md']);
        await h.restart(LOCAL);
        await h.service.rebuildVault();
        expect(h.service.madeByOtherModel).toBe(false);
        expect(await h.search('apples')).toEqual(['a.md']);
    });

    it('a renamed note keeps its place in the index', async () => {
        const h = await builtIndex(CLOUD);
        await h.restart(LOCAL);
        h.files.delete('a.md');
        h.setNote('c.md', 'Apples and pears.');
        await h.service.renameNote('a.md', 'c.md');
        expect(await h.store.getDocumentsByFile('c.md')).toHaveLength(1);
    });

    it('vectors that were asked for before another service took over are not stored', async () => {
        const h = await builtIndex(CLOUD);
        await h.service.clearIndex();
        const real = h.app.vault.read;
        h.app.vault.read = async (f: { path: string }) => { await h.service.updateEmbeddingService(h.serviceFor(LOCAL) as never, false); return real(f); };
        await h.service.indexVault();
        expect((await h.store.getMetadata()).totalDocuments).toBe(0);
        h.app.vault.read = real;
        expect((await h.service.indexVault()).indexed).toBe(1);
        expect((await h.store.getMetadata()).builtWith).toBe('local-onnx/local-model');
    });

    it('the windows say why, and what to do', async () => {
        const h = await builtIndex(CLOUD);
        await h.restart(LOCAL);
        const plugin = { t: en, embeddingKeyMissing: false, embeddingService: {}, vectorStoreService: h.service } as never;
        expect(searchProblem(plugin, 'other')).toContain(en.guidance['search-index-other-model'].message);
        await h.restart(CLOUD);
        expect(searchProblem({ ...(plugin as object), vectorStoreService: h.service } as never, 'other')).toBeNull();
    });
});

it('the same model name with another vector size is another model', async () => {
    const h = await builtIndex(CLOUD);
    await h.restart({ ...CLOUD, size: 6 });
    h.sent.length = 0;
    expect(await h.search('apples')).toEqual([]);
    expect(h.service.madeByOtherModel).toBe(true);
    h.setNote('new.md', 'Something new.');
    await h.service.indexVault();
    expect(h.sent).toHaveLength(1);
});

it('the number of notes follows a removal, in both stores', async () => {
    const h = await builtIndex(CLOUD);
    const before = (await h.store.getMetadata()).totalNotes;
    await h.store.removeFile('a.md');
    expect((await h.store.getMetadata()).totalNotes).toBe(before - 1);
    const simple = new SimpleVectorStore();
    const doc = (path: string) => ({ id: `${path}-0`, filePath: path, chunkIndex: 0, content: 'x', embedding: [1], metadata: {} as never });
    await simple.upsert([doc('a.md'), doc('b.md')]);
    await simple.removeFile('a.md');
    expect((await simple.getMetadata()).totalNotes).toBe(1);
});

describe('an index of an older version, which does not say it', () => {
    it('keeps working with vectors of the same size, and says it from then on', async () => {
        const h = await olderIndex({ 'a.md': 'Apples and pears.' });
        await h.start(CLOUD);
        expect(await h.search('apples')).toEqual(['a.md']);
        expect((await h.store.getMetadata()).builtWith).toBe('openai/cloud-model');
    });

    it('a search alone is enough to keep the model on disk', async () => {
        const h = await olderIndex({ 'a.md': 'Apples and pears.' });
        await h.start(CLOUD);
        await h.store.searchByContent('apples', h.serviceFor(CLOUD) as never);
        await h.service.saveIndex();
        await h.start(CLOUD);
        expect((await h.store.getMetadata()).builtWith).toBe('openai/cloud-model');
    });

    it('takes nothing of another size: the first answer shows it, and after that nothing is sent', async () => {
        const h = await olderIndex({ 'a.md': 'Apples and pears.' });
        await h.start(LOCAL);
        h.setNote('b.md', 'Bananas.');
        h.setNote('c.md', 'Cherries.');
        await h.service.indexVault();
        expect(h.sent).toHaveLength(1);
        expect(h.service.madeByOtherModel).toBe(true);
        expect((await h.store.getMetadata()).totalDocuments).toBe(1);
        expect(await h.search('apples')).toEqual([]);
        expect(h.sent).toHaveLength(1);
        expect((await h.store.getMetadata()).builtWith).toBeUndefined();
    });

    it('takes notes in again whose vectors came from this computer', async () => {
        const h = await olderIndex({ 'a.md': 'Apples and pears.', 'b.md': 'Bananas.', 'c.md': 'Cherries.' });
        h.editMeta((d) => { for (const [, doc] of d.documents) if (doc.filePath === 'b.md') doc.embedding = [1, 0, 0, 0]; });
        await h.start(CLOUD);
        await h.search('apples');
        await h.service.indexVault();
        expect(h.texts().filter((t) => t.includes('Bananas.'))).toHaveLength(1);
        expect(h.texts().some((t) => t.includes('Cherries.'))).toBe(false);
        expect((await h.store.getDocumentsByFile('b.md'))[0].embedding).toHaveLength(CLOUD.size);
    });

    it('a version without this rule that builds a shared index again leaves no false record', async () => {
        const h = await builtIndex(CLOUD);
        await h.store.save();
        // What an older version writes when it empties an index: a new record without the facts it does not know.
        h.editMeta((d) => { d.metadata = { totalDocuments: 1, totalNotes: 1, lastUpdated: 1, embeddingDims: 8, embeddingModel: 'x', version: d.metadata.version }; });
        await h.start(OTHER);
        expect(h.service.madeByOtherModel).toBe(false);
        expect(await h.search('apples')).toEqual(['a.md']);
    });
});

it('the in-memory index of a phone follows the same rule', async () => {
    const store = new SimpleVectorStore();
    const h = makeIndex();
    expect(await store.confirmModel(h.serviceFor(CLOUD) as never, new Array(8).fill(1))).toBe(true);
    await store.upsert([{ id: 'a-0', filePath: 'a.md', chunkIndex: 0, content: 'x', embedding: new Array(8).fill(1), metadata: {} as never }]);
    expect(await store.searchByContent('x', h.serviceFor(LOCAL) as never)).toEqual([]);
    expect(h.sent).toEqual([]);
    expect(await store.searchByContent('x', h.serviceFor(CLOUD) as never)).toHaveLength(1);
});
