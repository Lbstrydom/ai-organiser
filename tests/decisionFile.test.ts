/** The decision files: read in any order, any number of times, with old and new entries mixed, the result is one and the same. */
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/services/attachmentDuplicateService';
import { combine, decodeDecisionFile, deviceTag, encodeDecisionFile, toRecord, withRecords, type DecisionFile, type DecisionRecord } from '../src/services/meetingPipeline/decisionFile';
import { DecisionFiles, FILE_RECORDS } from '../src/services/meetingPipeline/decisionFiles';
import { appendRevision, emptyLedger, placeOf, replayLog, rowStatus, type MeetingActionsLedger, type Revision } from '../src/services/meetingPipeline/meetingActionsLedger';
import { exportIdFor, nextSend } from '../src/services/meetingPipeline/sendIdentity';
import type { DataNotePorts } from '../src/services/meetingPipeline/people/meetingPeopleStore';
import { ok } from '../src/core/result';

const A = 'aaaaaaaaaaaa', B = 'bbbbbbbbbbbb';
let hashes = 0;
const sha = (t: string): Promise<string> => { hashes++; return sha256Hex(new TextEncoder().encode(t).buffer as ArrayBuffer); };
const K = 'm#aio-aaaaaa';
const rev = (over: Partial<Revision> = {}): Omit<Revision, 'rev'> => ({ fingerprint: 'f', text: 'Call', decision: 'dismiss', state: 'dismissed', kind: 'next_action', at: '2027-01-01T10:00:00.000Z', ...over });
const file = (device: string, records: DecisionRecord[], base: number | null = null): DecisionFile => ({ v: 1, device, base, records });
const rec = (over: Partial<DecisionRecord> = {}): DecisionRecord => ({ key: K, n: 1, ...rev(), ...over });

/** A small seeded generator, so a failure can be repeated */
const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const shuffled = <T>(xs: readonly T[], r: () => number): T[] => [...xs].map((x) => [r(), x] as const).sort((a, b) => a[0] - b[0]).map(([, x]) => x);

describe('combining', () => {
    it('gives the same for every order, every split over files and a second reading (200 made-up histories)', () => {
        for (let seed = 1; seed <= 200; seed++) {
            const r = random(seed);
            const states: Revision['state'][] = ['dismissed', 'not-mine', 'queued', 'sent', 'failed'];
            const records = Array.from({ length: 3 + Math.floor(r() * 45) }, (_, i): DecisionRecord => {
                const state = states[Math.floor(r() * 5)];
                const send = state === 'queued' || state === 'sent' || state === 'failed';
                return { key: r() < 0.7 ? K : 'm#aio-bbbbbb', n: 1 + Math.floor(r() * 20), ...rev({ state, decision: send ? 'send' : state === 'not-mine' ? 'not-mine' : 'dismiss', at: `2027-01-0${1 + Math.floor(r() * 3)}T10:00:00.000Z`, fingerprint: `f${Math.floor(r() * 3)}`, ...(send ? { exportId: `aio-00000000-0000-4000-8000-0000000000${10 + (i % 80)}` } : {}), ...(r() < 0.3 ? {} : { by: r() < 0.5 ? A : B }), ...(state === 'sent' && r() < 0.3 ? { done: true as const } : {}), ...(state === 'failed' && r() < 0.5 ? { code: 'undone' } : {}) }) };
            });
            const once = combine(emptyLedger(), [file(A, records)], 'cccccccccccc');
            const mixed = shuffled(records, r);
            const cut = Math.floor(mixed.length / 2);
            const twice = combine(combine(emptyLedger(), [file(B, mixed.slice(cut))], 'cccccccccccc'), [file(A, mixed.slice(0, cut)), file(B, mixed.slice(cut))], 'cccccccccccc');
            expect(twice.entries, `seed ${seed}`).toEqual(once.entries);
            expect(combine(once, [file(A, records)], 'cccccccccccc'), `seed ${seed}`).toBe(once);
        }
    });

    it('an old history without places keeps its order, and a new decision goes after it', () => {
        const same = '2026-01-01T00:00:00.000Z';
        const old: MeetingActionsLedger = { ...emptyLedger(), entries: { [K]: { revisions: [{ rev: 1, ...rev({ at: same, fingerprint: 'z' }) }, { rev: 2, ...rev({ at: same, fingerprint: 'a' }) }] } } };
        const records = old.entries[K].revisions.map((r) => toRecord(K, r));
        expect(combine(old, [file(A, records)], A)).toBe(old);
        const later = combine(old, [file(B, [rec({ n: 3, by: B, at: '2020-01-01T00:00:00.000Z', fingerprint: 'new' })])], A);
        expect(later.entries[K].revisions.map((r) => r.fingerprint)).toEqual(['z', 'a', 'new']);
    });

    it('of two copies of one decision the further outcome counts, in both orders', () => {
        const q = rec({ decision: 'send', state: 'queued', exportId: 'aio-00000000-0000-4000-8000-000000000001', by: B });
        const s = { ...q, state: 'sent' as const, remoteTaskId: 't1' };
        for (const files of [[file(A, [q]), file(B, [s])], [file(B, [s]), file(A, [q])]]) expect(combine(emptyLedger(), files, A).entries[K].revisions).toMatchObject([{ state: 'sent', remoteTaskId: 't1' }]);
    });

    it('an Undo at the same place as another device\'s dismissal loses to it; one after it reopens the action', () => {
        const undone = rec({ state: 'failed', code: 'undone', fingerprint: 'undone:f', by: A, n: 2 });
        const other = rec({ by: B, n: 2, at: '2027-01-01T09:00:00.000Z' });
        const start = rec({ by: A, n: 1 });
        expect(rowStatus(combine(emptyLedger(), [file(A, [start, undone])], A), K, 'f')).toBe('open');
        expect(rowStatus(combine(emptyLedger(), [file(A, [start, undone]), file(B, [other])], A), K, 'f')).toBe('final');
    });

    it('a task made on one device is never just open again, whatever the other decided after it', () => {
        const sent = rec({ decision: 'send', state: 'sent', exportId: 'aio-00000000-0000-4000-8000-000000000001', by: A });
        const undone = rec({ state: 'failed', code: 'undone', fingerprint: 'undone:f', by: B, n: 2 });
        const l = combine(emptyLedger(), [file(A, [sent]), file(B, [undone])], A);
        expect([rowStatus(l, K, 'f'), rowStatus(l, K, 'other words')]).toEqual(['final', 'changed']);
    });
});

describe('the id of a send', () => {
    it('is the same everywhere, differs per meeting, action and send, and has the form the script takes', async () => {
        const id = await exportIdFor('m', 'aio-1', 1);
        expect(id).toBe(await exportIdFor('m', 'aio-1', 1));
        expect(id).toMatch(/^aio-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
        expect(new Set([id, await exportIdFor('m', 'aio-1', 2), await exportIdFor('m', 'aio-2', 1), await exportIdFor('n', 'aio-1', 1), await exportIdFor('m#aio', '1', 1)]).size).toBe(5);
        // Pinned: another value here would send every action a second time
        expect(await exportIdFor('11111111-2222-4333-8444-555555555555', 'aio-aaaaaa', 1)).toMatchInlineSnapshot(`"aio-8d6ccba3-a0aa-29cf-132a-61ee89d7e737"`);
    });
    it('a send that is not settled keeps its id, a settled one goes to the next number', () => {
        const send = (over: Partial<Revision>): Revision => ({ rev: 1, ...rev({ decision: 'send', state: 'sent', exportId: 'old-1', ...over }) });
        expect(nextSend([])).toEqual({ send: 1, exportId: null });
        expect(nextSend([send({})])).toEqual({ send: 2, exportId: null });
        expect(nextSend([send({ state: 'queued' })])).toEqual({ send: 1, exportId: 'old-1' });
        expect(nextSend([send({ state: 'failed', code: 'export-failed' })])).toEqual({ send: 1, exportId: 'old-1' });
        expect(nextSend([send({ state: 'failed', code: 'tasks-conflict' })])).toEqual({ send: 2, exportId: null });
        expect(nextSend([send({}), send({ exportId: 'old-2' }), send({ exportId: 'old-2' })])).toEqual({ send: 3, exportId: null });
        expect(nextSend([send({}), send({ state: 'failed', exportId: 'two', send: 2 }), send({ exportId: 'two', send: 2 })])).toEqual({ send: 3, exportId: null });
    });
});

class Disk {
    readonly text = new Map<string, { text: string; mtime: number }>();
    reads = 0; writes = 0; private clock = 0;
    readonly ports: DataNotePorts = {
        list: () => [...this.text].map(([path, f]) => ({ path, mtime: f.mtime, size: f.text.length })),
        read: async (p) => { this.reads++; return this.text.get(p)!.text; },
        create: async (p, text) => { this.writes++; this.text.set(p, { text, mtime: ++this.clock }); return ok(undefined); },
        replace: async (p, was, text) => { if (this.text.get(p)!.text !== was) return { ok: false, error: 'changed' }; this.writes++; this.text.set(p, { text, mtime: ++this.clock }); return ok(undefined); },
        writable: () => true,
    };
}
const filesOf = (disk: Disk, me: string): DecisionFiles => new DecisionFiles(disk.ports, () => 'AI/Decisions', () => me, sha);

describe('the files', () => {
    it('hold their content through writing and reading, and the words of an action are not in plain sight for a search', async () => {
        const f = file(A, [rec({ by: A, text: 'Ring Ämne "x" --> %% ok' })], 3);
        const text = await encodeDecisionFile(f, sha);
        expect(await decodeDecisionFile(text, sha)).toEqual({ ok: true, value: f });
        expect(text).not.toContain('Ring');
        expect(deviceTag('ABCD-12')).toBe('abcd12000000');
    });

    it('3,000 decisions: small files, one of them written for a new decision, nothing read or written when nothing changed', async () => {
        const disk = new Disk();
        let ledger = emptyLedger();
        const entries: MeetingActionsLedger['entries'] = {};
        for (let i = 0; i < 3000; i++) entries[`m${i % 200}#aio-${i}`] = { revisions: [{ rev: 1, ...rev({ by: A, fingerprint: `${i}`, text: 'An action of an ordinary length, as people write them' }) }] };
        ledger = { ...ledger, entries };
        const mine = filesOf(disk, A);
        await mine.read();
        expect((await mine.publish(ledger, true)).ok).toBe(true);
        expect(disk.text.size).toBe(3000 / FILE_RECORDS);
        expect(Math.max(...[...disk.text.values()].map((f) => f.text.length))).toBeLessThan(400_000);
        [disk.reads, disk.writes] = [0, 0];
        const start = performance.now();
        await mine.read();
        expect(mine.combined(ledger)).toBe(ledger);
        const quiet = performance.now() - start;
        const hashed = hashes;
        await mine.read(); mine.combined(ledger);
        expect(hashes).toBe(hashed);
        expect([disk.reads, disk.writes]).toEqual([0, 0]);
        const next = appendRevision(ledger, 'new#aio-1', { ...rev({ by: A }), n: 1 }, 1);
        const write = performance.now();
        expect((await mine.publish(next, true)).ok).toBe(true);
        const wrote = performance.now() - write;
        expect(disk.writes).toBe(1);
        const other = filesOf(disk, B);
        const first = performance.now();
        await other.read();
        const there = other.combined(emptyLedger());
        const cold = performance.now() - first;
        expect(Object.keys(there.entries)).toHaveLength(3001);
        expect(other.knowsBase()).toBe(true);
        console.info(`3,000 decisions: unchanged ${quiet.toFixed(0)} ms, one more ${wrote.toFixed(0)} ms, first reading ${cold.toFixed(0)} ms`);
        // Wide margins: a slow computer that runs other tests too
        expect(quiet).toBeLessThan(1000);
        expect(wrote).toBeLessThan(2000);
    }, 30_000);

    it('another program writes the file at the same moment: read again, both kept', async () => {
        const disk = new Disk();
        const [one, two] = [filesOf(disk, A), filesOf(disk, A)];
        const of = (key: string): MeetingActionsLedger => ({ ...emptyLedger(), entries: { [key]: { revisions: [{ rev: 1, ...rev({ by: A }) }] } } });
        await one.read(); await one.publish(of('m#aio-1'), true);
        await two.read(); await one.publish({ ...of('m#aio-1'), entries: { ...of('m#aio-1').entries, ...of('m#aio-2').entries } }, true);
        expect((await two.publish(of('m#aio-3'), true)).ok).toBe(true);
        const all = filesOf(disk, B); await all.read();
        expect(Object.keys(all.combined(emptyLedger()).entries).sort()).toEqual(['m#aio-1', 'm#aio-2', 'm#aio-3']);
    });

    it('a file whose name and content name two devices counts for neither', async () => {
        const disk = new Disk();
        disk.text.set(`AI/Decisions/aio-decisions-${B}-2027.md`, { text: await encodeDecisionFile(file(A, [], 0), sha), mtime: 1 });
        const f = filesOf(disk, 'cccccccccccc'); await f.read();
        expect([f.knowsBase(), f.unreadable]).toEqual([false, 1]);
    });

    it('a decision that is in two of its files gets a newer outcome in both, so a task opened again is open everywhere', async () => {
        const disk = new Disk();
        const sent = { decision: 'send' as const, state: 'sent' as const, exportId: 'aio-00000000-0000-4000-8000-000000000001', by: A };
        const both = await encodeDecisionFile(file(A, [rec({ ...sent, done: true })], 0), sha);
        for (const n of ['', '-2']) disk.text.set(`AI/Decisions/aio-decisions-${A}-2027${n}.md`, { text: both, mtime: 1 });
        const mine = filesOf(disk, A); await mine.read();
        const { key: _key, ...one } = rec(sent);
        expect((await mine.publish({ ...emptyLedger(), entries: { [K]: { revisions: [{ rev: 1, ...one }] } } }, true)).ok).toBe(true);
        const other = filesOf(disk, B); await other.read();
        expect(other.combined(emptyLedger()).entries[K].revisions[0].done).toBeUndefined();
    });

    it('very long actions: more files, each of which can be read', async () => {
        const disk = new Disk();
        const entries: MeetingActionsLedger['entries'] = {};
        for (let i = 0; i < 40; i++) entries[`m#aio-${i}`] = { revisions: [{ rev: 1, ...rev({ by: A, fingerprint: `${i}`, text: '字'.repeat(100_000) }) }] };
        const mine = filesOf(disk, A); await mine.read();
        expect((await mine.publish({ ...emptyLedger(), entries }, true)).ok).toBe(true);
        expect(Math.max(...[...disk.text.values()].map((f) => f.text.length))).toBeLessThan(5_000_000);
        const other = filesOf(disk, B); await other.read();
        expect([other.unreadable, Object.keys(other.combined(emptyLedger()).entries).length]).toEqual([0, 40]);
    });

    it('a sync service\'s copy of a file does not say that a task opened again is still done', async () => {
        const disk = new Disk();
        const sent = rec({ decision: 'send', state: 'sent', exportId: 'aio-00000000-0000-4000-8000-000000000001', by: A });
        disk.text.set(`AI/Decisions/aio-decisions-${A}-2027.md`, { text: await encodeDecisionFile(file(A, [sent], 0), sha), mtime: 2 });
        disk.text.set(`AI/Decisions/aio-decisions-${A}-2027 (Conflicted copy).md`, { text: await encodeDecisionFile(file(A, [{ ...sent, done: true }], 0), sha), mtime: 1 });
        const f = filesOf(disk, B); await f.read();
        expect(f.combined(emptyLedger()).entries[K].revisions).toMatchObject([{ state: 'sent' }]);
        expect(f.combined(emptyLedger()).entries[K].revisions[0].done).toBeUndefined();
    });

    it('sent once, then dismissed and undone thirty times with other words: never open again', () => {
        let l = appendRevision(emptyLedger(), K, { ...rev({ decision: 'send', state: 'sent', exportId: 'x' }), n: 1 }, 1);
        for (let i = 0; i < 30; i++) {
            l = appendRevision(l, K, rev({ fingerprint: 'other' }), 2 * i + 2);
            l = appendRevision(l, K, rev({ fingerprint: 'undone:other', state: 'failed', code: 'undone' }), 2 * i + 3);
        }
        expect([rowStatus(l, K, 'other'), rowStatus(l, K, 'f')]).toEqual(['changed', 'final']);
    });

    it('a logged decision keeps its place in a history that was cut', () => {
        let l = emptyLedger();
        for (let i = 1; i <= 21; i++) l = appendRevision(l, K, rev({ fingerprint: `${i}` }), i);
        const line = `${JSON.stringify({ seq: 22, key: K, revision: { ...rev({ fingerprint: 'new' }), n: 21 } })}\n`;
        expect(placeOf(replayLog(l, line).ledger.entries[K].revisions.at(-1)!)).toBe(21);
    });

    it('a file of its own that cannot be written does not keep new decisions from being shared', async () => {
        const disk = new Disk();
        disk.text.set(`Archive/aio-decisions-${A}-2027.md`, { text: await encodeDecisionFile(file(A, [], 0), sha), mtime: 1 });
        const replace = disk.ports.replace;
        disk.ports.replace = async (p, was, text) => (p.startsWith('Archive') ? { ok: false, error: 'meeting-actions-files-protected' } : replace(p, was, text));
        const mine = filesOf(disk, A); await mine.read();
        const of = (year: string): MeetingActionsLedger['entries'] => ({ [`m#aio-${year}`]: { revisions: [{ rev: 1, ...rev({ by: A, at: `${year}-01-01T00:00:00.000Z` }) }] } });
        expect(await mine.publish({ ...emptyLedger(), entries: { ...of('2027'), ...of('2028') } }, true)).toEqual({ ok: false, error: 'meeting-actions-files-protected' });
        expect(mine.unshared).toBe('meeting-actions-files-protected');
        const other = filesOf(disk, B); await other.read();
        expect(Object.keys(other.combined(emptyLedger()).entries).sort()).toEqual(['m#aio-2027', 'm#aio-2028']);
    });

    it('withRecords never takes a decision out', () => {
        expect(withRecords([rec({ by: A })], []).length).toBe(1);
        expect(withRecords([rec({ by: A, state: 'sent', decision: 'send' })], [rec({ by: A, state: 'queued', decision: 'send' })])[0].state).toBe('sent');
    });
});
