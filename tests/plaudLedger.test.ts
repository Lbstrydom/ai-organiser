/**
 * The import record: its strict codec, and the store that fails closed (an unreadable record stops everything, a record changed
 * underneath is not overwritten, a reset keeps a copy).
 */
import { describe, it, expect } from 'vitest';
import type { Plugin } from 'obsidian';
import { decodeLedger, emptyLedger } from '../src/services/plaudImport/plaudLedger';
import { PLAUD_LEDGER_BACKUP_DATA_KEY, PLAUD_LEDGER_DATA_KEY, PlaudLedgerStore } from '../src/services/plaudImport/plaudLedgerStore';

class FakePlugin {
    data: Record<string, unknown> | null = {};
    saves = 0;
    async loadData(): Promise<unknown> { return this.data === null ? null : JSON.parse(JSON.stringify(this.data)); }
    async saveData(d: unknown): Promise<void> { this.saves++; this.data = JSON.parse(JSON.stringify(d)); }
}
const asPlugin = (p: FakePlugin): Plugin => p as unknown as Plugin;
const entry = { state: 'imported', at: 'x', title: 't', recorded: '2026-12-01', duration: '1m', path: 'a.md' };

describe('the record codec', () => {
    it('round trips and treats absent as a first run', () => {
        expect(decodeLedger(undefined)).toEqual({ status: 'ok', ledger: emptyLedger() });
        const full = { v: 1, entries: { f_s_aaaaaaaa: { state: 'declined', at: 'x', title: 't', recorded: '2026-12-01', duration: '1m' } }, seen: {}, pending: {}, lastImportAt: 5 };
        const d = decodeLedger(JSON.parse(JSON.stringify(full)));
        expect(d.status === 'ok' && d.ledger).toEqual(full);
    });
    it('is corrupt, never empty, for anything else', () => {
        for (const bad of [null, 'x', [], { v: 2 }, { v: 1 }, { v: 1, entries: { 'bad id': { state: 'imported', at: 'x', title: 't', recorded: '2026-12-01', duration: '' } }, seen: {}, pending: {} }, { v: 1, entries: { f_s_aaaaaaaa: { state: 'maybe', at: 'x', title: 't', recorded: '2026-12-01', duration: '' } }, seen: {}, pending: {} }, { v: 1, entries: {}, seen: {}, pending: { f_s_aaaaaaaa: { kind: 'import', path: 'p', hash: 'nothex', at: 'x', title: 't', recorded: '2026-12-01', duration: '' } } }, { v: 1, entries: {}, seen: {}, pending: {}, lastImportAt: 'soon' }]) {
            expect(decodeLedger(bad).status).toBe('corrupt');
        }
    });
});

describe('the store', () => {
    it('loads an absent record as empty and saves what it is given', async () => {
        const plugin = new FakePlugin();
        const store = new PlaudLedgerStore(asPlugin(plugin));
        expect((await store.load()).ok).toBe(true);
        const next = store.get();
        next.entries.f_s_aaaaaaaa = { ...entry, state: 'imported' } as never;
        expect(await store.save(next)).toEqual({ ok: true, value: undefined });
        expect((plugin.data?.[PLAUD_LEDGER_DATA_KEY] as { entries: object }).entries).toHaveProperty('f_s_aaaaaaaa');
        expect(store.get().entries).toHaveProperty('f_s_aaaaaaaa');
    });

    it('hands out copies: changing one changes nothing until it is saved', async () => {
        const store = new PlaudLedgerStore(asPlugin(new FakePlugin()));
        await store.load();
        store.get().entries.f_s_bbbbbbbb = entry as never;
        expect(store.get().entries).toEqual({});
    });

    it('stops, and writes nothing, while the stored record cannot be read', async () => {
        const plugin = new FakePlugin();
        plugin.data = { [PLAUD_LEDGER_DATA_KEY]: { v: 1, entries: 'nope' } };
        const store = new PlaudLedgerStore(asPlugin(plugin));
        expect(await store.load()).toEqual({ ok: false, error: 'plaud-ledger-corrupt' });
        expect(store.isLoaded()).toBe(false);
        expect(await store.save(emptyLedger())).toEqual({ ok: false, error: 'plaud-ledger-corrupt' });
        expect(plugin.saves).toBe(0);
    });

    it('does not overwrite a record that became unreadable after it was loaded', async () => {
        const plugin = new FakePlugin();
        const store = new PlaudLedgerStore(asPlugin(plugin));
        await store.load();
        plugin.data = { [PLAUD_LEDGER_DATA_KEY]: { v: 1, entries: 7 } };
        expect(await store.save(emptyLedger())).toEqual({ ok: false, error: 'plaud-ledger-corrupt' });
        expect(plugin.data[PLAUD_LEDGER_DATA_KEY]).toEqual({ v: 1, entries: 7 });
        expect(store.isLoaded()).toBe(false);
    });

    it('does not replace a record that changed after it was loaded, and takes the newer one in', async () => {
        const plugin = new FakePlugin();
        const store = new PlaudLedgerStore(asPlugin(plugin));
        await store.load();
        // Another computer imported something and it arrived by sync.
        plugin.data = { [PLAUD_LEDGER_DATA_KEY]: { v: 1, entries: { f_s_cccccccc: entry }, seen: {}, pending: {} } };
        const mine = store.get();
        mine.entries.f_s_dddddddd = entry as never;
        expect(await store.save(mine)).toEqual({ ok: false, error: 'plaud-ledger-conflict' });
        expect(Object.keys((plugin.data[PLAUD_LEDGER_DATA_KEY] as { entries: object }).entries)).toEqual(['f_s_cccccccc']);
        // The next attempt starts from the newer record and succeeds.
        const again = store.get();
        expect(Object.keys(again.entries)).toEqual(['f_s_cccccccc']);
        again.entries.f_s_dddddddd = entry as never;
        expect((await store.save(again)).ok).toBe(true);
        expect(Object.keys((plugin.data[PLAUD_LEDGER_DATA_KEY] as { entries: object }).entries).sort()).toEqual(['f_s_cccccccc', 'f_s_dddddddd']);
    });

    it('does not write over a data file that is not an object', async () => {
        const plugin = new FakePlugin();
        const store = new PlaudLedgerStore(asPlugin(plugin));
        await store.load();
        plugin.data = null;
        const r = await store.save({ ...emptyLedger(), lastImportAt: 1 });
        expect(r.ok).toBe(true);
    });

    it('a reset keeps the last three unreadable records and starts empty', async () => {
        const plugin = new FakePlugin();
        const store = new PlaudLedgerStore(asPlugin(plugin));
        for (let i = 0; i < 4; i++) {
            plugin.data = { ...(plugin.data ?? {}), [PLAUD_LEDGER_DATA_KEY]: { v: 1, broken: i } };
            await store.load();
            expect((await store.resetCorrupt()).ok).toBe(true);
        }
        const kept = plugin.data?.[PLAUD_LEDGER_BACKUP_DATA_KEY] as Array<{ ledger: { broken: number } }>;
        expect(kept.map((k) => k.ledger.broken)).toEqual([1, 2, 3]);
        expect(plugin.data?.[PLAUD_LEDGER_DATA_KEY]).toEqual(emptyLedger());
        expect((await new PlaudLedgerStore(asPlugin(plugin)).resetCorrupt())).toEqual({ ok: false, error: 'plaud-ledger-unsaved' });
    });
});

describe('a reset never replaces a record that became readable', () => {
    it('keeps the good copy that arrived by sync after the corruption was seen', async () => {
        const plugin = new FakePlugin();
        plugin.data = { [PLAUD_LEDGER_DATA_KEY]: { v: 1, entries: 5 } };
        const store = new PlaudLedgerStore(asPlugin(plugin));
        expect((await store.load()).ok).toBe(false);
        plugin.data = { [PLAUD_LEDGER_DATA_KEY]: { v: 1, entries: { f_s_eeeeeeee: entry }, seen: {}, pending: {} } };
        expect((await store.resetCorrupt()).ok).toBe(true);
        expect(Object.keys((plugin.data[PLAUD_LEDGER_DATA_KEY] as { entries: object }).entries)).toEqual(['f_s_eeeeeeee']);
        expect(plugin.data[PLAUD_LEDGER_BACKUP_DATA_KEY]).toBeUndefined();
        expect(store.isLoaded()).toBe(true);
        expect(Object.keys(store.get().entries)).toEqual(['f_s_eeeeeeee']);
    });
});
