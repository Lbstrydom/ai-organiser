/** "Similar notes are here": the vote, the query vector, and the store read (stored embeddings only, at most two searches). */
import { describe, it, expect, vi } from 'vitest';
import { voteFolders, queryVector, similarNotesFor, FIRST_FETCH, SECOND_FETCH, MAX_OWN_CHUNKS } from '../src/services/filing/similarFolders';
import { mergeSuggestions } from '../src/services/filing/suggestFolders';
import type { IVectorStore, VectorDocument } from '../src/services/vector/types';

const n = (path: string, score = 0.5) => ({ path, score });
const allowed = new Set(['2 Areas/Infra/Sites', '3 Reference/Markets', '1 Projects/Bridge']);

describe('voteFolders', () => {
    it('offers a folder holding three of the nearest notes, best first', () => {
        const near = [n('2 Areas/Infra/Sites/a.md', 0.9), n('3 Reference/Markets/b.md', 0.8), n('2 Areas/Infra/Sites/c.md'), n('2 Areas/Infra/Sites/d.md'), n('1 Projects/Bridge/e.md')];
        expect(voteFolders(near, allowed)).toEqual([{ folder: '2 Areas/Infra/Sites', count: 3 }]);
    });

    it('offers two notes only when no other folder has more than one', () => {
        expect(voteFolders([n('3 Reference/Markets/a.md'), n('3 Reference/Markets/b.md'), n('1 Projects/Bridge/c.md')], allowed)).toEqual([{ folder: '3 Reference/Markets', count: 2 }]);
        expect(voteFolders([n('3 Reference/Markets/a.md'), n('3 Reference/Markets/b.md'), n('1 Projects/Bridge/c.md'), n('1 Projects/Bridge/d.md')], allowed)).toEqual([]);
    });

    it('a single note is never a suggestion, and notes outside the allowed folders do not count', () => {
        expect(voteFolders([n('3 Reference/Markets/a.md')], allowed)).toEqual([]);
        expect(voteFolders([n('Secret/a.md'), n('Secret/b.md'), n('Secret/c.md')], allowed)).toEqual([]);
    });

    it('only the ten nearest take part', () => {
        const near = [...Array.from({ length: 10 }, (_, i) => n(`1 Projects/Bridge/x${i}.md`)), n('3 Reference/Markets/a.md'), n('3 Reference/Markets/b.md'), n('3 Reference/Markets/c.md')];
        expect(voteFolders(near, allowed).map((v) => v.folder)).toEqual(['1 Projects/Bridge']);
    });
});

const doc = (filePath: string, chunkIndex: number, embedding?: number[], attachment = false): VectorDocument => ({
    id: `${filePath}-${chunkIndex}`, filePath, chunkIndex, content: '', embedding,
    metadata: { title: '', createdTime: 0, modifiedTime: 0, contentHash: '', wordCount: 0, tokens: 0, ...(attachment ? { sourceAttachment: { name: 'a', path: 'a', contentHash: '' } } : {}) },
});

describe('queryVector', () => {
    it('averages the body chunks and skips attachment chunks', () => {
        expect(queryVector([doc('a.md', 0, [1, 0]), doc('a.md', 1, [0, 1]), doc('a.md', 2, [9, 9], true)])).toEqual([0.5, 0.5]);
    });
    it('none, or vectors of different lengths, give nothing', () => {
        expect(queryVector([doc('a.md', 0)])).toBeNull();
        expect(queryVector([doc('a.md', 0, [1, 0]), doc('a.md', 1, [1])])).toBeNull();
    });
    it('reads at most the first chunks', () => {
        const many = Array.from({ length: MAX_OWN_CHUNKS + 5 }, (_, i) => doc('a.md', i, [i < MAX_OWN_CHUNKS ? 1 : 1000]));
        expect(queryVector(many)).toEqual([1]);
    });
});

function store(own: VectorDocument[], hits: (topK: number) => Array<{ document: VectorDocument; score: number }>): IVectorStore & { search: ReturnType<typeof vi.fn>; searchByContent: ReturnType<typeof vi.fn> } {
    return {
        getDocumentsByFile: vi.fn(async () => own),
        search: vi.fn(async (_v: number[], topK: number, filter?: (d: VectorDocument) => boolean) => hits(topK).filter((h) => !filter || filter(h.document))),
        searchByContent: vi.fn(),
    } as never;
}

describe('similarNotesFor', () => {
    it('uses the stored vectors: no embedding is made, the note itself is left out, each note once at its best score', async () => {
        const s = store([doc('0 Inbox/me.md', 0, [1, 0])], () => [
            { document: doc('0 Inbox/me.md', 0, [1, 0]), score: 1 },
            { document: doc('3 Reference/Markets/a.md', 0), score: 0.7 },
            { document: doc('3 Reference/Markets/a.md', 1), score: 0.9 },
            { document: doc('Secret/x.md', 0), score: 0.95 },
        ]);
        expect(await similarNotesFor(s, '0 Inbox/me.md', allowed)).toEqual([{ path: '3 Reference/Markets/a.md', score: 0.9 }]);
        expect(s.searchByContent).not.toHaveBeenCalled();
        // Fewer than ten notes: the one wider search ran too, and no third
        expect(s.search).toHaveBeenCalledTimes(2);
    });

    it('searches once more, wider, when one note filled the first page, and never a third time', async () => {
        const page = (k: number) => Array.from({ length: k }, (_, i) => ({ document: doc('3 Reference/Markets/a.md', i), score: 0.5 }));
        const s = store([doc('me.md', 0, [1])], page);
        await similarNotesFor(s, 'me.md', allowed);
        expect(s.search.mock.calls.map((c) => c[1])).toEqual([FIRST_FETCH, SECOND_FETCH]);
    });

    it('a short filtered first page still gets the one wider search', async () => {
        const s = store([doc('me.md', 0, [1])], (k) => (k === FIRST_FETCH ? [{ document: doc('3 Reference/Markets/a.md', 0), score: 0.5 }] : Array.from({ length: 12 }, (_, i) => ({ document: doc(`3 Reference/Markets/n${i}.md`, 0), score: 0.5 }))));
        expect(await similarNotesFor(s, 'me.md', allowed)).toHaveLength(10);
        expect(s.search).toHaveBeenCalledTimes(2);
    });

    it('an empty filtered first page still gets the one wider search', async () => {
        const s = store([doc('me.md', 0, [1])], (k) => (k === FIRST_FETCH ? [] : [1, 2, 3].map((i) => ({ document: doc(`3 Reference/Markets/n${i}.md`, 0), score: 0.5 }))));
        expect(await similarNotesFor(s, 'me.md', allowed)).toHaveLength(3);
        expect(s.search).toHaveBeenCalledTimes(2);
    });

    it('a note that is not indexed gets nothing, and a failing store gives nothing', async () => {
        expect(await similarNotesFor(store([], () => []), 'me.md', allowed)).toEqual([]);
        const broken = { getDocumentsByFile: async () => { throw new Error('x'); } } as never;
        expect(await similarNotesFor(broken, 'me.md', allowed)).toEqual([]);
        expect(await similarNotesFor(null, 'me.md', allowed)).toEqual([]);
    });
});

describe('mergeSuggestions', () => {
    it('keeps the rule suggestions first, adds similar folders once, at most three', () => {
        const rules = [{ folder: 'A', reason: 'project' as const }, { folder: 'B', reason: 'title' as const }];
        expect(mergeSuggestions(rules, [{ folder: 'B', count: 3 }, { folder: 'C', count: 3 }, { folder: 'D', count: 4 }])).toEqual([...rules, { folder: 'C', reason: 'similar', count: 3 }]);
        expect(mergeSuggestions([], [])).toEqual([]);
    });
});
