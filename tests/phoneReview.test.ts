/** Review meeting actions on a computer and a phone: the same decisions on both, and never two tasks for one action. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => ({ ...(await orig<typeof import('obsidian')>()), requestUrl: vi.fn() }));

import { Platform } from 'obsidian';
import { MEETING_PATH, meetingText } from './helpers/choiceWorld';
import { Device, freshGoogle, google, googleTasks, sync } from './helpers/devices';
import { buildCombinedScript } from '../src/services/googleScript/combinedScript';
import { buildTasksScript } from '../src/services/inboxSweep/tasksScriptTemplate';
import { currentRevision, type MeetingActionsLedger, type Revision } from '../src/services/meetingPipeline/meetingActionsLedger';

const PC = 'aaaa0000-0000-4000-8000-000000000001', PHONE = 'bbbb0000-0000-4000-8000-000000000002', THIRD = 'cccc0000-0000-4000-8000-000000000003';
const RUN = 'Run an analysis';
const KEY = '11111111-2222-4333-8444-555555555555#aio-aaaaaa';
const mobile = (on: boolean): void => { (Platform as { isMobile: boolean }).isMobile = on; };
/** The phone acts while the app believes it is one */
const onPhone = async <T>(run: () => Promise<T>): Promise<T> => { mobile(true); try { return await run(); } finally { mobile(false); } };
const computer = (over: Record<string, unknown> = {}): Device => new Device(PC, { meetingActionsDeviceId: PC, ...over });
const phone = (): Device => new Device(PHONE);
const oldSend = (): MeetingActionsLedger => ({ v: 1, lastSeq: 1, quarantine: [], entries: { [KEY]: { revisions: [{ rev: 1, fingerprint: 'x', text: RUN, decision: 'send', state: 'sent', kind: 'next_action', at: '2026-12-01T10:00:00.000Z', exportId: 'aio-12345678-1234-4123-8123-123456789abc' } as Revision] } } }) as never;

// A retry waits; the test does not
beforeEach(() => { freshGoogle(undefined); vi.stubGlobal('window', { setTimeout: (fn: () => void) => { queueMicrotask(fn); return 0; }, clearTimeout: () => undefined }); });
afterEach(() => { mobile(false); vi.unstubAllGlobals(); });

async function pair(): Promise<{ pc: Device; ph: Device }> {
    const pc = computer(), ph = phone();
    await pc.service.shareAtStart();
    sync(pc, ph);
    return { pc, ph };
}

describe('who may decide', () => {
    it('a phone waits until it has read what the computer decided, and then needs no press', async () => {
        const pc = computer(), ph = phone();
        await onPhone(async () => {
            expect((await ph.service.open()).ok).toBe(true);
            expect(ph.service.reviewer()).toBe('other');
            expect(await ph.send(RUN)).toEqual({ ok: false, error: 'meeting-actions-other-device' });
        });
        await pc.service.shareAtStart();
        expect(pc.decisions().size).toBe(1);
        sync(pc, ph);
        await onPhone(async () => { await ph.service.open(); expect(ph.service.reviewer()).toBe('this'); });
        expect(ph.settings.meetingActionsDeviceId).toBe('');
        expect(googleTasks()).toEqual([]);
    });

    it.each([['empty', () => ''], ['cut off', (t: string) => t.slice(0, t.length - 60)], ['changed', (t: string) => t.replace(/[A-Za-z0-9+/]{20}/, 'AAAAAAAAAAAAAAAAAAAA')]])('a file that is %s gives no right, and is never written over', async (_n, spoil) => {
        const pc = computer(), ph = phone();
        await pc.service.shareAtStart();
        const [path, text] = [...pc.decisions()][0];
        ph.put(path, spoil(text));
        await onPhone(async () => { await ph.service.open(); expect(ph.service.reviewer()).toBe('other'); expect(ph.service.files.unreadable).toBe(1); });
        pc.put(path, spoil(text));
        await pc.send(RUN);
        expect(pc.disk.get(path)).toBe(spoil(text));
        expect([...pc.decisions().keys()]).toHaveLength(2);
    });

    it('files arrive one at a time: the right comes with the last one', async () => {
        const pc = computer();
        const l = oldSend();
        l.entries['m#aio-old'] = { revisions: [{ ...l.entries[KEY].revisions[0], at: '2025-02-01T10:00:00.000Z', exportId: 'aio-12345678-1234-4123-8123-123456789abd' }] };
        pc.data['meeting-actions'] = l;
        await pc.service.shareAtStart();
        const files = [...pc.decisions()];
        expect(files).toHaveLength(2);
        for (const first of [0, 1]) {
            const ph = phone();
            await onPhone(async () => {
                ph.put(...files[first]);
                await ph.service.open();
                expect(ph.service.reviewer()).toBe('other');
                ph.put(...files[1 - first]);
                await ph.service.open();
                expect(ph.service.reviewer()).toBe('this');
            });
        }
    });

    it('a take-over without those files works, and no third device relies on it', async () => {
        const ph = phone(), third = new Device(THIRD);
        await onPhone(async () => {
            await ph.service.open();
            await ph.service.claimReviewer();
            expect(await ph.send(RUN)).toEqual({ ok: true, value: { sent: 1 } });
            sync(ph, third);
            await third.service.open();
            expect(third.service.reviewer()).toBe('other');
        });
    });

    it('two computers that import and share no settings: the second does not vouch for what the first sent', async () => {
        const a = new Device(PC, { meetingActionsDeviceId: PC }), b = new Device(THIRD, { plaudImportDeviceId: THIRD });
        await a.send(RUN);
        // Only the notes went over, not the decision files yet
        for (const [p, t] of a.disk) if (!a.decisions().has(p)) b.put(p, t);
        await b.service.shareAtStart();
        const ph = phone();
        sync(b, ph);
        await onPhone(async () => { await ph.service.open(); expect(ph.service.reviewer()).toBe('other'); });
        // The window on B takes the review, as it always did; it still does not vouch
        await b.service.open(); await b.service.claimReviewer(); await b.service.open();
        sync(b, ph);
        await onPhone(async () => { await ph.service.open(); expect(ph.service.reviewer()).toBe('other'); });
    });
});

describe('one task for one action', () => {
    it('sent on the phone: gone on the computer, and the other way round', async () => {
        const { pc, ph } = await pair();
        await onPhone(() => ph.send(RUN));
        expect(googleTasks()).toEqual(['Run an analysis across the three pilots']);
        sync(pc, ph);
        expect(await pc.row(RUN)).toBeNull();
        await pc.send('Book');
        sync(pc, ph);
        await onPhone(async () => { expect(await ph.row('Book')).toBeNull(); });
        expect(googleTasks()).toHaveLength(2);
    });

    it('both send before either knows of the other: one task, sent on both', async () => {
        const { pc, ph } = await pair();
        await pc.send(RUN);
        await onPhone(() => ph.send(RUN));
        expect(googleTasks()).toHaveLength(1);
        sync(pc, ph);
        expect(await pc.row(RUN)).toBeNull();
        await onPhone(async () => { expect(await ph.row(RUN)).toBeNull(); });
    });

    it('an old window cannot dismiss over a newer decision, also when the words changed in between', async () => {
        const { pc } = await pair();
        const old = (await pc.row(RUN))!;
        pc.put(MEETING_PATH, meetingText().replace('the three pilots', 'all pilots'));
        expect((await pc.service.settle([(await pc.row('Run an analysis'))!], 'not-mine')).ok).toBe(true);
        pc.put(MEETING_PATH, meetingText());
        expect((await pc.service.dismissAll([old])).ok).toBe(false);
    });

    it('the decision files cannot be looked at: nothing is decided or sent', async () => {
        const { pc } = await pair();
        const row = (await pc.row(RUN))!;
        const vault = (pc.plugin2 as { app: { vault: Record<string, unknown> } }).app.vault;
        vault.getMarkdownFiles = vault.getFiles = () => { throw new Error('disk'); };
        expect(await pc.service.settle([row], 'dismiss')).toEqual({ ok: false, error: 'meeting-actions-files-not-read' });
        expect(googleTasks()).toHaveLength(0);
    });

    it('what was learned from another device stays when its file is gone after a restart', async () => {
        const { pc, ph } = await pair();
        await pc.service.settle([(await pc.row(RUN))!], 'dismiss');
        sync(pc, ph);
        await onPhone(async () => { expect(await ph.row(RUN)).toBeNull(); });
        expect(JSON.stringify(ph.data['meeting-actions'])).toContain('dismissed');
    });

    it('Google has it with other words, then dismissed and undone: still only by "Send as new"', async () => {
        const pc = computer();
        const base = { text: 'x', kind: 'next_action' as const };
        pc.data['meeting-actions'] = { v: 1, lastSeq: 2, quarantine: [], entries: { [KEY]: { revisions: [
            { ...base, rev: 1, fingerprint: 'x', decision: 'send', state: 'failed', code: 'tasks-conflict', exportId: 'aio-00000000-0000-4000-8000-000000000001', at: '2027-01-01T00:00:00.000Z' },
            { ...base, rev: 2, fingerprint: 'undone:x', decision: 'dismiss', state: 'failed', code: 'undone', at: '2027-01-02T00:00:00.000Z' },
        ] } } };
        const at = (await pc.row(RUN))!;
        expect([at.row.state, at.row.code, at.row.selectable]).toEqual(['failed', 'tasks-conflict', false]);
        expect(await pc.service.send([{ ...at, kind: 'next_action' }])).toMatchObject({ ok: true, value: { sent: 0, refused: [{ code: 'tasks-conflict' }] } });
    });

    it('a computer that is named later in the same session says then that it knows everything', async () => {
        const pc = new Device(PC), ph = phone();
        await pc.service.shareAtStart();

        pc.settings.meetingActionsDeviceId = PC;
        pc.settings.plaudImportDeviceId = PC;
        await pc.service.shareAtStart();
        sync(pc, ph);
        await onPhone(async () => { await ph.service.open(); expect(ph.service.reviewer()).toBe('this'); });
    });

    it('two times "Give it an id" at the same moment on the same words: two ids', async () => {
        const { pc } = await pair();
        pc.put(MEETING_PATH, `${meetingText()}\n### Louis\n- [ ] Call back\n- [ ] Call back\n`);
        await Promise.all([pc.service.giveId(MEETING_PATH, 'Call back'), pc.service.giveId(MEETING_PATH, 'Call back')]);
        const ids = [...pc.disk.get(MEETING_PATH)!.matchAll(/Call back \^(\S+)/g)].map((m) => m[1]);
        expect(new Set(ids).size).toBe(2);
    });

    it.each([['first', () => freshGoogle(buildTasksScript({ secret: 'S', approvedListId: 'LA' }))], ['third', () => freshGoogle(buildCombinedScript({ secret: 'S', tasks: { automatic: true } }), { 'cfg:lists': JSON.stringify({ main: 'LA', ids: ['LA', 'LB'], revision: 1 }) })]])('the %s version of the script does the same', async (_n, script) => {
        script();
        const { pc, ph } = await pair();
        await pc.send(RUN);
        await onPhone(() => ph.send(RUN));
        expect(googleTasks()).toHaveLength(1);
        await onPhone(async () => { expect(await ph.row(RUN)).toBeNull(); });
    });

    it.each([['finished', (t: { status?: string; deleted?: boolean }) => { t.status = 'completed'; }], ['deleted', (t: { deleted?: boolean }) => { t.deleted = true; }], ['gone', null]])('the task was %s in Google since: still no second one', async (_n, change) => {
        const { pc, ph } = await pair();
        await pc.send(RUN);
        if (change) change(google.world.lists.LA[0] as never); else google.world.lists.LA = [];
        const before = google.world.seq;
        await onPhone(() => ph.send(RUN));
        expect(google.world.seq).toBe(before);
    });

    it('offline on the phone, then sent from the computer, then online: one task', async () => {
        const { pc, ph } = await pair();
        google.offline = true;
        await onPhone(() => ph.send(RUN));
        google.offline = false;
        sync(pc, ph);
        const at = await pc.row(RUN);
        expect(at?.row.state).toBe('failed');
        expect(await pc.send(RUN)).toEqual({ ok: true, value: { sent: 1 } });
        expect(googleTasks()).toHaveLength(1);
        sync(pc, ph);
        await onPhone(async () => { const own = await ph.row(RUN); if (own) await ph.press({ ...own, kind: 'next_action' }); });
        expect(googleTasks()).toHaveLength(1);
    }, 30_000);

    it('other words on the two devices: Google has it, no tick, and only "Send as new" makes a second', async () => {
        const { pc, ph } = await pair();
        await pc.send(RUN);
        ph.put(MEETING_PATH, meetingText().replace('the three pilots', 'all pilots'));
        await onPhone(async () => {
            await ph.send(RUN);
            for (let i = 0; i < 2; i++) {
                const at = await ph.row(RUN);
                expect(at?.row).toMatchObject({ state: 'failed', code: 'tasks-conflict', selectable: false });
                expect(await ph.press({ ...at!, kind: 'next_action' })).toMatchObject({ ok: true, value: { sent: 0, refused: [{ code: 'tasks-conflict' }] } });
                expect(googleTasks()).toHaveLength(1);
            }
            await ph.send(RUN, { asNew: true });
        });
        expect(googleTasks()).toEqual(['Run an analysis across the three pilots', 'Run an analysis across all pilots']);
    });

    it('an action sent under an old random id is known on the phone and not sent again', async () => {
        const pc = computer(), ph = phone();
        // Sent by an older version: a real one, so its fingerprint fits
        await pc.send(RUN);
        const l = structuredClone(pc.data['meeting-actions']) as MeetingActionsLedger;
        for (const r of l.entries[KEY].revisions) { delete r.by; delete r.send; delete r.n; r.exportId = 'aio-12345678-1234-4123-8123-123456789abc'; }
        const old = computer();
        old.data['meeting-actions'] = l;
        await old.service.shareAtStart();
        sync(old, ph);
        await onPhone(async () => { expect(await ph.row(RUN)).toBeNull(); });
    });

    it('without the script connected on this phone nothing is queued, and Dismiss works', async () => {
        const { pc, ph } = await pair();
        (ph.plugin2 as { secretStorageService: { getSecret: () => Promise<null> } }).secretStorageService.getSecret = async () => null;
        await onPhone(async () => {
            expect(await ph.send(RUN)).toEqual({ ok: false, error: 'tasks-no-secret' });
            const at = (await ph.row(RUN))!;
            expect((await ph.service.settle([at], 'dismiss')).ok).toBe(true);
        });
        sync(pc, ph);
        expect(await pc.row(RUN)).toBeNull();
        expect(googleTasks()).toEqual([]);
    });
});

describe('decisions on both', () => {
    it('dismissed, undone and dismissed again travel in every order', async () => {
        const { pc, ph } = await pair();
        const at = (await pc.row(RUN))!;
        const done = await pc.service.dismissAll([at]);
        const first = new Map(pc.decisions());
        if (!done.ok) throw new Error(done.error);
        expect((await pc.service.undoDismissed(done.value)).ok).toBe(true);
        sync(pc, ph);
        await onPhone(async () => { expect((await ph.row(RUN))?.row.state).toBe('open'); });
        // An older copy arrives late: nothing goes back
        for (const [p, t] of first) ph.put(p, t);
        await onPhone(async () => { expect((await ph.row(RUN))?.row.state).toBe('open'); });
    });

    it('two devices with one copied id, and a sync that keeps one of two versions: both decisions come back', async () => {
        const a = computer();
        await a.service.shareAtStart();
        const b = computer();
        sync(a, b);
        await a.send(RUN); await b.send('Book');
        sync(a, b);
        for (const d of [a, b, a]) { await d.service.open(); sync(d === a ? b : a, d); }
        for (const d of [a, b]) { expect(await d.row(RUN)).toBeNull(); expect(await d.row('Book')).toBeNull(); }
        expect(googleTasks()).toHaveLength(2);
    });

    it('a protected folder: the decision stands here and the window can say why others miss it', async () => {
        const pc = computer({ protectedFolders: ['AI-Organiser'] });
        await pc.send(RUN);
        expect(await pc.row(RUN)).toBeNull();
        expect(pc.decisions().size).toBe(0);
        expect(pc.service.files.unshared).toBe('meeting-actions-files-protected');
    });

    it('plugin data from the other device over this one\'s: the later decision keeps both', async () => {
        const { pc } = await pair();
        await pc.send(RUN);
        pc.data['meeting-actions'] = { v: 1, entries: {}, quarantine: [], lastSeq: 40 };
        await pc.service.settle([(await pc.row('Book'))!], 'dismiss');
        const entries = (pc.data['meeting-actions'] as MeetingActionsLedger);
        expect(currentRevision(entries, KEY)?.state).toBe('sent');
        expect(Object.keys(entries.entries)).toHaveLength(2);
    });

    it('opening again writes nothing', async () => {
        const { pc, ph } = await pair();
        await pc.send(RUN);
        sync(pc, ph);
        await onPhone(() => ph.service.open());
        const [x, y] = [JSON.stringify([...pc.disk]), JSON.stringify([...ph.disk])];
        await pc.service.open(); await onPhone(() => ph.service.open());
        expect([JSON.stringify([...pc.disk]), JSON.stringify([...ph.disk])]).toEqual([x, y]);
    });
});
