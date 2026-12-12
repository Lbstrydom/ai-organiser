import { describe, it, expect } from 'vitest';
import { SimpleVectorStore } from '../src/services/vector/simpleVectorStore';
import type { VectorDocument } from '../src/services/vector/types';

function doc(filePath: string, chunkIndex: number, content: string, embedding?: number[]): VectorDocument {
    return {
        id: `${filePath}-${chunkIndex}`, filePath, chunkIndex, content, embedding,
        metadata: { title: filePath, createdTime: 0, modifiedTime: 0, contentHash: 'h', wordCount: 1, tokens: 1 },
    };
}

describe('SimpleVectorStore keeps documents and embeddings in step', () => {
    it('renameFile moves every chunk to the new id and leaves nothing under the old one', async () => {
        const store = new SimpleVectorStore();
        await store.upsert([doc('a.md', 0, 'alpha', [1, 0])]);
        await store.renameFile('a.md', 'b.md');

        expect(await store.getDocument('a.md-0')).toBeNull();
        expect((await store.getDocument('b.md-0'))?.filePath).toBe('b.md');
        const hits = await store.search([1, 0], 10);
        expect(hits.map((h) => h.document.id)).toEqual(['b.md-0']);
    });

    it('removing a renamed file leaves no orphaned vector behind', async () => {
        const store = new SimpleVectorStore();
        await store.upsert([doc('a.md', 0, 'alpha', [1, 0])]);
        await store.renameFile('a.md', 'b.md');
        await store.removeFile('b.md');

        const hits = await store.search([1, 0], 10);
        expect(hits).toEqual([]);
    });

    it('a replacement without an embedding is not scored with the previous revision vector', async () => {
        const store = new SimpleVectorStore();
        await store.upsert([doc('a.md', 0, 'old', [1, 0])]);
        // Vacuous-pass guard: the vector is found before the replacement.
        expect((await store.search([1, 0], 10)).length).toBe(1);

        await store.upsert([doc('a.md', 0, 'new')]);
        expect(await store.search([1, 0], 10)).toEqual([]);
        expect((await store.getDocument('a.md-0'))?.content).toBe('new');
    });
});
