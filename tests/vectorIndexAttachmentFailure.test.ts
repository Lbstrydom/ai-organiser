/**
 * A failed attachment collection is not "no attachments": the note's words are re-indexed,
 * the attachment documents already stored stay, and the note is left to be retried.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));
vi.mock('../src/services/vector/voyVectorStore', () => ({ VoyVectorStore: class {} }));

const collectSpy = vi.hoisted(() => vi.fn());
vi.mock('../src/services/vector/attachmentTextIndexer', async () => {
    const actual = await vi.importActual<typeof import('../src/services/vector/attachmentTextIndexer')>('../src/services/vector/attachmentTextIndexer');
    return { ...actual, collectAttachmentChunks: (...args: unknown[]) => collectSpy(...args) };
});

import { makeHarness } from './helpers/excalidrawIndexHarness';
import { drawingNote } from './helpers/excalidrawFixture';

const PATH = 'Notes/WithDoc.md';
const withAttachment = {
    ok: true,
    value: {
        chunks: [{ id: `${PATH}::att::Report.docx#0`, content: 'attachment text', attachment: { path: 'Report.docx', name: 'Report', contentHash: 'h1' } }],
        skipped: [],
    },
};
const failed = { ok: false, error: 'attachment-collect-failed: boom' };

beforeEach(() => { collectSpy.mockReset(); });

async function indexedOnce() {
    const h = makeHarness({ indexAttachmentText: true });
    collectSpy.mockResolvedValueOnce(withAttachment);
    const file = h.setNote(PATH, 'first words ![[Report.docx]]');
    await h.service.indexNote(file as never);
    return { h, file };
}
const contents = (h: ReturnType<typeof makeHarness>) => (h.docs.get(PATH) ?? []).map((d) => d.content).sort();

describe('indexer: failed attachment collection on a note with words', () => {
    it('replaces the text, keeps the attachment documents and records no identity', async () => {
        const { h, file } = await indexedOnce();
        collectSpy.mockResolvedValue(failed);
        h.setNote(PATH, 'second words ![[Report.docx]]');
        await h.service.indexNote(file as never);

        expect(contents(h)).toEqual(['attachment text', 'second words ![[Report.docx]]']);
        expect(h.hashes.has(PATH)).toBe(false);
    });

    it('retries a wordless drawing whose forced re-index failed', async () => {
        const h = makeHarness({ indexAttachmentText: true });
        collectSpy.mockResolvedValueOnce(withAttachment);
        const file = h.setNote('Drawings/OnlyAtt.excalidraw.md', drawingNote({ elements: [], embeds: ['f1: [[Report.docx]]'] }));
        await h.service.indexNote(file as never);
        expect(h.hashes.has(file.path)).toBe(true);

        collectSpy.mockResolvedValue(failed);
        await h.service.forceReindexNote(file as never);
        expect(h.hashes.has(file.path)).toBe(false);
        await h.service.indexNote(file as never);
        expect(collectSpy).toHaveBeenCalledTimes(3);
    });

    it('retries after a forced re-index of an unchanged note fails', async () => {
        const { h, file } = await indexedOnce();
        collectSpy.mockResolvedValueOnce(failed);
        await h.service.forceReindexNote(file as never);
        expect(contents(h)).toContain('attachment text');

        collectSpy.mockResolvedValue({ ok: true, value: { chunks: [], skipped: [] } });
        await h.service.indexNote(file as never);
        expect(collectSpy).toHaveBeenCalledTimes(3);
        expect(contents(h)).toEqual(['first words ![[Report.docx]]']);
        expect(h.hashes.has(PATH)).toBe(true);
    });
});
