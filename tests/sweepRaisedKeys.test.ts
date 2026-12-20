import { describe, it, expect } from 'vitest';
import { addItemKeys, removeItemKeys, itemKeys, isReportedItem, renameReportedItems, reportedKeysFor } from '../src/services/inboxSweep/sweepItemIdentity';
import { addRaisedItemKeys, removeRaisedItemKeys, runExclusive } from '../src/services/inboxSweep/sweepCommit';

const keys = itemKeys({ text: 'Send the deck', evidence: 'I will send the deck on Friday' });

describe('item keys of a raised item', () => {
    it('adds only the keys that were not known, and the item is then reported', () => {
        const stored = { 'a.md': ['x|other'] };
        const r = addItemKeys(stored, 'a.md', keys);
        expect(r.added).toEqual(keys);
        expect(r.items['a.md']).toEqual(['x|other', ...keys]);
        expect(isReportedItem(reportedKeysFor('a.md', r.items, []), keys)).toBe(true);
        // Again: nothing new, so nothing for Undo to take back
        expect(addItemKeys(r.items, 'a.md', keys)).toEqual({ items: r.items, added: [] });
    });
    it('removes exactly those keys and leaves every other key and note alone', () => {
        const stored = { 'a.md': ['x|other', ...keys], 'b.md': ['y|z'] };
        expect(removeItemKeys(stored, 'a.md', keys)).toEqual({ 'a.md': ['x|other'], 'b.md': ['y|z'] });
        expect(removeItemKeys({ 'a.md': keys }, 'a.md', keys)).toEqual({});
    });
    it('a note moved meanwhile: its keys are under the new path, so nothing is changed', () => {
        const moved = renameReportedItems({ 'a.md': keys }, 'a.md', 'b.md').items;
        expect(removeItemKeys(moved, 'a.md', keys)).toBeNull();
        expect(removeItemKeys(moved, 'b.md', keys)).toEqual({});
    });
    it('keeps at most the per-note cap', () => {
        const many = Array.from({ length: 600 }, (_, i) => `|w${i}`);
        expect(addItemKeys({}, 'a.md', many).items['a.md']).toHaveLength(500);
    });
});

describe('in the sweep queue', () => {
    const plugin = (over: Record<string, unknown> = {}) => {
        const p = { settings: { sweepReportedItems: {} as Record<string, string[]> }, saves: 0, saveSettings: async () => { p.saves++; } , ...over };
        return p;
    };
    it('raise then Undo restores the list, and a save that fails puts the old list back', async () => {
        const p = plugin();
        const added = await addRaisedItemKeys(p as never, 'a.md', keys);
        expect(added).toEqual({ ok: true, value: keys });
        expect(await removeRaisedItemKeys(p as never, 'a.md', keys)).toEqual({ ok: true, value: undefined });
        expect(p.settings.sweepReportedItems).toEqual({});
        const failing = plugin({ saveSettings: async () => { throw new Error('disk'); } });
        expect((await addRaisedItemKeys(failing as never, 'a.md', keys)).ok).toBe(false);
        expect(failing.settings.sweepReportedItems).toEqual({});
    });
    it.each([['first then second', ['r1', 'r2']], ['second then first', ['r2', 'r1']]])('two raises of one identity: the keys stay while one of them is still raised (%s)', async (_name, order) => {
        const p = plugin();
        p.settings.sweepReportedItems = { 'a.md': ['q|keep'] };
        const one = await addRaisedItemKeys(p as never, 'a.md', keys, 'r1');
        const two = await addRaisedItemKeys(p as never, 'a.md', keys, 'r2');
        expect(one).toEqual({ ok: true, value: keys });
        expect(two).toEqual({ ok: true, value: [] });
        const given = (id: string): string[] => (id === 'r1' ? keys : []);
        expect((await removeRaisedItemKeys(p as never, 'a.md', given(order[0]), order[0])).ok).toBe(true);
        expect(p.settings.sweepReportedItems['a.md']).toEqual(['q|keep', ...keys]);
        expect((await removeRaisedItemKeys(p as never, 'a.md', given(order[1]), order[1])).ok).toBe(true);
        // The last one takes them back, and the baseline key is never touched.
        expect(p.settings.sweepReportedItems).toEqual({ 'a.md': ['q|keep'] });
    });
    it('a key that was already reported before any raise is never taken back by an Undo', async () => {
        const p = plugin();
        p.settings.sweepReportedItems = { 'a.md': keys };
        expect(await addRaisedItemKeys(p as never, 'a.md', keys, 'r1')).toEqual({ ok: true, value: [] });
        expect((await removeRaisedItemKeys(p as never, 'a.md', [], 'r1')).ok).toBe(true);
        expect(p.settings.sweepReportedItems).toEqual({ 'a.md': keys });
    });
    it('Undo of keys that are not under the path writes nothing and says so', async () => {
        const p = plugin();
        p.settings.sweepReportedItems = { 'b.md': keys };
        expect(await removeRaisedItemKeys(p as never, 'a.md', keys)).toEqual({ ok: false, error: 'sweep-keys-moved' });
        expect(p.saves).toBe(0);
    });
    it('while a commit holds the queue and a note is renamed, every key is right at the end', async () => {
        const p = plugin();
        p.settings.sweepReportedItems = { 'a.md': ['q|keep'] };
        let release!: () => void;
        const hold = runExclusive(() => new Promise<void>((resolve) => { release = resolve; }));
        const adding = addRaisedItemKeys(p as never, 'a.md', keys);
        const undoing = adding.then((r) => (r.ok ? removeRaisedItemKeys(p as never, 'a.md', r.value) : r));
        // nothing happened yet: the commit holds the queue
        await Promise.resolve();
        expect(p.settings.sweepReportedItems).toEqual({ 'a.md': ['q|keep'] });
        release();
        await hold;
        expect((await undoing).ok).toBe(true);
        expect(p.settings.sweepReportedItems).toEqual({ 'a.md': ['q|keep'] });
        // renamed between raise and Undo: the keys followed the note, Undo refuses and the keys stay where they are
        const added = await addRaisedItemKeys(p as never, 'a.md', keys);
        p.settings.sweepReportedItems = renameReportedItems(p.settings.sweepReportedItems, 'a.md', 'c.md').items;
        expect(await removeRaisedItemKeys(p as never, 'a.md', added.ok ? added.value : [])).toEqual({ ok: false, error: 'sweep-keys-moved' });
        expect(p.settings.sweepReportedItems['c.md']).toEqual(['q|keep', ...keys]);
    });
    it('a second Undo of a raise whose claim is gone takes nothing back, even when another raise now relies on the keys', async () => {
        const p = plugin();
        const a = await addRaisedItemKeys(p as never, 'a.md', keys, 'A');
        expect(a.ok && a.value.length).toBeGreaterThan(0);
        await removeRaisedItemKeys(p as never, 'a.md', a.ok ? a.value : [], 'A');
        await addRaisedItemKeys(p as never, 'a.md', keys, 'B');
        const saves = p.saves;
        expect((await removeRaisedItemKeys(p as never, 'a.md', keys, 'A')).ok).toBe(true);
        expect(p.saves).toBe(saves);
        expect(p.settings.sweepReportedItems['a.md']).toEqual(expect.arrayContaining(keys));
    });
});
