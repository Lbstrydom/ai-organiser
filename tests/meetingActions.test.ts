import { describe, it, expect } from 'vitest';
import { actionFingerprint, ownerKindOf, parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { appendRevision, applyResultByExportId, decodeLedger, emptyLedger, isFinal, reconcileQueued, replayLog, rowStatus, serialiseLogRecord, type Revision } from '../src/services/meetingPipeline/meetingActionsLedger';
import { buildReviewModel, meetingTaskWire, type ScannedMeeting } from '../src/services/meetingPipeline/reviewModel';
import { applyExportResults, type ApprovalRecord, type ApprovedTask } from '../src/services/inboxSweep/sweepLedger';

const NOTE = `---
aio-meeting-id: 123e4567-e89b-42d3-a456-426614174000
---
# M

## Actions

Ticks mark done.

### Louis
- [ ] Book the room [due:: 2026-02-01] [at:: 01:02] ^aio-aaaaaa
- [x] Done thing ^aio-bbbbbb

### Anna
- [ ] Send the deck ^aio-cccccc

### Unassigned
- [ ] Nobody owns this ^aio-dddddd
- [ ] No id here

## Detailed minutes
- [ ] not an action ^aio-zzzzzz
`;
const rev = (over: Partial<Omit<Revision, 'rev'>> = {}): Omit<Revision, 'rev'> => ({ fingerprint: 'fp', text: 't', decision: 'send', state: 'queued', kind: 'next_action', exportId: 'aio-1', at: '2026-01-01T00:00:00Z', ...over });

describe('parseMeetingActions', () => {
    const p = parseMeetingActions(NOTE, ['Louis'], false);
    it('reads only the Actions section, with fields, ticks, ids and owners', () => {
        expect(p.lines.map((l) => l.text)).toEqual(['Book the room', 'Done thing', 'Send the deck', 'Nobody owns this', 'No id here']);
        expect(p.lines[0]).toMatchObject({ blockId: 'aio-aaaaaa', due: '2026-02-01', at: '01:02', ticked: false, ownerKind: 'mine' });
        expect(p.lines[1].ticked).toBe(true);
        expect(p.lines[2].ownerKind).toBe('other');
        expect(p.lines[3].ownerKind).toBe('unassigned');
        expect(p.lines[4].blockId).toBeUndefined();
    });
    it('flags duplicate ids and treats a voice note as all mine', () => {
        expect(parseMeetingActions('## Actions\n- [ ] a ^aio-111111\n- [ ] b ^aio-111111\n', [], false).duplicateIds.has('aio-111111')).toBe(true);
        expect(ownerKindOf('Anyone', [], true)).toBe('mine');
    });
});

describe('fingerprint', () => {
    it('ignores my names and the transcript time, but changes with text, due and a claim', async () => {
        const base = { text: 'Send it', due: undefined as string | undefined, heading: 'Anna', ownerKind: 'other' as const };
        const a = await actionFingerprint(base, 'next_action', false);
        expect(await actionFingerprint({ ...base, ownerKind: 'mine' }, 'next_action', false)).toBe(a);
        expect(await actionFingerprint({ ...base, text: 'Send it now' }, 'next_action', false)).not.toBe(a);
        expect(await actionFingerprint({ ...base, due: '2026-02-01' }, 'next_action', false)).not.toBe(a);
        const u = { text: 'x', heading: 'Unassigned', ownerKind: 'unassigned' as const };
        expect(await actionFingerprint(u, 'next_action', true)).not.toBe(await actionFingerprint(u, 'next_action', false));
    });
});

describe('ledger', () => {
    it('is final only for the exact fingerprint; a changed line is not final', () => {
        let l = appendRevision(emptyLedger(), 'm#a', rev({ state: 'sent' }), 1);
        expect(isFinal(l.entries['m#a'].revisions[0], 'fp')).toBe(true);
        expect(rowStatus(l, 'm#a', 'fp')).toBe('final');
        expect(rowStatus(l, 'm#a', 'other')).toBe('changed');
        l = appendRevision(l, 'm#a', rev({ fingerprint: 'fp2', state: 'dismissed', decision: 'dismiss' }), 2);
        expect(l.entries['m#a'].revisions.map((r) => r.rev)).toEqual([1, 2]);
    });
    it('applies a result to the revision that owns the export id, never another', () => {
        let l = appendRevision(emptyLedger(), 'm#a', rev({ exportId: 'aio-1', state: 'failed' }), 1);
        l = appendRevision(l, 'm#a', rev({ exportId: 'aio-2' }), 2);
        const done = applyResultByExportId(l, 'aio-1', { state: 'sent', remoteTaskId: 'g1' });
        expect(done.entries['m#a'].revisions[0].state).toBe('sent');
        expect(done.entries['m#a'].revisions[1].state).toBe('queued');
        expect(applyResultByExportId(done, 'aio-1', { state: 'failed' }).entries['m#a'].revisions[0].state).toBe('sent');
    });
    it('a queued revision with no approval record becomes failed, not re-sent', () => {
        const l = appendRevision(emptyLedger(), 'm#a', rev(), 1);
        const r = reconcileQueued(l, new Set());
        expect(r.repaired).toEqual(['m#a']);
        expect(r.ledger.entries['m#a'].revisions[0]).toMatchObject({ state: 'failed', code: 'meeting-actions-not-committed' });
        expect(reconcileQueued(l, new Set(['aio-1'])).repaired).toEqual([]);
    });
    it('rejects a damaged record instead of emptying it', () => {
        expect(decodeLedger({ v: 1, lastSeq: 0, quarantine: [], entries: { k: { revisions: [{ rev: 2 }] } } }).status).toBe('corrupt');
        expect(decodeLedger(undefined).status).toBe('ok');
    });
    it('replays the log after the base, ignores a torn tail and quarantines a bad middle line', () => {
        const a = serialiseLogRecord({ seq: 1, key: 'm#a', revision: rev({ state: 'sent' }) });
        const b = serialiseLogRecord({ seq: 2, key: 'm#b', revision: rev({ state: 'dismissed', decision: 'dismiss' }) });
        const ok = replayLog(emptyLedger(), `${a}${b}{"seq":3,"key":"m#c","revi`);
        expect(Object.keys(ok.ledger.entries)).toEqual(['m#a', 'm#b']);
        expect(ok.quarantined).toEqual([]);
        const bad = replayLog(emptyLedger(), `${a}{"seq":2,"key":"m#x","oops"\n${b}`);
        expect(bad.quarantined).toEqual(['m#x']);
        expect(bad.ledger.entries['m#b']).toBeDefined();
        // already included in the base: not applied twice
        expect(replayLog(ok.ledger, `${a}${b}`).replayed).toBe(0);
    });
});

describe('review model', () => {
    const meeting = (): ScannedMeeting => ({ notePath: 'n.md', title: 'M', recorded: '2026-01-01', meetingId: 'mid', voice: false, parsed: parseMeetingActions(NOTE, ['Louis'], false) });
    it('offers mine unticked, greys others, needs-id for a line without one, hides a final one', async () => {
        let ledger = emptyLedger();
        const m = meeting();
        const fp = await actionFingerprint(m.parsed.lines[0], 'next_action', false);
        ledger = appendRevision(ledger, 'mid#aio-aaaaaa', rev({ fingerprint: fp, state: 'sent', exportId: 'aio-9' }), 1);
        const model = await buildReviewModel([m], ledger, []);
        const states = Object.fromEntries(model.meetings[0].rows.map((r) => [r.line.text, r.state]));
        expect(states['Book the room']).toBeUndefined();
        expect(states['Done thing']).toBe('done');
        expect(states['Send the deck']).toBe('other-person');
        expect(states['Nobody owns this']).toBe('open');
        expect(states['No id here']).toBe('needs-id');
    });
    it('a meeting with no usable id has no sendable rows', async () => {
        const model = await buildReviewModel([{ ...meeting(), meetingId: null }], emptyLedger(), []);
        expect(model.meetings[0].rows.every((r) => !r.selectable)).toBe(true);
    });
    it('a queued row shows the outbox state, and unknown when attempted but not exported', async () => {
        const m = meeting();
        const key = 'mid#aio-cccccc';
        const fp = await actionFingerprint(m.parsed.lines[2], 'next_action', false);
        const ledger = appendRevision(emptyLedger(), key, rev({ fingerprint: fp, exportId: 'aio-5' }), 1);
        const task = { id: 'aio-5', text: 't', context: '', sourcePath: 'n.md', sourceHash: 'h', state: 'routed', source: 'meeting-action', attemptedAt: 5 } as ApprovedTask;
        const model = await buildReviewModel([m], ledger, [task]);
        expect(model.meetings[0].rows.find((r) => r.key === key)?.state).toBe('unknown');
    });
    it('freezes a deterministic wire; waiting-for names the owner', () => {
        const w = meetingTaskWire({ text: 'Send the deck', owner: 'Anna', kind: 'waiting_for', title: 'M', recorded: '2026-01-01', at: '01:02', due: '2026-02-01', noteLink: 'obsidian://x', today: '2026-01-05' });
        expect(w.title).toBe('Waiting for Anna: Send the deck (since 2026-01-05)');
        expect(w.notes).toContain('obsidian://x');
        expect(w.due).toBe('2026-02-01');
    });
});

describe('outbox extension is invisible to other tasks', () => {
    const base = (over: Partial<ApprovedTask>): ApprovedTask => ({ id: 't1', text: 'x', context: '', sourcePath: 'a.md', sourceHash: 'h', state: 'reported', ...over });
    const record = (tasks: ApprovedTask[]): ApprovalRecord => ({ runId: 'r', createdAt: 'c', reportPath: 'p', tasks, dispositions: [], reportDone: true, ledgerDone: true });
    it('stores the Google id only on a meeting task', () => {
        const out = applyExportResults(record([base({}), base({ id: 't2', source: 'meeting-action', meetingId: 'm', blockId: 'aio-a' })]), [{ exportId: 't1', status: 'created', taskId: 'g1' }, { exportId: 't2', status: 'created', taskId: 'g2' }]);
        expect(out.tasks[0]).not.toHaveProperty('remoteTaskId');
        expect(out.tasks[1].remoteTaskId).toBe('g2');
    });
});

import { buildTeamCopy, shortDate } from '../src/services/meetingPipeline/teamCopy';

describe('team copy', () => {
    it('groups by person, escapes markup, drops ids and fields, strikes done lines', () => {
        const copy = buildTeamCopy(`${NOTE.replace('Send the deck', 'Send <b>the</b> deck')}`, ['Louis'], false);
        expect(copy.plain).toContain('Louis\n- Book the room (due 1 Feb)');
        expect(copy.plain).toContain('- Done thing [done]');
        expect(copy.plain).not.toMatch(/\^aio|\[at::/);
        expect(copy.html).toContain('<p><strong>Anna</strong></p><ul><li>Send &lt;b&gt;the&lt;/b&gt; deck</li></ul>');
        expect(copy.html).toContain('<s>Done thing</s>');
        expect(copy.html).not.toContain('<b>');
    });
    it('a voice note is one list with no heading, and a bad date is omitted', () => {
        const copy = buildTeamCopy('## Actions\n- [ ] Call Bob [due:: 2026-13-45] ^aio-111111\n', [], true);
        expect(copy.html).toBe('<ul><li>Call Bob</li></ul>');
        expect(shortDate('2026-12-15')).toBe('15 Dec');
        expect(shortDate('nonsense')).toBeNull();
    });
});
