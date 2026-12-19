import { describe, it, expect, vi } from 'vitest';
import { scanInbox, type ScanFile } from '../src/services/filing/inboxScan';
import { meetingItems, buildSnapshot } from '../src/services/process/waitingModel';
import { WaitingStore } from '../src/services/process/waitingStore';

const NOW = new Date('2026-12-17T12:00:00').getTime();
const file = (path: string, fm: Record<string, unknown> | undefined = {}, over: Partial<ScanFile> = {}): ScanFile => ({
    path, basename: path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, ''), ctime: NOW - 86400000, mtime: NOW - 86400000, frontmatter: fm, hasHandoff: false, ...over,
});
const opts = (over = {}) => ({ inboxFolders: ['0 Inbox'], now: NOW, filingOn: true, claimed: new Set<string>(), excluded: () => false, ...over });

describe('scanInbox: notes to file and notes set aside', () => {
    it('lists plain notes in the inbox folders, oldest waiting first', () => {
        const out = scanInbox([file('0 Inbox/b.md', {}, { ctime: NOW - 5000 }), file('0 Inbox/a.md', {}, { ctime: NOW - 9000 }), file('1 Projects/x.md')], opts());
        expect(out.toFile.map((r) => r.path)).toEqual(['0 Inbox/a.md', '0 Inbox/b.md']);
        expect(out.toFile[0]).toMatchObject({ group: 'filing', actions: ['file', 'open'], route: { type: 'file-note', path: '0 Inbox/a.md' } });
    });

    it.each([
        ['a meeting', { 'aio-meeting-id': '3f2b8a4e-1c6d-4e5f-9a7b-0c1d2e3f4a5b' }],
        ['a transcript', { 'aio-transcript-of': 'x' }],
        ['an added transcript', { 'aio-added-transcript-of': 'x' }],
        ['a notes file', { 'aio-notes-of': 'x' }],
        ['an imported recording', { source: 'plaud', 'plaud-id': 'p1' }],
    ])('leaves out %s', (_n, fm) => {
        expect(scanInbox([file('0 Inbox/a.md', fm)], opts()).toFile).toEqual([]);
    });

    it('leaves out hand-backs, claimed files, people files, excluded folders and notes outside the inbox', () => {
        const out = scanInbox([
            file('0 Inbox/h.md', {}, { hasHandoff: true }),
            file('0 Inbox/c.md'),
            file('0 Inbox/aio-people-0123456789ab.md'),
            file('0 Inbox/p/x.md'),
            file('0 Inbox2/y.md'),
        ], opts({ claimed: new Set(['0 Inbox/c.md']), excluded: (p: string) => p.startsWith('0 Inbox/p/') }));
        expect(out.toFile).toEqual([]);
    });

    it('a note with a future date is set aside, not listed, with its date; today and unreadable dates are due', () => {
        const out = scanInbox([file('0 Inbox/a.md', { 'aio-later': '2026-12-20' }), file('0 Inbox/b.md', { 'aio-later': '2026-12-17' }), file('0 Inbox/c.md', { 'aio-later': 'soon' })], opts());
        expect(out.toFile.map((r) => r.path)).toEqual(['0 Inbox/b.md', '0 Inbox/c.md']);
        expect(out.setAside).toEqual([{ path: '0 Inbox/a.md', title: 'a', until: '2026-12-20' }]);
        expect(out.dueAt).toBe(new Date('2026-12-20T00:00:00').getTime());
    });

    it('a meeting outside the inbox with a future date is set aside too, so the meetings group can leave it out', () => {
        const out = scanInbox([file('Meetings/m.md', { 'aio-later': '2026-12-20', 'aio-meeting-id': '3f2b8a4e-1c6d-4e5f-9a7b-0c1d2e3f4a5b' })], opts());
        expect([...out.setAsidePaths]).toEqual(['Meetings/m.md']);
    });

    it('with filing off, nothing is listed, nothing is set aside and aio-later means nothing', () => {
        const out = scanInbox([file('0 Inbox/a.md', { 'aio-later': '2026-12-20' }), file('0 Inbox/b.md')], opts({ filingOn: false }));
        expect(out).toEqual({ toFile: [], setAside: [], setAsidePaths: new Set(), due: [], dueAt: null });
    });
});

describe('meeting rows with filing', () => {
    const text = { states: {} as never, actionsWaiting: 'Actions waiting', sharedId: 'shared' };
    const note = (over = {}) => ({ path: '0 Inbox/m.md', meetingId: 'id1', recorded: '2026-12-15', title: 'm', actionsPending: false, ...over });

    it('with filing off the rows are exactly what they were', () => {
        expect(meetingItems({ notes: [note({ actionsPending: true })], names: [], text })[0].actions).toEqual(['reviewActions', 'open']);
        expect(meetingItems({ notes: [note()], names: [], text })).toEqual([]);
    });

    it('a finished meeting in the inbox has File as its main step', () => {
        const rows = meetingItems({ notes: [note()], names: [], text, filing: { on: true, inInbox: () => true } });
        expect(rows[0]).toMatchObject({ actions: ['file', 'open'], route: { type: 'file-note', path: '0 Inbox/m.md' } });
    });

    it('a meeting with actions to decide keeps Review actions first and gets File as a second button', () => {
        const rows = meetingItems({ notes: [note({ actionsPending: true })], names: [], text, filing: { on: true, inInbox: () => true } });
        expect(rows[0].actions).toEqual(['reviewActions', 'file', 'open']);
        expect(rows[0].route).toEqual({ type: 'meeting-review', path: '0 Inbox/m.md' });
    });

    it('a meeting outside the inbox is not offered filing', () => {
        expect(meetingItems({ notes: [note()], names: [], text, filing: { on: true, inInbox: () => false } })).toEqual([]);
    });
});

describe('the snapshot counts notes to file', () => {
    it('they are part of the one number', () => {
        const row = { sourceId: 'file:a', group: 'filing' as const, title: 'a', actions: ['file' as const], route: { type: 'file-note' as const, path: 'a' } };
        const s = buildSnapshot(1, [{ group: 'filing', items: [row, row] }], { newRecordings: 0, processing: 0, reading: 0, signedOut: false });
        expect(s.parts.filing).toBe(2);
        expect(s.count).toBe(2);
    });
});

describe('the day timer', () => {
    const setup = (read: () => Promise<never>, now = { t: NOW }) => {
        const timers: Array<{ fn: () => void; ms: number; id: number }> = [];
        const cleared: number[] = [];
        let n = 0;
        const store = new WaitingStore({
            read: read as never,
            timers: { set: (fn, ms) => { timers.push({ fn, ms, id: ++n }); return n; }, clear: (id) => { cleared.push(id); } },
            now: () => now.t,
        });
        return { store, timers, cleared, now };
    };
    const result = (dueAt: number | null) => async () => ({ groups: [], newRecordings: 0, processing: 0, reading: 0, signedOut: false, dueAt }) as never;

    it('wakes the store at the start of the next due day and reads again, re-arming from the new snapshot', async () => {
        const due = new Date('2026-12-18T00:00:00').getTime();
        let dueAt: number | null = due;
        const t = setup(async () => (await result(dueAt)()) as never);
        t.store.request({ immediate: true });
        await vi.waitFor(() => expect(t.store.snapshot()).not.toBeNull());
        const day = t.timers.find((x) => x.ms === due - NOW);
        expect(day).toBeDefined();
        dueAt = null;
        t.now.t = due;
        day!.fn();
        await vi.waitFor(() => expect(t.store.snapshot()!.revision).toBe(2));
        expect(t.timers.filter((x) => x.ms === due - NOW)).toHaveLength(1);
    });

    it('re-setting replaces the timer, and nothing is armed when nothing is set aside', async () => {
        const t = setup(result(null));
        t.store.request({ immediate: true });
        await vi.waitFor(() => expect(t.store.snapshot()).not.toBeNull());
        expect(t.timers).toHaveLength(0);
    });

    it('is released when the store is', async () => {
        const due = NOW + 3600_000;
        const t = setup(result(due));
        t.store.request({ immediate: true });
        await vi.waitFor(() => expect(t.timers).toHaveLength(1));
        t.store.dispose();
        expect(t.cleared).toContain(t.timers[0].id);
    });
});

import { filingOrder, nextToFile } from '../src/services/filing/nextNote';

describe('Next after filing follows the whole list', () => {
    const row = (path: string, actions = ['file']) => ({ sourceId: path, group: 'filing' as const, title: path, actions: actions as never, route: { type: 'file-note' as const, path }, path });
    const groups = [
        { group: 'meetings' as const, items: [{ ...row('m1.md'), group: 'meetings' as const }, { ...row('m2.md', ['open']), group: 'meetings' as const }] },
        { group: 'filing' as const, items: [row('a.md'), row('b.md')] },
    ];
    it('takes the next row that can be filed, across groups, in page order', () => {
        const order = filingOrder(groups);
        expect(nextToFile(order, 'm1.md', groups)).toBe('a.md');
        expect(nextToFile(order, 'a.md', groups)).toBe('b.md');
    });
    it('the last one has no next; a path no longer listed gives the first', () => {
        const order = filingOrder(groups);
        expect(nextToFile(order, 'b.md', groups)).toBeNull();
        expect(nextToFile(order, 'gone.md', groups)).toBe('m1.md');
    });
});

describe('a failed read does not keep a day that has already come', () => {
    it('the incomplete snapshot has no due day, so the timer does not fire again at once', async () => {
        const due = NOW + 1000;
        let fail = false;
        const timers: number[] = [];
        const store = new WaitingStore({
            read: (async () => { if (fail) throw new Error('x'); return { groups: [], newRecordings: 0, processing: 0, reading: 0, signedOut: false, dueAt: due }; }) as never,
            timers: { set: (_fn, ms) => { timers.push(ms); return timers.length; }, clear: () => undefined },
            now: () => NOW,
        });
        store.request({ immediate: true });
        await vi.waitFor(() => expect(store.snapshot()?.dueAt).toBe(due));
        fail = true;
        store.request({ immediate: true });
        await vi.waitFor(() => expect(store.snapshot()?.complete).toBe(false));
        expect(store.snapshot()?.dueAt).toBeNull();
    });
});

describe('a date already in the title is not shown again', () => {
    it('Notes to file shows the day only when the title does not start with it', () => {
        const day = new Date(NOW - 86400000).toISOString().slice(0, 10);
        const out = scanInbox([file(`0 Inbox/${day} Call.md`), file('0 Inbox/Call.md')], opts());
        expect(out.toFile.find((r) => r.title.startsWith(day))!.detail).toBeUndefined();
        expect(out.toFile.find((r) => r.title === 'Call')!.detail).toBe(day);
    });
});
