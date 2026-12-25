/** What an AI answered is kept for exactly the company, address, model and key it was asked with. */
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', () => import('./mocks/obsidian'));
import type { AiFailure } from '../src/services/aiFailure';
import { AiHeardStore, heard, listenToAi, type AiUse, type HeardStorage } from '../src/services/aiHeard';

const USE: AiUse = { job: 'text', company: 'openai', address: 'https://x.example', model: 'm', key: 'SECRET-KEY' };
const DAY = 86_400_000;
function world(start = 10 * DAY) {
    let kept: unknown = null;
    const clock = { now: start };
    const storage: HeardStorage = { load: () => kept, save: vi.fn((v: unknown) => { kept = JSON.parse(JSON.stringify(v)); }) };
    return { clock, storage, open: () => new AiHeardStore(storage, () => clock.now), kept: () => JSON.stringify(kept), put: (v: unknown) => { kept = v; } };
}

describe('a result', () => {
    it.each<Partial<AiUse>>([{ job: 'pdf' }, { company: 'azure' }, { address: 'https://y.example' }, { model: 'm2' }, { key: 'other' }])('does not count after a change of %o', async (change) => {
        const store = world().open();
        await store.note(USE, null);
        expect(await store.of(USE)).toEqual({ at: 10 * DAY });
        expect(await store.of({ ...USE, ...change })).toBeNull();
    });
    it('survives a restart, and holds no key, address or model', async () => {
        const w = world();
        await w.open().note(USE, null);
        expect(await w.open().of(USE)).toEqual({ at: 10 * DAY });
        expect(w.kept()).not.toMatch(/SECRET|example|openai/);
    });
    it.each<[AiFailure, boolean]>([['key-refused', true], ['no-access', true], ['no-credit', true], ['model-unknown', true], ['not-there', true],
        ['busy', false], ['no-connection', false], ['no-answer', false], ['not-running', false]])('%s takes a tick away: %s', async (failure, lasting) => {
        const store = world().open();
        await store.note(USE, null);
        await store.note(USE, failure);
        expect((await store.of(USE))?.failure).toBe(lasting ? failure : undefined);
    });
    it('a lost connection is shown when it never worked, and gone after an answer', async () => {
        const store = world().open();
        await store.note(USE, 'no-connection');
        expect((await store.of(USE))?.failure).toBe('no-connection');
        await store.note(USE, null);
        expect((await store.of(USE))?.failure).toBeUndefined();
    });
    it('is written once a day, not for every request', async () => {
        const w = world();
        const store = w.open();
        await store.note(USE, null);
        await store.note(USE, null);
        expect(w.storage.save).toHaveBeenCalledTimes(1);
        w.clock.now += DAY;
        await store.note(USE, null);
        expect(await store.of(USE)).toEqual({ at: 11 * DAY });
    });
});

describe('the store', () => {
    it('two answers at once are both kept, and old ones make room', async () => {
        const w = world();
        const store = w.open();
        await Promise.all(Array.from({ length: 70 }, (_v, i) => store.note({ ...USE, model: String(i) }, null)));
        expect(Object.keys(JSON.parse(w.kept()) as object)).toHaveLength(60);
        await store.note({ ...USE, model: 'last' }, null);
        expect(await store.of({ ...USE, model: 'last' })).not.toBeNull();
    });
    it('what cannot be written still counts, and goes along later', async () => {
        const w = world();
        const store = w.open();
        (w.storage.save as ReturnType<typeof vi.fn>).mockImplementationOnce(() => { throw new Error('full'); });
        await store.note(USE, null);
        expect(await store.of(USE)).not.toBeNull();
        await store.note({ ...USE, model: 'm2' }, null);
        expect(await w.open().of(USE)).not.toBeNull();
    });
    it('a reading that fails once does not wipe the earlier results', async () => {
        const w = world();
        await w.open().note(USE, null);
        const store = w.open();
        const { load } = w.storage;
        w.storage.load = () => { throw new Error('locked'); };
        await store.note({ ...USE, model: 'm2' }, null);
        w.storage.load = load;
        await store.note({ ...USE, model: 'm3' }, null);
        for (const model of ['m', 'm2', 'm3']) expect(await w.open().of({ ...USE, model })).not.toBeNull();
    });
    it.each([['text'], [[1]], [{ a: null, b: 'x', c: { at: 'no' } }]])('unreadable storage counts as empty: %o', async (value) => {
        const w = world();
        w.put(value);
        expect(await w.open().of(USE)).toBeNull();
    });
});

describe('listening', () => {
    let stop = (): void => undefined;
    afterEach(() => stop());
    it('a listener that fails does not break the call', () => {
        stop = listenToAi(() => { throw new Error('x'); });
        expect(() => heard(USE, null)).not.toThrow();
    });
    it('stopping an earlier listener leaves the later one', () => {
        const later = vi.fn();
        const first = listenToAi(vi.fn());
        stop = listenToAi(later);
        first();
        heard(USE, 'busy');
        expect(later).toHaveBeenCalledWith(USE, 'busy');
    });
});

describe('a test without an answer', () => {
    const silent = () => {
        const w = world();
        let kept: unknown = null;
        const box = { load: vi.fn((): unknown => kept), save: vi.fn((v: unknown) => { kept = structuredClone(v); }) };
        return { box, open: () => new AiHeardStore(w.storage, () => w.clock.now, box), raw: () => JSON.stringify(kept) };
    };
    it('is kept for exactly that set-up, also after a restart, until there is an answer', async () => {
        const w = silent();
        await w.open().noteUnclear(USE, 'busy');
        expect(await w.open().unclearOf(USE)).toBe('busy');
        expect(await w.open().unclearOf({ ...USE, key: 'other' })).toBeNull();
        expect(w.raw()).not.toMatch(/SECRET|example|openai/);
        await w.open().note(USE, null, true);
        expect(await w.open().unclearOf(USE)).toBeNull();
    });
    it('one that was answered does not come back when that cannot be written', async () => {
        const w = silent();
        const store = w.open();
        await store.noteUnclear(USE, 'busy');
        w.box.save.mockImplementation(() => { throw new Error('full'); });
        await store.note(USE, null, true);
        expect(await store.unclearOf(USE)).toBeNull();
    });
    it('what cannot be read is not written over', async () => {
        const w = silent();
        await w.open().noteUnclear(USE, 'busy');
        const before = w.raw();
        w.box.load.mockImplementationOnce(() => { throw new Error('locked'); });
        const store = w.open();
        await store.noteUnclear({ ...USE, job: 'pdf' }, 'busy');
        expect(await store.unclearOf({ ...USE, job: 'pdf' })).toBe('busy');
        expect(w.raw()).toBe(before);
    });
});
