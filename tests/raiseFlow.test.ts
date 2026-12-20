/**
 * The order of "Raise with…" and Undo in both review windows, with a failure forced at each step. After every case the matter is in the
 * action, or on the agenda, or both: never in neither.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createTFolder } from './mocks/obsidian';
import { World } from './helpers/raiseWorld';
import { err, ok } from '../src/core/result';
import { raiseMeetingAction, raiseSweepItem, undoRaise, type RaiseRequest } from '../src/services/rhythm/raiseFlow';
import { closeRaiseWindow } from '../src/services/rhythm/raiseTopic';
import { openTopics } from '../src/services/rhythm/agendaSection';
import { itemKeys } from '../src/services/inboxSweep/sweepItemIdentity';

let w: World;
let p: ReturnType<World['plugin']>;
const ANNA = '# Anna\n\n## Agenda\n\n- [ ] Old\n';
const LINE = '- [ ] Agree the budget [[0 Inbox/Meeting]]';
const sel = { meeting: { notePath: '0 Inbox/Meeting.md' }, row: { key: 'k1' } } as never;
let n = 0;
const req = (over: Partial<RaiseRequest> = {}): RaiseRequest => ({ person: { path: '5 People/Anna.md' }, text: 'Agree the budget', sourcePath: '0 Inbox/Meeting.md', raiseId: `r${++n}`, windowId: 'w1', ...over });
const topics = (): string[] => openTopics(w.disk.get('5 People/Anna.md') ?? '').map((t) => t.raw);

/** A stand-in for the meeting service that keeps the state of one action */
function service(reviewer: 'this' | 'other' = 'this') {
    const s = { open: true, rev: 0, failDismiss: 0, failUndo: false, dismissCalls: 0 };
    return Object.assign(s, {
        reviewer: () => reviewer,
        dismissForRaise: async () => { s.dismissCalls++; if (s.failDismiss > 0) { s.failDismiss--; return err('write-failed'); } s.open = false; s.rev++; return ok({ blockId: 'aio-a', rev: s.rev, fingerprint: 'f' }); },
        undoRaise: async (_sel: unknown, receipt: { rev: number }) => { if (s.failUndo) return err('write-failed'); if (receipt.rev !== s.rev || s.open) return err('meeting-changes-status-changed'); s.open = true; return ok(undefined); },
    });
}

beforeEach(() => {
    w = new World();
    w.files.set('5 People', createTFolder('5 People'));
    w.files.set('0 Inbox', createTFolder('0 Inbox'));
    w.add('0 Inbox/Meeting.md', 'meeting');
    w.add('5 People/Anna.md', ANNA);
    p = w.plugin();
});

describe('meeting row', () => {
    it('raise: the topic is written and the action decided; Undo reopens it and takes the line back', async () => {
        const svc = service();
        const r = await raiseMeetingAction(p as never, svc as never, sel, req());
        expect(r.ok).toBe(true);
        expect(topics()).toContain(LINE);
        expect(svc.open).toBe(false);
        if (!r.ok) return;
        expect((await undoRaise(p as never, svc as never, r.value)).ok).toBe(true);
        expect(svc.open).toBe(true);
        expect(topics()).not.toContain(LINE);
        expect(w.disk.get('5 People/Anna.md')).toBe(ANNA);
    });

    it('another computer reviews: nothing is written, not even the topic', async () => {
        const svc = service('other');
        const r = await raiseMeetingAction(p as never, svc as never, sel, req());
        expect(r).toEqual({ ok: false, error: 'meeting-actions-other-device' });
        expect(w.disk.get('5 People/Anna.md')).toBe(ANNA);
    });

    it('the second step fails: the topic stays, the action stays open, pressing again gives one topic and one decision', async () => {
        const svc = service();
        svc.failDismiss = 1;
        const row = req();
        expect((await raiseMeetingAction(p as never, svc as never, sel, row)).ok).toBe(false);
        expect(svc.open).toBe(true);
        expect(topics().filter((t) => t === LINE)).toHaveLength(1);
        const again = await raiseMeetingAction(p as never, svc as never, sel, row);
        expect(again.ok).toBe(true);
        expect(topics().filter((t) => t === LINE)).toHaveLength(1);
        expect(svc.open).toBe(false);
        // and the row that had to be pressed again is still the one that added the line: Undo takes it away
        if (!again.ok) return;
        expect(again.value.added).toBe(true);
        expect((await undoRaise(p as never, svc as never, again.value)).ok).toBe(true);
        expect(w.disk.get('5 People/Anna.md')).toBe(ANNA);
    });

    it.each([
        ['edited', (t: string) => t.replace('Agree the budget', 'Agree the budget today')],
        ['ticked', (t: string) => t.replace('- [ ] Agree', '- [x] Agree')],
        ['doubled', (t: string) => `${t}${LINE}\n`],
        ['gone', (t: string) => t.replace(`${LINE}\n`, '')],
    ])('the topic was %s: nothing is changed and the action stays decided', async (_name, change) => {
        const svc = service();
        const r = await raiseMeetingAction(p as never, svc as never, sel, req());
        if (!r.ok) throw new Error('raise');
        w.disk.set('5 People/Anna.md', change(w.disk.get('5 People/Anna.md')!));
        const before = w.disk.get('5 People/Anna.md');
        const u = await undoRaise(p as never, svc as never, r.value);
        expect(u).toEqual({ ok: false, error: 'topic-changed' });
        expect(svc.open).toBe(false);
        expect(w.disk.get('5 People/Anna.md')).toBe(before);
    });

    it('reopening fails: nothing changes, the line stays', async () => {
        const svc = service();
        const r = await raiseMeetingAction(p as never, svc as never, sel, req());
        if (!r.ok) throw new Error('raise');
        svc.failUndo = true;
        expect((await undoRaise(p as never, svc as never, r.value)).ok).toBe(false);
        expect(svc.open).toBe(false);
        expect(topics()).toContain(LINE);
    });

    it('removing the line fails: the action is decided again, so the matter is on the agenda; Undo can be tried again', async () => {
        const svc = service();
        const r = await raiseMeetingAction(p as never, svc as never, sel, req());
        if (!r.ok) throw new Error('raise');
        w.failProcess = true;
        const u = await undoRaise(p as never, svc as never, r.value);
        expect(u.ok).toBe(false);
        expect(svc.open).toBe(false);
        expect(topics()).toContain(LINE);
        w.failProcess = false;
        expect((await undoRaise(p as never, svc as never, r.value)).ok).toBe(true);
        expect(svc.open).toBe(true);
        expect(topics()).not.toContain(LINE);
    });

    it('removing the line fails and so does deciding again: the matter is in both places, and it says so', async () => {
        const svc = service();
        const r = await raiseMeetingAction(p as never, svc as never, sel, req());
        if (!r.ok) throw new Error('raise');
        w.failProcess = true;
        svc.failDismiss = 5;
        expect(await undoRaise(p as never, svc as never, r.value)).toEqual({ ok: false, error: 'raise-undo-failed' });
        expect(svc.open).toBe(true);
        expect(topics()).toContain(LINE);
    });

    it('a topic that was on the agenda before: Undo reopens the action and leaves the line', async () => {
        w.disk.set('5 People/Anna.md', `${ANNA}${LINE}\n`);
        const svc = service();
        const r = await raiseMeetingAction(p as never, svc as never, sel, req());
        if (!r.ok) throw new Error('raise');
        expect(r.value.added).toBe(false);
        expect((await undoRaise(p as never, svc as never, r.value)).ok).toBe(true);
        expect(svc.open).toBe(true);
        expect(topics()).toContain(LINE);
    });

    it.each([['first then second'], ['second then first']])('two actions with the same words, undone %s: the line goes with the last', async (order) => {
        const s1 = service(); const s2 = service();
        const a = await raiseMeetingAction(p as never, s1 as never, sel, req());
        const b = await raiseMeetingAction(p as never, s2 as never, sel, req());
        if (!a.ok || !b.ok) throw new Error('raise');
        const [x, y] = order === 'first then second' ? [a.value, b.value] : [b.value, a.value];
        const sx = order === 'first then second' ? s1 : s2;
        const sy = order === 'first then second' ? s2 : s1;
        expect((await undoRaise(p as never, sx as never, x)).ok).toBe(true);
        expect(topics()).toContain(LINE);
        expect((await undoRaise(p as never, sy as never, y)).ok).toBe(true);
        expect(w.disk.get('5 People/Anna.md')).toBe(ANNA);
    });
});

describe('windows', () => {
    it('the same topic raised from two windows: the line stays while one is open and goes with the last Undo', async () => {
        const s1 = service(); const s2 = service();
        const a = await raiseMeetingAction(p as never, s1 as never, sel, req({ windowId: 'w1' }));
        const b = await raiseMeetingAction(p as never, s2 as never, sel, req({ windowId: 'w2' }));
        if (!a.ok || !b.ok) throw new Error('raise');
        await undoRaise(p as never, s1 as never, a.value);
        expect(topics()).toContain(LINE);
        await undoRaise(p as never, s2 as never, b.value);
        expect(topics()).not.toContain(LINE);
    });

    it('one window closes first: its raise is final, so the line stays through the other window\'s Undo, with that action reopened', async () => {
        const s1 = service(); const s2 = service();
        const a = await raiseMeetingAction(p as never, s1 as never, sel, req({ windowId: 'w1' }));
        const b = await raiseMeetingAction(p as never, s2 as never, sel, req({ windowId: 'w2' }));
        if (!a.ok || !b.ok) throw new Error('raise');
        await closeRaiseWindow(p as never, 'w1');
        expect((await undoRaise(p as never, s2 as never, b.value)).ok).toBe(true);
        expect(s2.open).toBe(true);
        expect(s1.open).toBe(false);
        expect(topics()).toContain(LINE);
    });

    it('closing during a write: the write finishes first, then the raise is final', async () => {
        const svc = service();
        let release!: () => void;
        w.gate = new Promise<void>((res) => { release = res; });
        const pending = raiseMeetingAction(p as never, svc as never, sel, req());
        const closing = closeRaiseWindow(p as never, 'w1');
        release();
        const r = await pending;
        await closing;
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        // the raise is final: Undo reopens the action and the topic is kept
        expect((await undoRaise(p as never, svc as never, r.value)).ok).toBe(true);
        expect(topics()).toContain(LINE);
    });
});

describe('sweep row', () => {
    const keys = itemKeys({ text: 'Agree the budget', evidence: 'we must agree the budget' });
    const sweep = () => p as unknown as { settings: { sweepReportedItems: Record<string, string[]> } };
    beforeEach(() => { (p as unknown as { settings: Record<string, unknown> }).settings.sweepReportedItems = {}; });

    it('raise saves the keys, Undo removes exactly them and the line', async () => {
        const svc = service();
        const r = await raiseSweepItem(p as never, '0 Inbox/Meeting.md', keys, req());
        expect(r.ok).toBe(true);
        expect(sweep().settings.sweepReportedItems['0 Inbox/Meeting.md']).toEqual(keys);
        if (!r.ok) return;
        expect((await undoRaise(p as never, svc as never, r.value)).ok).toBe(true);
        expect(sweep().settings.sweepReportedItems).toEqual({});
        expect(w.disk.get('5 People/Anna.md')).toBe(ANNA);
    });

    it('saving the keys fails: the topic stays, pressing again gives one topic', async () => {
        const row = req();
        const real = (p as unknown as { saveSettings: () => Promise<void> }).saveSettings;
        (p as unknown as { saveSettings: () => Promise<void> }).saveSettings = async () => { throw new Error('disk'); };
        expect((await raiseSweepItem(p as never, '0 Inbox/Meeting.md', keys, row)).ok).toBe(false);
        expect(topics().filter((t) => t === LINE)).toHaveLength(1);
        (p as unknown as { saveSettings: () => Promise<void> }).saveSettings = real;
        expect((await raiseSweepItem(p as never, '0 Inbox/Meeting.md', keys, row)).ok).toBe(true);
        expect(topics().filter((t) => t === LINE)).toHaveLength(1);
    });

    it('the note was moved meanwhile: nothing is changed and the reason is said', async () => {
        const svc = service();
        const r = await raiseSweepItem(p as never, '0 Inbox/Meeting.md', keys, req());
        if (!r.ok) throw new Error('raise');
        sweep().settings.sweepReportedItems = { '0 Inbox/Moved.md': [...keys] };
        const u = await undoRaise(p as never, svc as never, r.value);
        expect(u).toEqual({ ok: false, error: 'sweep-keys-moved' });
        expect(topics()).toContain(LINE);
        // told the new path, Undo works
        expect((await undoRaise(p as never, svc as never, r.value, '0 Inbox/Moved.md')).ok).toBe(true);
        expect(w.disk.get('5 People/Anna.md')).toBe(ANNA);
    });

    it('removing the line fails: the keys are saved again', async () => {
        const svc = service();
        const r = await raiseSweepItem(p as never, '0 Inbox/Meeting.md', keys, req());
        if (!r.ok) throw new Error('raise');
        w.failProcess = true;
        expect((await undoRaise(p as never, svc as never, r.value)).ok).toBe(false);
        expect(sweep().settings.sweepReportedItems['0 Inbox/Meeting.md']).toEqual(keys);
        expect(topics()).toContain(LINE);
    });
});

describe('an Undo that has to be taken back', () => {
    it('two raises of one sweep item: when the last Undo cannot remove its line, the item stays reported', async () => {
        const keys = itemKeys({ text: 'Agree the budget', evidence: 'We agree the budget' });
        const note = '0 Inbox/Meeting.md';
        (p.settings as unknown as { sweepReportedItems: Record<string, string[]> }).sweepReportedItems = {};
        const svc = service();
        const one = await raiseSweepItem(p as never, note, keys, req());
        const two = await raiseSweepItem(p as never, note, keys, req({ text: 'Agree the budget again' }));
        if (!one.ok || !two.ok) throw new Error('raise');
        expect((await undoRaise(p as never, svc as never, one.value)).ok).toBe(true);
        w.failProcess = true;
        expect((await undoRaise(p as never, svc as never, two.value)).ok).toBe(false);
        expect((p.settings as unknown as { sweepReportedItems: Record<string, string[]> }).sweepReportedItems[note]).toEqual(keys);
        w.failProcess = false;
        expect((await undoRaise(p as never, svc as never, two.value)).ok).toBe(true);
        expect((p.settings as unknown as { sweepReportedItems: Record<string, string[]> }).sweepReportedItems[note] ?? []).toEqual([]);
    });
});
