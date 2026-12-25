/**
 * Raising a meeting action on a person's agenda settles it, and Undo reopens it. The record only grows, so Undo is one more entry in the
 * existing shape; these tests read it as the record is read today and as the log rebuilds it, and check no row shows it as a failed send.
 */
import { describe, it, expect, vi } from 'vitest';
import { MeetingActionsService, STATUS_CHANGED, ACTIONS_CHANGED, type Selection } from '../src/services/meetingPipeline/meetingActionsService';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { buildReviewModel, type ScannedMeeting } from '../src/services/meetingPipeline/reviewModel';
import { appendRevision, decodeLedger, replayLog, rowStatus, currentRevision } from '../src/services/meetingPipeline/meetingActionsLedger';
import { err, ok } from '../src/core/result';

const MEETING = '123e4567-e89b-42d3-a456-426614174000';
const MY = ['Louis Strydom'];
const NOTE = ['---', `aio-meeting-id: ${MEETING}`, '---', '# Board', '', '## Actions', '', '### Louis Strydom', '- [ ] Draft the plan ^aio-aaaaaa', '', '### Unassigned', '- [ ] Check the budget ^aio-dddddd', ''].join('\n');
const scan = (text = NOTE): ScannedMeeting[] => [{ notePath: 'n.md', title: 'Board', recorded: '2026-12-18', meetingId: MEETING, voice: false, parsed: parseMeetingActions(text, MY, false), actionsStatus: '' }];

function world(reviewer: 'this' | 'other' = 'this') {
    let data: Record<string, unknown> = {};
    const files = new Map<string, string>();
    const plugin = {
        settings: { meetingActionsDeviceId: reviewer === 'this' ? 'aaaa0000-0000' : 'bbbb0000-0000', sweepApprovals: [] },
        saveSettings: async () => undefined,
        loadData: async () => JSON.parse(JSON.stringify(data)) as unknown,
        saveData: async (d: Record<string, unknown>) => { data = JSON.parse(JSON.stringify(d)) as Record<string, unknown>; },
        manifest: { dir: 'plugin' },
        app: {
            loadLocalStorage: () => 'aaaa0000-0000', saveLocalStorage: () => undefined,
            vault: { getMarkdownFiles: () => [], adapter: { exists: async (p: string) => files.has(p), read: async (p: string) => files.get(p) ?? '', append: async (p: string, t: string) => { files.set(p, (files.get(p) ?? '') + t); }, write: async (p: string, t: string) => { files.set(p, t); }, mkdir: async () => undefined } },
        },
    };
    const s = new MeetingActionsService(plugin as never);
    const rowOf = async (id: string, text = NOTE): Promise<Selection> => {
        const model = await buildReviewModel(scan(text), s.store.get(), []);
        const meeting = model.meetings[0];
        return { meeting, row: meeting.rows.find((r) => r.line.blockId === id)! };
    };
    return { s, rowOf, data: () => data, files };
}

describe('clearing one note from the filing window', () => {
    it('dismisses every open action of that note in one go, and refuses when none is open or the note is not a meeting', async () => {
        const { s } = world();
        await s.store.load();
        vi.spyOn(s, 'open').mockImplementation(async () => ok(await buildReviewModel(scan(), s.store.get(), [])));
        const done = await s.clearMeeting('n.md');
        expect(done.ok && done.value.map((d) => d.sel.row.line.blockId)).toEqual(['aio-aaaaaa', 'aio-dddddd']);
        expect(currentRevision(s.store.get(), done.ok ? done.value[0].sel.row.key : '')!.state).toBe('dismissed');
        expect(await s.clearMeeting('n.md')).toEqual(err(STATUS_CHANGED));
        expect(await s.clearMeeting('other.md')).toEqual(err(STATUS_CHANGED));
    });
});

describe('nothing to track in a meeting, then Undo', () => {
    it('dismisses every action at once, an unassigned one without making it the person\'s own, and Undo reopens them all', async () => {
        const { s, rowOf } = world();
        await s.store.load();
        const sels = [await rowOf('aio-aaaaaa'), await rowOf('aio-dddddd')];
        const done = await s.dismissAll(sels);
        if (!done.ok) throw new Error(done.error);
        expect(done.value.map((d) => d.receipt.blockId)).toEqual(['aio-aaaaaa', 'aio-dddddd']);
        expect((await buildReviewModel(scan(), s.store.get(), [])).pending).toBe(0);
        expect(currentRevision(s.store.get(), `${MEETING}#aio-dddddd`)).toMatchObject({ state: 'dismissed' });
        expect(currentRevision(s.store.get(), `${MEETING}#aio-dddddd`)!.claimed).toBeUndefined();
        expect((await s.undoDismissed(done.value)).ok).toBe(true);
        const back = await buildReviewModel(scan(), s.store.get(), []);
        expect(back.meetings[0].rows.map((r) => [r.state, r.ownerKind])).toEqual([['open', 'mine'], ['open', 'unassigned']]);
    });

    it('Undo reopens none when one was decided again since', async () => {
        const { s, rowOf } = world();
        await s.store.load();
        const done = await s.dismissAll([await rowOf('aio-aaaaaa'), await rowOf('aio-dddddd')]);
        if (!done.ok) throw new Error(done.error);
        await s.undoRaise(done.value[1].sel, done.value[1].receipt);
        expect(await s.undoDismissed(done.value)).toEqual(err(STATUS_CHANGED));
        expect(currentRevision(s.store.get(), `${MEETING}#aio-aaaaaa`)!.state).toBe('dismissed');
    });
});

describe('a window that is behind', () => {
    it('dismisses nothing when one of the actions was sent or decided on since', async () => {
        for (const state of ['queued', 'sent', 'not-mine'] as const) {
            const { s, rowOf } = world();
            await s.store.load();
            const sels = [await rowOf('aio-aaaaaa'), await rowOf('aio-dddddd')];
            const { key, fingerprint, line } = sels[1].row;
            await s.store.save(appendRevision(s.store.get(), key, { fingerprint, text: line.text, decision: state === 'not-mine' ? 'not-mine' : 'send', state, kind: 'next_action', at: '2026-12-18T10:00:00.000Z', ...(state === 'not-mine' ? {} : { exportId: 'e1' }) }, 1), null);
            expect(await s.dismissAll(sels)).toEqual(err(STATUS_CHANGED));
            expect(currentRevision(s.store.get(), key)!.state).toBe(state);
            expect(currentRevision(s.store.get(), sels[0].row.key)).toBeUndefined();
        }
    });
});

describe('raise, then Undo', () => {
    it('settles the action, and Undo reopens it as an ordinary open row', async () => {
        const { s, rowOf } = world();
        await s.store.load();
        const sel = await rowOf('aio-aaaaaa');
        const raised = await s.dismissForRaise(sel);
        expect(raised.ok).toBe(true);
        if (!raised.ok) return;
        expect(raised.value).toMatchObject({ blockId: 'aio-aaaaaa', rev: 1 });
        const gone = await buildReviewModel(scan(), s.store.get(), []);
        expect(gone.meetings[0].rows.map((r) => r.line.blockId)).toEqual(['aio-dddddd']);
        expect(await s.undoRaise(sel, raised.value)).toEqual({ ok: true, value: undefined });
        const model = await buildReviewModel(scan(), s.store.get(), []);
        const row = model.meetings[0].rows.find((r) => r.line.blockId === 'aio-aaaaaa')!;
        expect(row).toMatchObject({ state: 'open', selectable: true });
        expect(model.meetings[0].pending).toBe(2);
        // no failed or held row anywhere
        expect(model.meetings[0].rows.filter((r) => r.state === 'failed')).toEqual([]);
    });

    it('the entry is in the shape an older version reads: a failed revision with a code, no export id, a fingerprint that matches no line', async () => {
        const { s, rowOf, data } = world();
        await s.store.load();
        const sel = await rowOf('aio-aaaaaa');
        const raised = await s.dismissForRaise(sel);
        if (!raised.ok) throw new Error(raised.error);
        await s.undoRaise(sel, raised.value);
        const stored = decodeLedger(data()['meeting-actions']);
        expect(stored.status).toBe('ok');
        if (stored.status !== 'ok') return;
        const revisions = stored.ledger.entries[`${MEETING}#aio-aaaaaa`].revisions;
        expect(revisions.map((r) => [r.rev, r.state, r.decision, r.code])).toEqual([[1, 'dismissed', 'dismiss', undefined], [2, 'failed', 'dismiss', 'undone']]);
        expect(revisions[1].exportId).toBeUndefined();
        expect(rowStatus(stored.ledger, `${MEETING}#aio-aaaaaa`, sel.row.fingerprint)).toBe('open');
    });

    it('the log rebuilds the same record', async () => {
        const { s, rowOf, files } = world();
        await s.store.load();
        const sel = await rowOf('aio-aaaaaa');
        const raised = await s.dismissForRaise(sel);
        if (!raised.ok) throw new Error(raised.error);
        await s.undoRaise(sel, raised.value);
        const log = [...files.entries()].find(([p]) => p.includes('log-'))![1];
        const rebuilt = replayLog({ v: 1, lastSeq: 0, entries: {}, quarantine: [] }, log).ledger;
        expect(rebuilt.entries).toEqual(s.store.get().entries);
    });

    it('a second raise and Undo work on the same action', async () => {
        const { s, rowOf } = world();
        await s.store.load();
        for (let i = 0; i < 2; i++) {
            const sel = await rowOf('aio-aaaaaa');
            expect(sel.row.state).toBe('open');
            const raised = await s.dismissForRaise(sel);
            if (!raised.ok) throw new Error(raised.error);
            expect((await s.undoRaise(sel, raised.value)).ok).toBe(true);
        }
        expect(s.store.get().entries[`${MEETING}#aio-aaaaaa`].revisions.map((r) => r.rev)).toEqual([1, 2, 3, 4]);
    });

    it('an action taken from Unassigned keeps its claim through raise and Undo', async () => {
        const { s, rowOf } = world();
        await s.store.load();
        const sel = { ...(await rowOf('aio-dddddd')), claimed: true };
        const raised = await s.dismissForRaise(sel);
        if (!raised.ok) throw new Error(raised.error);
        await s.undoRaise(sel, raised.value);
        expect(currentRevision(s.store.get(), `${MEETING}#aio-dddddd`)).toMatchObject({ state: 'failed', code: 'undone', claimed: true });
    });

    it('refuses when the latest entry is not the one this raise made', async () => {
        const { s, rowOf } = world();
        await s.store.load();
        const sel = await rowOf('aio-aaaaaa');
        const raised = await s.dismissForRaise(sel);
        if (!raised.ok) throw new Error(raised.error);
        // Undone, then decided again from the list as it now is: the raise is no longer the latest entry
        expect((await s.undoRaise(sel, raised.value)).ok).toBe(true);
        expect((await s.settle([await rowOf('aio-aaaaaa')], 'not-mine')).ok).toBe(true);
        expect(await s.undoRaise(sel, raised.value)).toEqual(err(STATUS_CHANGED));
        expect(await s.undoRaise(sel, { ...raised.value, rev: 9 })).toEqual(err(STATUS_CHANGED));
    });

    it('refuses on a computer that does not review, and when the actions moved to other people', async () => {
        const other = world('other');
        const sel = await other.rowOf('aio-aaaaaa');
        expect(await other.s.dismissForRaise(sel)).toEqual(err('meeting-actions-other-device'));
        expect(await other.s.undoRaise(sel, { blockId: 'aio-aaaaaa', rev: 1, fingerprint: 'x' })).toEqual(err('meeting-actions-other-device'));
        const { s, rowOf } = world();
        await s.store.load();
        const moved = await rowOf('aio-aaaaaa');
        moved.meeting.relabels = 1;
        expect(await s.dismissForRaise(moved)).toEqual(err(ACTIONS_CHANGED));
    });

    it('a failed save writes nothing: the action stays open', async () => {
        const { s, rowOf, files } = world();
        await s.store.load();
        const sel = await rowOf('aio-aaaaaa');
        const adapter = (s as unknown as { plugin: { app: { vault: { adapter: { append: () => Promise<void> } } } } }).plugin.app.vault.adapter;
        adapter.append = async () => { throw new Error('disk full'); };
        const r = await s.dismissForRaise(sel);
        expect(r.ok).toBe(false);
        expect(files.size).toBe(0);
        const model = await buildReviewModel(scan(), s.store.get(), []);
        expect(model.meetings[0].rows.map((x) => x.state)).toEqual(['open', 'open']);
    });
});

describe('a meeting with a raised row is not marked reviewed until its window closes', () => {
    it('held: the note is not touched, however often the window reads; released: it is looked at again', async () => {
        const { s } = world();
        await s.store.load();
        const looked: string[] = [];
        const priv = s as unknown as { markReviewed(scanned: unknown[], model: unknown): Promise<void> };
        const scanned = [{ notePath: 'n.md', actionsStatus: 'pending', meetingId: MEETING, parsed: { lines: [{}] } }];
        const model = { meetings: [{ notePath: 'n.md', pending: 0, rows: [] }] };
        (s as unknown as { plugin: { app: { vault: { getAbstractFileByPath: (p: string) => null } } } }).plugin.app.vault = { ...(s as never as { plugin: { app: { vault: object } } }).plugin.app.vault, getMarkdownFiles: () => [], getAbstractFileByPath: (p: string) => { looked.push(p); return null; } } as never;
        s.holdReviewed('n.md');
        await priv.markReviewed(scanned, model);
        expect(looked).toEqual([]);
        await s.releaseReviewed(['n.md']);
        await priv.markReviewed(scanned, model);
        expect(looked.filter((p) => p.endsWith('.md') && !p.includes('Decisions') && p !== 'Inbox sweep report.md')).toEqual(['n.md']);
    });
});
