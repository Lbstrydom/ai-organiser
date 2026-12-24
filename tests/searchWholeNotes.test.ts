/** Search takes in whole notes; an index of an older version sends no more text than before until the person agrees. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));
vi.mock('voy-search/voy_search_bg.wasm', async () => ({ default: (await import('node:fs')).readFileSync('node_modules/voy-search/voy_search_bg.wasm') }));

import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { Platform } from './mocks/obsidian';
import { CLOUD, makeIndex, olderIndex } from './helpers/searchIndexHarness';

/** Longer than three pieces of 100, with a word that is only at the end. */
const LONG = `${Array.from({ length: 60 }, (_, i) => `Line ${i} about alpha and beta. `).join('')}The zebra is here.`;
const EXACT = Array.from({ length: 40 }, (_, i) => `Point ${i}.`).join(' ').slice(0, 280).trim();
const END = 'The zebra is here.';
const holdsEnd = (texts: string[]): boolean => texts.some((t) => t.includes(END));

beforeEach(() => { Platform.isMobile = false; });

describe('a new index', () => {
    it('takes in the end of a long note, and a search finds it', async () => {
        const h = makeIndex();
        h.setNote('long.md', LONG);
        await h.start();
        await h.service.indexVault();
        expect(holdsEnd(h.texts())).toBe(true);
        expect((await h.store.getDocumentsByFile('long.md')).length).toBeGreaterThan(3);
        expect(await h.search('zebra')).toContain('long.md');
        expect(await h.service.longNotesCutOff()).toEqual({ ok: true, value: null });
    });

    it('stays so after a restart, after clearing and after a rebuild', async () => {
        const h = makeIndex();
        h.setNote('long.md', LONG);
        await h.start();
        await h.service.clearIndex();
        await h.restart();
        h.sent.length = 0;
        await h.service.rebuildVault();
        expect(holdsEnd(h.texts())).toBe(true);
    });

    it('ends the pieces of one enormous note, also with an overlap of nearly a whole piece', async () => {
        const h = makeIndex({ chunkSize: 100, chunkOverlap: 99 });
        h.setNote('huge.md', Array.from({ length: 200_000 }, (_, i) => String(i)).join(' '));
        await h.start({ ...CLOUD, size: 64 });
        await h.service.indexVault();
        expect(h.sent.length).toBe(5_000);
    });
});

it('a note that repeats itself does not break the search engine', async () => {
    const h = makeIndex({ chunkOverlap: 0 });
    h.setNote('table.md', `${'-'.repeat(100 * 60)}${END}`);
    await h.start();
    await h.service.indexVault();
    await h.service.saveIndex();
    expect(h.sent).toHaveLength(2);
    expect(await h.search('zebra')).toContain('table.md');
});

describe('an index of an older version', () => {
    it.each([3, 5])('sends the same text as before with a limit of %i pieces: on a change, on a rebuild, and after clearing and a restart', async (maxChunksPerNote) => {
        const h = await olderIndex({ 'long.md': LONG }, { maxChunksPerNote });
        await h.start();
        h.setNote('long.md', `New. ${LONG}`);
        await h.service.indexVault();
        expect(h.sent).toHaveLength(maxChunksPerNote);
        h.sent.length = 0;
        await h.service.rebuildVault();
        expect(h.sent).toHaveLength(maxChunksPerNote);
        await h.service.clearIndex();
        await h.restart();
        h.sent.length = 0;
        await h.service.indexVault();
        expect(h.sent).toHaveLength(maxChunksPerNote);
        expect(holdsEnd(h.texts())).toBe(false);
    });

    it('names the notes that are cut off, and sends only those after the click', async () => {
        const h = await olderIndex({ 'long.md': LONG, 'short.md': 'A short note.', 'exact.md': EXACT });
        await h.start();
        const found = await h.service.longNotesCutOff();
        expect(found.ok && found.value?.map((f) => f.path)).toEqual(['long.md']);
        expect(h.sent).toEqual([]);

        const run = await h.service.includeWholeNotes();
        expect(run.ok && run.value.failed).toBe(0);
        expect(holdsEnd(h.texts())).toBe(true);
        expect(h.texts().some((t) => t.includes('A short note.') || t.includes('Point 3'))).toBe(false);
        expect(await h.service.longNotesCutOff()).toEqual({ ok: true, value: null });
        await h.restart();
        expect(await h.service.longNotesCutOff()).toEqual({ ok: true, value: null });
        expect(await h.search('zebra')).toContain('long.md');
    });

    it('finds a note whose missing end is shorter than the overlaps together, also when the overlap setting changed since', async () => {
        const h = await olderIndex({ 'near.md': `${'z'.repeat(280)}end` }, { chunkOverlap: 10 });
        h.settings.chunkOverlap = 0;
        await h.start();
        const found = await h.service.longNotesCutOff();
        expect(found.ok && found.value?.map((f) => f.path)).toEqual(['near.md']);
    });

    it('a note that ends with the text its last known piece has is not taken for complete', async () => {
        const footer = `${'-'.repeat(40)} Signed by the secretary of the garden group. ${'='.repeat(20)}`;
        const start = `${'Minutes of the first part. '.repeat(8)}`.slice(0, 200);
        const h = await olderIndex({ 'minutes.md': `${start}${footer.slice(0, 100).padEnd(100, '=')}${LONG}${footer.slice(0, 100).padEnd(100, '=')}` }, { chunkOverlap: 0 });
        await h.start();
        const found = await h.service.longNotesCutOff();
        expect(found.ok && found.value).toHaveLength(1);
        await h.service.includeWholeNotes();
        expect(h.texts().some((t) => t.includes('Line 40 '))).toBe(true);
    });

    it('a run that is broken off is finished by the next update', async () => {
        const h = await olderIndex({ 'a.md': LONG, 'b.md': LONG });
        await h.start();
        const real = h.app.vault.read;
        // Obsidian is closed at the first note: what is on disk then is all that is left.
        let onDisk: Map<string, string> | null = null;
        h.app.vault.read = async () => { onDisk ??= new Map(h.disk); throw new Error('closed'); };
        await h.service.includeWholeNotes();
        h.app.vault.read = real;
        h.disk.clear();
        for (const [p, d] of onDisk as unknown as Map<string, string>) h.disk.set(p, d);
        h.sent.length = 0;
        await h.start();
        await h.service.indexVault();
        expect(h.texts().filter((t) => t.includes(END))).toHaveLength(2);
    });

    it('a note that cannot be read does not hold up the others, and is taken in later', async () => {
        const h = await olderIndex({ 'long.md': LONG, 'locked.md': LONG });
        await h.start();
        h.notes.delete('locked.md');
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const run = await h.service.includeWholeNotes();
        expect(run.ok && run.value.failed).toBe(1);
        expect(holdsEnd(h.texts())).toBe(true);
        h.sent.length = 0;
        h.setNote('locked.md', LONG);
        await h.service.indexVault();
        expect(holdsEnd(h.texts())).toBe(true);
    });

    it('nothing is sent when the consent cannot be saved, and the offer stays', async () => {
        const h = await olderIndex({ 'long.md': LONG });
        await h.start();
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        h.app.vault.adapter.write = async () => { throw new Error('disk full'); };
        expect(await h.service.includeWholeNotes()).toEqual({ ok: false, error: 'index-rebuild-failed' });
        expect(h.sent).toEqual([]);
        const found = await h.service.longNotesCutOff();
        expect(found.ok && found.value).toHaveLength(1);
    });

    it('two windows that ask at once read each note once', async () => {
        const h = await olderIndex({ 'long.md': LONG });
        await h.start();
        await Promise.all([h.service.longNotesCutOff(), h.service.longNotesCutOff()]);
        await h.service.longNotesCutOff();
        expect((h.app.vault as unknown as { cachedRead: ReturnType<typeof vi.fn> }).cachedRead).toHaveBeenCalledTimes(1);
    });

    it('a file that cannot be read is not taken for a new index', async () => {
        const h = await olderIndex({ 'long.md': LONG });
        const path = [...h.disk.keys()].find((p) => p.endsWith('/index.voy')) as string;
        h.disk.set(path, 'broken');
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await h.start();
        await h.service.rebuildVault();
        expect(holdsEnd(h.texts())).toBe(false);
    });
});

describe('the index on disk', () => {
    const meta = (h: ReturnType<typeof makeIndex>): string | undefined => [...h.disk.keys()].find((p) => p.endsWith('/meta.json'));

    it('is there after a build, so the next start sends nothing again', async () => {
        for (const run of ['indexVault', 'rebuildVault'] as const) {
            const h = makeIndex();
            h.setNote('a.md', LONG);
            await h.start();
            await h.service[run]();
            h.sent.length = 0;
            await h.start(); // Obsidian was closed without a word.
            await h.service.indexVault();
            expect(h.sent).toEqual([]);
        }
    });

    it('is written once for many changes, and not at all without one', async () => {
        vi.useFakeTimers();
        try {
            const h = makeIndex();
            await h.start();
            const save = vi.spyOn(h.store, 'save');
            for (const name of ['a.md', 'b.md', 'c.md']) await h.service.indexNote(h.setNote(name, `About ${name}`) as never);
            expect(save).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(5 * 60_000);
            expect(save).toHaveBeenCalledTimes(1);
            await h.service.indexNote(h.files.get('a.md') as never); // Unchanged.
            await h.search('about');
            await vi.advanceTimersByTimeAsync(60 * 60_000);
            await h.service.saveIndex();
            await h.service.dispose();
            expect(save).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('closing or turning off writes what is not saved yet, also after a write that failed', async () => {
        const h = makeIndex();
        await h.start();
        await h.service.indexNote(h.setNote('a.md', 'About apples.') as never);
        const write = h.app.vault.adapter.write;
        h.app.vault.adapter.write = async () => { throw new Error('disk full'); };
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await expect(h.service.saveIndex()).rejects.toThrow('disk full');
        h.app.vault.adapter.write = write;
        await h.service.dispose();
        await h.start();
        expect(await h.search('apples')).toEqual(['a.md']);
    });

    it('a rebuild that leaves nothing, and a clear during a late load, are on disk too', async () => {
        const h = makeIndex();
        h.setNote('a.md', 'About apples.');
        await h.start();
        await h.service.indexVault();
        h.files.clear();
        await h.service.rebuildVault();
        await h.start();
        expect((await h.store.getMetadata()).totalDocuments).toBe(0);

        const phone = makeIndex({ mobileIndexingMode: 'full' });
        phone.setNote('a.md', 'About apples.');
        await phone.start();
        await phone.service.indexVault();
        Platform.isMobile = true;
        const read = phone.app.vault.adapter.read;
        phone.app.vault.adapter.read = async (p: string) => { await new Promise((r) => setTimeout(r, 10)); return read(p); };
        await phone.start();
        await phone.service.clearIndex();
        expect((await phone.store.getMetadata()).totalDocuments).toBe(0);
        await phone.start();
        await phone.service.search('apples');
        expect((await phone.store.getMetadata()).totalDocuments).toBe(0);
    });

    it('a note read before a clear writes nothing after it', async () => {
        const h = makeIndex();
        await h.start();
        const file = h.setNote('a.md', '');
        let release = (): void => undefined;
        const reading = new Promise<void>((started) => {
            h.app.vault.read = () => new Promise<string>((done) => { release = () => done(''); started(); });
        });
        const late = h.service.indexNote(file as never);
        await reading;
        await h.service.clearIndex();
        release();
        expect(await late).toBe(false);
        expect(h.store.getFileChangeTracker?.().getTrackedFiles().size).toBe(0);
    });

    it.each(['clearIndex', 'rebuildVault'] as const)('a note on its way into the index when %s comes writes nothing after it', async (interrupt) => {
        const h = makeIndex();
        await h.start();
        const file = h.setNote('a.md', 'About apples.');
        const real = h.store.getDocumentsByFile.bind(h.store);
        let release = (): void => undefined;
        const writing = new Promise<void>((started) => {
            h.store.getDocumentsByFile = async (path) => {
                h.store.getDocumentsByFile = real;
                await new Promise<void>((done) => { release = done; started(); });
                return real(path);
            };
        });
        const late = h.service.indexNote(file as never);
        await writing;
        h.files.clear();
        await h.service[interrupt]();
        release();
        await late;
        expect((await h.store.getMetadata()).totalDocuments).toBe(0);
        expect(h.store.getFileChangeTracker().getTrackedFiles().size).toBe(0);
    });

    it('the choice is passed on before the long run, and not when it could not be saved', async () => {
        const h = await olderIndex({ 'long.md': LONG });
        await h.start();
        let sentThen = -1;
        await h.service.includeWholeNotes(async () => { sentThen = h.sent.length; throw new Error('disk'); });
        expect(sentThen).toBe(0);
        expect(holdsEnd(h.texts())).toBe(true);

        const full = await olderIndex({ 'long.md': LONG });
        await full.start();
        full.app.vault.adapter.write = async () => { throw new Error('disk'); };
        const agreed = vi.fn(async () => undefined);
        expect((await full.service.includeWholeNotes(agreed)).ok).toBe(false);
        expect(agreed).not.toHaveBeenCalled();
    });

    it('a new index of a person who already used search asks first, and one with a part missing does too', async () => {
        const h = makeIndex({ askBeforeWholeNotes: true });
        h.setNote('long.md', LONG);
        await h.start();
        await h.service.indexVault();
        expect(h.sent).toHaveLength(3);
        const found = await h.service.longNotesCutOff();
        expect(found.ok && found.value).toHaveLength(1);
        await h.service.includeWholeNotes();
        expect(holdsEnd(h.texts())).toBe(true);
        await h.start();
        expect((await h.store.getMetadata()).wholeNotes).toBe(true);

        for (const part of ['index.voy', 'meta.json']) {
            const broken = await olderIndex({ 'long.md': LONG });
            broken.disk.delete([...broken.disk.keys()].find((p) => p.endsWith(part)) as string);
            await broken.start();
            await broken.service.indexVault();
            expect(holdsEnd(broken.texts())).toBe(false);
        }
        expect(meta(h)).toBeDefined();
    });

    it('the settings remember who used search before: once, from either switch', () => {
        const ask = (old: Record<string, unknown>): unknown => migrateOldSettings(old)?.askBeforeWholeNotes;
        expect(ask({ enableSemanticSearch: true })).toBe(true);
        expect(ask({ enableSemanticSearch: false, featureFlags: { 'semantic-search': true } })).toBe(true);
        expect(ask({ enableSemanticSearch: true, featureFlags: { 'semantic-search': false } })).toBe(false);
        expect(ask({ enableSemanticSearch: false })).toBe(false);
        // As the feature migration reads it: a flag that is no yes or no does not count.
        expect(ask({ enableSemanticSearch: true, featureFlags: { 'semantic-search': 'true' } })).toBe(true);
        expect(ask({ enableSemanticSearch: true, featureFlags: 'x' })).toBe(true);
        expect(ask({})).toBe(true);
        expect(ask({ enableSemanticSearch: true, askBeforeWholeNotes: false })).toBe(false);
        expect(DEFAULT_SETTINGS.askBeforeWholeNotes).toBe(false);
    });
});
