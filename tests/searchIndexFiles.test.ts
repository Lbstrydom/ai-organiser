/** The search index on disk: small writes, a write that is cut off, two computers, the form of older versions, and a phone. */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import { cosineSimilarity } from '../src/services/vector/vectorMath';
import { SimpleVectorStore } from '../src/services/vector/simpleVectorStore';
import type { VectorDocument } from '../src/services/vector/types';
import { VisualIndexRepository } from '../src/services/visualEmbedding/visualIndexRepository';
import { Platform } from './mocks/obsidian';
import { makeIndex, olderIndex } from './helpers/searchIndexHarness';

type Harness = ReturnType<typeof makeIndex>;
const DAY = 24 * 3_600_000;
const parts = (h: Harness): string[] => [...h.disk.keys()].filter((p) => p.endsWith('.bin'));
const lists = (h: Harness): string[] => [...h.disk.keys()].filter((p) => /notes-[ab]\.json$/.test(p));
const savedAt = (h: Harness, p: string): number => (JSON.parse(String(h.disk.get(p))) as { savedAt: number }).savedAt;
const newestList = (h: Harness): string => lists(h).sort((a, b) => savedAt(h, a) - savedAt(h, b)).pop() as string;
const oldFiles = (h: Harness): string[] => [...h.disk.keys()].filter((p) => p.endsWith('index.voy') || p.endsWith('meta.json'));
/** The words of the notes start with other letters, so each has a place of its own. */
const WORDS = ['apples', 'bananas', 'cherries', 'dates', 'elderberries', 'figs'];

async function built(count = 3, settings = {}): Promise<Harness> {
    const h = makeIndex(settings);
    for (const word of WORDS.slice(0, count)) h.setNote(`${word}.md`, `${word} ${word} ${word}`);
    await h.start();
    await h.service.indexVault();
    h.sent.length = 0;
    return h;
}
async function change(h: Harness, path: string, text: string): Promise<void> {
    await h.service.indexNote(h.setNote(path, text) as never);
    await h.service.saveIndex();
}

beforeEach(() => { Platform.isMobile = false; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1_700_000_000_000); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('what a save writes', () => {
    it('only the note that changed; the other parts stay as they are', async () => {
        const h = await built();
        const [first] = parts(h);
        const before = h.disk.get(first);
        const written = vi.spyOn(h.app.vault.adapter as { writeBinary: (p: string, d: ArrayBuffer) => Promise<void> }, 'writeBinary');
        await change(h, 'apples.md', 'apples again');
        expect(written).toHaveBeenCalledTimes(1);
        expect(new TextDecoder().decode(written.mock.calls[0][1])).not.toContain('bananas');
        expect(h.disk.get(first)).toBe(before);
        await h.start();
        expect((await h.store.getDocumentsByFile('apples.md')).map((d) => d.content)).toEqual(['apples again']);
        expect((await h.store.getMetadata()).totalNotes).toBe(3);
        await h.service.indexVault();
        expect(h.texts()).toHaveLength(1);
    });

    it('the vectors come back as they were, and a note without text or a removed one stays that way', async () => {
        const h = await built();
        h.setNote('empty.md', '');
        await h.service.indexVault();
        const before = (await h.store.getDocumentsByFile('bananas.md'))[0].embedding;
        await h.service.removeNote(h.files.get('dates.md') ?? h.files.get('cherries.md') as never);
        await h.service.saveIndex();
        await h.start();
        expect((await h.store.getDocumentsByFile('bananas.md'))[0].embedding).toEqual(before);
        expect(before).toBeInstanceOf(Float32Array);
        expect(await h.store.getDocumentsByFile('cherries.md')).toEqual([]);
        expect(h.store.getFileChangeTracker().getTrackedFiles().has('empty.md')).toBe(true);
    });

    it('many saves leave few files, and nothing is lost', async () => {
        const h = await built(6);
        for (let i = 0; i < 40; i++) await change(h, `${WORDS[i % 6]}.md`, `${WORDS[i % 6]} number ${i}`);
        for (let i = 0; i < 30; i++) await change(h, `more${i}.md`, `more ${i}`);
        expect(parts(h).length).toBeLessThanOrEqual(20);
        await h.start();
        expect((await h.store.getMetadata()).totalNotes).toBe(36);
        expect((await h.store.getDocumentsByFile('figs.md'))[0].content).toBe('figs number 35');
    });

    it('a note that changes during a save is in the next one', async () => {
        const h = await built();
        const adapter = h.app.vault.adapter as { writeBinary: (p: string, d: ArrayBuffer) => Promise<void> };
        const real = adapter.writeBinary;
        adapter.writeBinary = async (p, d) => {
            adapter.writeBinary = real;
            await h.service.indexNote(h.setNote('apples.md', 'apples third') as never);
            await real(p, d);
        };
        await change(h, 'apples.md', 'apples second');
        await h.service.saveIndex();
        await h.start();
        expect((await h.store.getDocumentsByFile('apples.md'))[0].content).toBe('apples third');
    });
});

describe('a save that is cut off', () => {
    /** Every place where a save can stop: before, in the middle of, and after each write. */
    it('leaves the state before it or the new state, never something in between', async () => {
        const total = await (async () => { const h = await built(); let n = 0; count(h, () => { n++; return 'go'; }); await change(h, 'apples.md', 'apples new'); return n; })();
        expect(total).toBeGreaterThan(1);
        for (let stop = 0; stop < total; stop++) for (const half of [false, true]) {
            const h = await built();
            const oldHash = h.store.getFileChangeTracker().getTrackedFiles().get('apples.md');
            let n = 0;
            count(h, () => (n++ < stop ? 'go' : half && n === stop + 1 ? 'half' : 'dead'));
            await h.service.indexNote(h.setNote('apples.md', 'apples new') as never);
            await h.service.saveIndex().catch(() => undefined);
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            await h.start();
            const found = (await h.store.getDocumentsByFile('apples.md'))[0]?.content;
            const hash = h.store.getFileChangeTracker().getTrackedFiles().get('apples.md');
            expect(['apples apples apples', 'apples new']).toContain(found);
            expect(hash).toBeDefined();
            expect(hash === oldHash).toBe(found === 'apples apples apples'); // Else the new text would never be taken in.
            expect((await h.store.getMetadata()).totalNotes).toBe(3);
            expect(await h.store.getDocumentsByFile('bananas.md')).toHaveLength(1);
        }
    });

    function count(h: Harness, step: () => 'go' | 'half' | 'dead'): void {
        const adapter = h.app.vault.adapter as unknown as Record<string, (p: string, d?: string | ArrayBuffer) => Promise<void>>;
        for (const name of ['write', 'writeBinary', 'remove']) {
            const real = adapter[name];
            adapter[name] = async (p, d) => {
                const go = step();
                if (go === 'go') return real(p, d);
                if (go === 'half' && d !== undefined) await real(p, d.slice(0, Math.floor((typeof d === 'string' ? d.length : d.byteLength) / 2)));
                throw new Error('cut off');
            };
        }
    }

    it('a damaged list: the one before it still has all its parts', async () => {
        const h = await built();
        await change(h, 'apples.md', 'apples second');
        await change(h, 'apples.md', 'apples third');
        h.disk.set(newestList(h), '{"form":1,');
        await h.start();
        expect((await h.store.getDocumentsByFile('apples.md'))[0].content).toBe('apples second');
        expect((await h.store.getMetadata()).totalNotes).toBe(3);
    });

    it.each([['no notes', (l: Record<string, unknown>) => { l.notes = [null]; }], ['no time', (l: Record<string, unknown>) => { delete l.savedAt; }]])('a list that is not one (%s) does not count', async (_name, spoil) => {
        const h = await built();
        await change(h, 'apples.md', 'apples second');
        const path = newestList(h);
        const list = JSON.parse(String(h.disk.get(path))) as Record<string, unknown>;
        spoil(list);
        h.disk.set(path, JSON.stringify(list));
        await h.start();
        expect((await h.store.getDocumentsByFile('apples.md'))[0].content).toBe('apples apples apples');
        expect((await h.store.getMetadata()).totalNotes).toBe(3);
    });

    it('a part whose text and vectors do not belong together is not used', async () => {
        const h = await built();
        const [path] = parts(h);
        const bytes = new Uint8Array((h.disk.get(path) as ArrayBuffer).slice(0));
        const at = new TextDecoder().decode(bytes).indexOf('"size":8') + 7;
        bytes[at] = '9'.charCodeAt(0);
        h.disk.set(path, bytes.buffer);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await h.start();
        expect((await h.store.getMetadata()).totalNotes).toBe(0);
        await h.service.indexVault();
        expect(h.sent).toHaveLength(3);
    });

    it('a save that failed is made up for by the next one', async () => {
        const h = await built();
        const adapter = h.app.vault.adapter as { writeBinary: unknown };
        const real = adapter.writeBinary;
        adapter.writeBinary = async () => { throw new Error('disk full'); };
        await h.service.indexNote(h.setNote('apples.md', 'apples new') as never);
        await expect(h.service.saveIndex()).rejects.toThrow('disk full');
        adapter.writeBinary = real;
        await h.service.saveIndex();
        await h.start();
        expect((await h.store.getDocumentsByFile('apples.md'))[0].content).toBe('apples new');
    });

    it.each([20, -8])('a part that is damaged (cut at %i): only its notes are taken in again', async (cut) => {
        const h = await built();
        await change(h, 'apples.md', 'apples new');
        const newest = parts(h).sort((a, b) => Number(new TextDecoder().decode(h.disk.get(a) as ArrayBuffer).includes('apples new')) - Number(new TextDecoder().decode(h.disk.get(b) as ArrayBuffer).includes('apples new'))).pop() as string;
        h.disk.set(newest, (h.disk.get(newest) as ArrayBuffer).slice(0, cut));
        h.sent.length = 0;
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await h.start();
        await h.service.indexVault();
        expect(h.texts()).toHaveLength(1);
        expect(h.texts()[0]).toContain('apples new');
    });
});

describe('two computers and one folder', () => {
    it('the index saved last counts, and what one removed the other writes again', async () => {
        const one = await built();
        const two = makeIndex();
        // The same folder, through a sync service.
        for (const [path, file] of one.files) two.setNote(path, one.notes.get(file.path) ?? '');
        two.app.vault.adapter = one.app.vault.adapter;
        await two.start();
        expect((await two.store.getMetadata()).totalNotes).toBe(3);
        await change(one, 'apples.md', 'apples from one');
        await change(two, 'bananas.md', 'bananas from two');
        for (const path of parts(one)) one.disk.delete(path);
        await change(one, 'cherries.md', 'cherries from one');
        await one.start();
        expect((await one.store.getMetadata()).totalNotes).toBe(3);
        expect((await one.store.getDocumentsByFile('apples.md'))[0].content).toBe('apples from one');
        expect((await one.store.getDocumentsByFile('cherries.md'))[0].content).toBe('cherries from one');
    });

    it('a part of another computer whose list is not there yet stays for a month', async () => {
        const h = await built();
        const path = `${parts(h)[0].replace(/[^/]+$/, '')}${Date.now().toString(36)}-other.bin`;
        h.disk.set(path, new ArrayBuffer(8));
        vi.setSystemTime(Date.now() + 29 * DAY);
        await change(h, 'apples.md', 'one');
        expect(h.disk.has(path)).toBe(true);
        vi.setSystemTime(Date.now() + 2 * DAY);
        await change(h, 'apples.md', 'two');
        expect(h.disk.has(path)).toBe(false);
    });

    /** Each file arrives alone, late, out of order, cut off, or removed again, while both computers write and restart. */
    it('a sync service that mixes their files never gives a wrong text, and nothing is lost in the end', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        let lostParts = 0;
        for (let seed = 1; seed <= 60; seed++) {
            let s = seed;
            const pick = (n: number): number => { s = (s * 48_271) % 2_147_483_647; return s % n; };
            const [one, two] = [makeIndex(), makeIndex()];
            type File = string | ArrayBuffer | null;
            const travelling: Array<{ to: Harness; path: string; file: File }> = [];
            for (const [from, to] of [[one, two], [two, one]]) {
                const adapter = from.app.vault.adapter as unknown as Record<string, (p: string, d: File) => Promise<void>>;
                for (const name of ['write', 'writeBinary', 'remove']) {
                    const real = adapter[name];
                    adapter[name] = async (path, file) => { await real(path, file); travelling.push({ to, path, file: name === 'remove' ? null : file }); };
                }
            }
            const arrive = (whole: boolean): void => {
                const [next] = travelling.splice(pick(travelling.length), 1);
                if (!next) return;
                if (next.file === null) { next.to.disk.delete(next.path); return; }
                next.to.disk.set(next.path, whole ? next.file : next.file.slice(0, pick(200)));
                if (!whole) travelling.push(next);
            };
            /** What each hash stands for; the text found must be that text. */
            const textOf = new Map<string, string>();
            const check = async (h: Harness): Promise<void> => {
                for (const [path, hash] of h.store.getFileChangeTracker().getTrackedFiles())
                    expect((await h.store.getDocumentsByFile(path)).map((d) => d.content), `seed ${seed}`).toEqual([textOf.get(hash)]);
            };
            await one.start();
            await two.start();
            for (let step = 0; step < 80; step++) {
                vi.setSystemTime(Date.now() + pick(3) * 3_600_000);
                const h = pick(2) ? one : two;
                const what = pick(8);
                if (what < 3) {
                    const [path, text] = [`${WORDS[pick(6)]}.md`, `text ${seed} ${step}`];
                    one.setNote(path, text);
                    two.setNote(path, text);
                    await h.service.indexNote(h.files.get(path) as never);
                    textOf.set(h.store.getFileChangeTracker().getTrackedFiles().get(path) as string, text);
                } else if (what === 3) await h.service.saveIndex();
                else if (what === 4) { await h.start(); await check(h); lostParts += Number((await h.store.getMetadata()).totalNotes < h.files.size); }
                else for (let i = pick(4); i >= 0; i--) arrive(pick(4) > 0);
            }
            while (travelling.length) arrive(true);
            for (const h of [one, two]) {
                await h.start();
                await check(h);
                await h.service.indexVault();
                for (const [path, text] of h.notes) expect((await h.store.getDocumentsByFile(path)).map((d) => d.content), `seed ${seed}`).toEqual([text]);
            }
        }
        expect(lostParts).toBeGreaterThan(50); // The mixing really cost something on the way.
    });
});

describe('the form of older versions', () => {
    it('is carried over without sending anything, and stays until the person moves it to the trash', async () => {
        const h = await olderIndex({ 'a.md': 'Apples and pears.', 'b.md': 'Bananas.' });
        const old = oldFiles(h).map((p) => h.disk.get(p));
        await h.start();
        expect(lists(h)).toEqual([]);
        expect(await h.service.oldFiles.size()).toBe(0); // Still the only index there is.
        await h.service.dispose(); // Closing writes the new form, although no note changed.
        expect(lists(h)).toHaveLength(1);
        vi.setSystemTime(Date.now() + 400 * DAY);
        await h.start();
        await h.service.indexVault();
        expect(h.sent).toEqual([]);
        expect(await h.search('apples')).toContain('a.md');
        await change(h, 'a.md', 'Apples.');
        expect(oldFiles(h).map((p) => h.disk.get(p))).toEqual(old);

        expect(await h.service.oldFiles.size()).toBe(old.reduce((sum: number, f) => sum + String(f).length, 0));
        const removed = vi.spyOn(h.app.vault.adapter as { remove: (p: string) => Promise<void> }, 'remove');
        expect((await h.service.oldFiles.trash()).ok).toBe(true);
        expect(removed).not.toHaveBeenCalled();
        expect(oldFiles(h)).toEqual([]);
        expect(await h.service.oldFiles.size()).toBe(0);
        await h.start();
        expect((await h.store.getMetadata()).totalNotes).toBe(2);
    });

    it('stays when the new form is not complete, or when it cannot be moved', async () => {
        const h = await olderIndex({ 'a.md': 'Apples and pears.' });
        await h.start();
        await h.service.dispose();
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const [path] = parts(h);
        const part = h.disk.get(path) as ArrayBuffer;
        h.disk.set(path, part.slice(0, 50));
        expect(await h.service.oldFiles.trash()).toMatchObject({ ok: false, error: 'index-not-complete' });
        h.disk.set(path, part);
        const adapter = h.app.vault.adapter as { trashSystem: unknown };
        const local = vi.fn(async () => undefined);
        Object.assign(adapter, { trashSystem: async () => false, trashLocal: local }); // No trash of the system: the one of the vault.
        expect((await h.service.oldFiles.trash()).ok).toBe(true);
        expect(local).toHaveBeenCalledTimes(2);
        adapter.trashSystem = async () => { throw new Error('in use'); };
        expect(await h.service.oldFiles.trash()).toMatchObject({ ok: false, error: 'index-old-files-stay' });
        expect(oldFiles(h)).toHaveLength(2);
    });

    it('does not count as new when all its parts are lost, so no more text is sent than before', async () => {
        const long = `${'Apples and pears. '.repeat(40)}The end.`;
        const h = await olderIndex({ 'a.md': long });
        await h.start();
        await h.service.dispose();
        for (const path of parts(h)) h.disk.delete(path);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await h.start();
        await h.service.indexVault();
        expect(h.sent).toHaveLength(3);
        expect(h.texts().some((t) => t.includes('The end.'))).toBe(false);
    });

    it.each(['lost', 'unreadable'])('nor after one more start, when it was %s and nothing was taken in between', async (how) => {
        const h = await olderIndex({ 'a.md': `${'Apples and pears. '.repeat(40)}The end.` });
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        if (how === 'unreadable') h.disk.set('AI-Organiser/meta.json', '{');
        await h.start();
        await h.service.dispose();
        for (const path of parts(h)) h.disk.delete(path);
        for (let i = 0; i < 2; i++) {
            await h.start();
            await h.service.indexNote(h.setNote('empty.md', ' '.repeat(i)) as never);
            await h.service.saveIndex();
        }
        await h.start();
        await h.service.indexVault();
        expect(h.texts().some((t) => t.includes('The end.'))).toBe(false);
    });

    it('as version 1.2.0 really wrote it', async () => {
        const h = makeIndex({ askBeforeWholeNotes: true });
        h.disk.set('AI-Organiser/index.voy', 'vectors'); // Its content is not read.
        h.disk.set('AI-Organiser/meta.json', readFileSync('tests/fixtures/search-index-1.2.0.json', 'utf8'));
        h.setNote('apples.md', 'Apples and pears.');
        h.setNote('empty.md', '');
        await h.start();
        expect(await h.search('apples')).toContain('apples.md');
        h.sent.length = 0;
        await h.service.indexVault();
        expect(h.sent).toEqual([]);
        expect(await h.store.getMetadata()).toMatchObject({ totalDocuments: 1, version: '2.0.0', builtWith: 'openai/cloud-model' });
    });

    it('is not read again after the index was emptied', async () => {
        const h = await olderIndex({ 'a.md': 'Apples and pears.' });
        await h.start();
        await h.service.clearIndex();
        expect(oldFiles(h)).toHaveLength(2);
        await h.start();
        expect((await h.store.getMetadata()).totalDocuments).toBe(0);
        expect((await h.service.oldFiles.trash()).ok).toBe(true);
    });
});

describe('a phone that only searches', () => {
    const phone = async (h: Harness): Promise<void> => { Platform.isMobile = true; await h.start(); await h.service.search('apples'); };

    it('does not load an index over its limit, in either form', async () => {
        for (const h of [await built(3, { mobileIndexSizeLimit: 1 }), await olderIndex({ 'a.md': 'Apples.' }, { mobileIndexSizeLimit: 1 })]) {
            const list = lists(h)[0];
            if (list) h.disk.set(list, String(h.disk.get(list)).replace(/(\.bin":)\d+/, '$12000000'));
            else h.disk.set(oldFiles(h)[0], 'x'.repeat(2_000_000));
            const read = vi.spyOn(h.app.vault.adapter as { readBinary: (p: string) => Promise<ArrayBuffer> }, 'readBinary');
            await phone(h);
            expect(read).not.toHaveBeenCalled();
            expect((await h.store.getMetadata()).totalDocuments).toBe(0);
            Platform.isMobile = false;
        }
    });

    it('reads one within the limit, and writes nothing', async () => {
        for (const h of [await built(), await olderIndex({ 'apples.md': 'apples apples' })]) {
            const before = new Map(h.disk);
            await phone(h);
            expect(await h.search('apples')).toContain('apples.md');
            await h.service.dispose();
            expect(h.disk).toEqual(before);
            Platform.isMobile = false;
        }
    });
});

it('a failed save is tried again by itself', async () => {
    const h = await built();
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const save = vi.spyOn(h.store, 'save').mockRejectedValueOnce(new Error('disk'));
    await h.service.indexNote(h.setNote('apples.md', 'apples new') as never);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(save).toHaveBeenCalledTimes(2);
});

it('the picture index keeps its pages, and a PDF whose pages were lost is taken in again', async () => {
    const h = makeIndex();
    const identity = { modelId: 'pictures', backend: 'azure-cohere-v4' as const, dim: 4 };
    const open = async (): Promise<VisualIndexRepository> => { const repo = new VisualIndexRepository(h.app as never, identity); expect((await repo.load()).ok).toBe(true); return repo; };
    const page = (n: number) => ({ page: n, vector: [n, 1, 0, 0], pageText: `page ${n}` });
    let repo = await open();
    await repo.upsertPages('a.md', 'one.pdf', { cacheKey: 'k1', contentHash: 'h1' }, [page(1), page(2)]);
    const [first] = parts(h);
    await repo.upsertPages('b.md', 'two.pdf', { cacheKey: 'k2', contentHash: 'h2' }, [page(3)]);
    await repo.upsertPages('c.md', 'plain.pdf', { cacheKey: 'k3', contentHash: 'h3' }, []);
    repo = await open();
    expect(repo.getCacheEntry('a.md', 'one.pdf')?.cacheKey).toBe('k1');
    const found = await repo.searchByVector([3, 1, 0, 0], {}, 1);
    expect(found.ok && found.value[0].pdfPath).toBe('two.pdf');

    h.disk.delete(first);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    repo = await open();
    expect(repo.getCacheEntry('a.md', 'one.pdf')).toBeUndefined();
    expect(repo.getCacheEntry('b.md', 'two.pdf')?.cacheKey).toBe('k2');
    expect(repo.getCacheEntry('c.md', 'plain.pdf')?.cacheKey).toBe('k3');
});

it('a search ranks as a comparison with every vector does, also after a note changed or moved', async () => {
    const store = new SimpleVectorStore();
    // Three subjects with vectors of different length: only the direction may count.
    const vector = (i: number): number[] => Array.from({ length: 16 }, (_, k) => (1 + (i % 5)) * (Math.cos(k * (1 + (i % 3))) + Math.sin(i * 7.3 + k) / 2));
    const doc = (i: number, seed = i): VectorDocument => ({ id: `${i}.md-0`, filePath: `${i}.md`, chunkIndex: 0, content: `${i}`, embedding: vector(seed), metadata: { title: '', createdTime: 0, modifiedTime: 0, contentHash: '', wordCount: 1, tokens: 1 } });
    await store.upsert(Array.from({ length: 200 }, (_, i) => doc(i)));
    await store.upsert([doc(3, 501), doc(4, 502)]);
    await store.renameFile('5.md', 'moved.md');
    const all = [...Array.from({ length: 200 }, (_, i): [string, number[]] => [i === 5 ? 'moved.md' : `${i}.md`, vector(i === 3 ? 501 : i === 4 ? 502 : i)])];
    for (const q of [1, 2, 3].map((n) => vector(1000 + n))) {
        const expected = all.map(([path, v]) => ({ path, score: cosineSimilarity(q, v) })).sort((a, b) => b.score - a.score).slice(0, 20);
        const found = await store.search(q, 20);
        found.forEach((r, i) => expect(r.score).toBeCloseTo(expected[i].score, 5));
        expect(found[0].document.filePath).toBe(expected[0].path);
    }
});

it('a note that changes or goes while a search pauses is not found twice or in its old form', async () => {
    const h = await built();
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 50)); // Pauses before every note.
    const found = h.store.search((await h.store.getDocumentsByFile('bananas.md'))[0].embedding as never, 10);
    await h.service.indexNote(h.setNote('apples.md', 'apples bananas') as never);
    await h.store.removeFile('cherries.md');
    const texts = (await found).map((r) => r.document.content);
    expect(texts).toEqual(['bananas bananas bananas']);
});
