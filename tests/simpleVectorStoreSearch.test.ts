// @vitest-environment happy-dom
/** Search keeps only the best: the same answer as sorting everything, and the app is not held by one very long note. */
import { afterEach, expect, it, vi } from 'vitest';
import { SimpleVectorStore } from '../src/services/vector/simpleVectorStore';

afterEach(() => vi.restoreAllMocks());

/** The same numbers in every run. */
function random(seed: number): () => number {
    return () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 - 0.5; };
}

function filled(notes: number, pieces: number, size: number): { store: SimpleVectorStore; query: number[]; ready: Promise<void> } {
    const next = random(7);
    const vector = (): number[] => Array.from({ length: size }, next);
    const docs = Array.from({ length: notes * pieces }, (_unused, i) => {
        const filePath = `Note ${Math.floor(i / pieces)}.md`;
        return { id: `${filePath}-${i}`, filePath, content: `piece ${i}`, embedding: vector(), metadata: {} };
    });
    const store = new SimpleVectorStore();
    return { store, query: vector(), ready: store.upsert(docs as never) };
}

it.each([1, 5, 60, 5000])('the best %i are those of a full sort', async (topK) => {
    const { store, query, ready } = filled(40, 50, 8);
    await ready;
    const all = await store.search(query, 1e6);
    expect(all.length).toBeGreaterThan(500);
    expect(all.every((hit, i) => i === 0 || hit.score <= all[i - 1].score)).toBe(true);
    expect((await store.search(query, topK)).map((hit) => hit.document.id)).toEqual(all.slice(0, topK).map((hit) => hit.document.id));
});

it('rests inside one very long note', async () => {
    const { store, query, ready } = filled(1, 2000, 4);
    await ready;
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 50));
    const rest = vi.spyOn(window, 'setTimeout');
    await store.search(query, 5);
    expect(rest.mock.calls.length).toBeGreaterThanOrEqual(7);
});
