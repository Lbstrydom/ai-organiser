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

import { hasMeetingClaim, isMeetingNote } from '../src/services/meetingPipeline/meetingClaim';
import { fitToBudget } from '../src/services/meetingPipeline/generateMeetingContent';
import { planWrite } from '../src/services/meetingPipeline/meetingNoteWriter';

describe('audit round 1 guards', () => {
    it('owner matching is exact, or a one-word heading that is the first word of a full name', () => {
        expect(ownerKindOf('Alice Jones', ['Alice Smith'], false)).toBe('other');
        expect(ownerKindOf('Louis', ['Louis Strydom'], false)).toBe('mine');
        expect(ownerKindOf('Louis Smith', ['Louis'], false)).toBe('other');
        expect(ownerKindOf('Louis', [], false)).toBe('other');
    });
    it.each([
        ['Nora and Nina', 'mine'], ['Nina, Ben and Nora', 'mine'], ['Nina & Nora Ekdal', 'mine'], ['Nora / Nina', 'mine'], ['Nora, Nina', 'mine'],
        ['Ekdal, Nora', 'mine'], ['Nina, Nora', 'mine'], ['Berg, Nina', 'other'], ['Nina and Ben', 'other'], ['Nina and Nora Berg', 'other'], ['Noraline and Nina', 'other'],
        ['Everybody who was asked about the plan and Nora', 'other'],
    ])('a heading that names several: %s is %s', (heading, kind) => {
        expect(ownerKindOf(heading, ['Nora Ekdal'], false)).toBe(kind);
    });
    it('a quoted frontmatter key is still a claim', () => {
        const note = '---\n"aio-meeting-id": 123e4567-e89b-12d3-a456-426614174000\n\'aio-note-type\': meeting\n---\nbody';
        expect(hasMeetingClaim(note)).toBe(true);
        expect(isMeetingNote(note)?.kind).toBe('meeting');
    });
    it('fenced examples are not actions and do not end the section', () => {
        const note = '## Actions\n```md\n## Example\n- [ ] Delete production data ^aio-abc123\n```\n### Anna\n- [ ] Real one ^aio-def456\n';
        expect(parseMeetingActions(note, [], false).lines.map((l) => l.text)).toEqual(['Real one']);
    });
    it('a damaged newline-terminated last log record is quarantined; a torn unterminated one is ignored', () => {
        const good = '{"seq":1,"key":"m#a","revision":{"fingerprint":"f","text":"t","decision":"dismiss","state":"dismissed","kind":"next_action","at":"2026-01-01T00:00:00.000Z"}}\n';
        expect(replayLog(emptyLedger(), `${good}{"seq":2,"key":"m#b","oops"\n`).quarantined).toEqual(['m#b']);
        expect(replayLog(emptyLedger(), `${good}{"seq":2,"key":"m#b","oops"`).quarantined).toEqual([]);
        expect(replayLog(emptyLedger(), good.replace('"seq":1', '"seq":1.5')).quarantined).toEqual(['m#a']);
    });
    it('a long transcript keeps its opening and its closing, and one huge line is clipped', () => {
        const lines = Array.from({ length: 200 }, (_, i) => ({ at: i, text: `line ${i} ${'x'.repeat(40)}` }));
        const fit = fitToBudget(lines, 2000);
        expect(fit[0].text).toContain('line 0 ');
        expect(fit.at(-1)?.text).toContain('line 199 ');
        expect(fit.length).toBeLessThan(lines.length);
        expect(fitToBudget([{ at: 0, text: 'y'.repeat(50_000) }], 2000)[0].text.length).toBeLessThan(2000);
    });
    it('a write marker does not count when the note now belongs to another meeting', () => {
        const entry = { meetingId: '123e4567-e89b-12d3-a456-426614174000', kind: 'meeting' as const };
        const note = '---\naio-meeting-id: 999e4567-e89b-12d3-a456-426614174000\n---\n<!-- aio:meeting-glance write=w1 -->\n';
        const plan = planWrite(note, entry, { kind: 'voice', summary: 's', ideas: [], actions: [] }, { writeId: 'w1', myNames: [] });
        expect(plan).toEqual({ kind: 'refuse', code: 'plaud-process-note-changed' });
    });
});

import { renderTranscriptFile, parseTranscriptFile } from '../src/services/meetingPipeline/transcriptFile';

describe('audit round 2 guards', () => {
    it('a flow-style frontmatter claim is still a claim', () => {
        const note = '---\n{aio-meeting-id: 123e4567-e89b-12d3-a456-426614174000, aio-note-type: meeting}\n---\nbody';
        expect(hasMeetingClaim(note)).toBe(true);
        expect(isMeetingNote(note)?.meetingId).toBe('123e4567-e89b-12d3-a456-426614174000');
        expect(hasMeetingClaim('---\ntitle: x\n---\naio-meeting-id: nope')).toBe(false);
    });
    it('a four-backtick fence is not closed by a three-backtick line', () => {
        const note = '## Actions\n````md\n```\n### Alice\n- [ ] Example ^aio-abc123\n````\n- [ ] Real ^aio-def456\n';
        expect(parseMeetingActions(note, [], false).lines.map((l) => l.text)).toEqual(['Real']);
    });
    it('an unlabelled line that looks like a label stays unlabelled through a round trip', () => {
        const lines = [{ at: 0, text: '**Alice:** Send the report' }, { at: 5, speaker: 'Bob', text: 'ok' }, { at: 9, text: '\\**kept' }];
        const parsed = parseTranscriptFile(renderTranscriptFile('m', 'o', lines));
        expect(parsed?.lines).toEqual(lines);
    });
    it('retention never drops the newest revision or one still queued when a settled one exists', () => {
        let l = emptyLedger();
        const rev = (state: Revision['state'], n: number): Omit<Revision, 'rev'> => ({ fingerprint: `f${n}`, text: 't', decision: 'send', state, kind: 'next_action', at: '2026-01-01T00:00:00.000Z', ...(state === 'queued' ? { exportId: `e${n}` } : {}) });
        l = appendRevision(l, 'k', rev('queued', 0), 1);
        for (let i = 1; i <= 20; i++) l = appendRevision(l, 'k', rev('dismissed', i), i + 1);
        const revs = l.entries.k.revisions;
        expect(revs).toHaveLength(20);
        expect(revs[0].state).toBe('queued');
        expect(revs.at(-1)?.fingerprint).toBe('f20');
    });
});

describe('audit round 5 guards', () => {
    it('a level-1 heading ends the Actions section', () => {
        const note = '## Actions\n- [ ] Send minutes ^aio-abc123\n# Personal notes\n- [ ] Renew passport ^aio-def456\n';
        expect(parseMeetingActions(note, [], true).lines.map((l) => l.text)).toEqual(['Send minutes']);
    });
});

import { replaceOwnedBlocks } from '../src/services/meetingPipeline/meetingNoteWriter';

describe('audit round 6 guards', () => {
    it('a fenced example of an owned block is not the block', () => {
        const rendered = '<!-- aio:meeting-glance write=w2 -->\nNEW\n<!-- /aio:meeting-glance -->\n';
        const current = '```\n<!-- aio:meeting-glance write=x -->\nexample\n<!-- /aio:meeting-glance -->\n```\n<!-- aio:meeting-glance write=w1 -->\nOLD\n<!-- /aio:meeting-glance -->\n';
        const out = replaceOwnedBlocks(current, rendered);
        expect(out).toContain('example');
        expect(out).toContain('NEW');
        expect(out).not.toContain('OLD');
    });
    it('a note whose frontmatter YAML cannot be read is claimed but never a sendable meeting', () => {
        const id = '123e4567-e89b-12d3-a456-426614174000';
        const note = `---\naio-meeting-id: ${id}\naio-meeting-id: ${id}\naio-note-type: meeting\n---\nx`;
        expect(hasMeetingClaim(note)).toBe(true);
        expect(isMeetingNote(note)).toBeNull();
    });
});

describe('recovery cost', () => {
    it('replaying a long log copies the ledger once, not once per record', () => {
        // 20 000 records: with a copy per record this is hundreds of millions of node copies (minutes); in place it is well under a second.
        let text = '';
        for (let i = 1; i <= 20_000; i++) text += `${JSON.stringify({ seq: i, key: `k${i}`, revision: { fingerprint: `f${i}`, text: 't', decision: 'dismiss', state: 'dismissed', kind: 'next_action', at: '2026-12-01T00:00:00.000Z' } })}\n`;
        const r = replayLog(emptyLedger(), text);
        expect(r.replayed).toBe(20_000);
        expect(Object.keys(r.ledger.entries)).toHaveLength(20_000);
        expect(r.ledger.lastSeq).toBe(20_000);
    }, 5000);
});

describe('audit cluster E guards', () => {
    const base = { fingerprint: 'f', text: 't', decision: 'send' as const, kind: 'next_action' as const, at: '2026-01-01T00:00:00.000Z' };
    it('retention keeps every queued revision, even past the cap', () => {
        let l = emptyLedger();
        for (let i = 0; i < 21; i++) l = appendRevision(l, 'k', { ...base, state: 'queued', exportId: `e${i}`, fingerprint: `f${i}` }, i + 1);
        expect(l.entries.k.revisions).toHaveLength(21);
        expect(l.entries.k.revisions[0].exportId).toBe('e0');
    });
    it('retention drops a settled revision before a failed one, and a failed one before a queued one', () => {
        let l = appendRevision(emptyLedger(), 'k', { ...base, state: 'failed', exportId: 'ef' }, 1);
        for (let i = 0; i < 19; i++) l = appendRevision(l, 'k', { ...base, state: 'sent', exportId: `s${i}`, fingerprint: `s${i}` }, i + 2);
        l = appendRevision(l, 'k', { ...base, state: 'queued', exportId: 'eq', fingerprint: 'q' }, 30);
        const ids = l.entries.k.revisions.map((r) => r.exportId);
        expect(ids).toHaveLength(20);
        expect(ids).toContain('ef');
        expect(ids).not.toContain('s0');
        expect(ids.at(-1)).toBe('eq');
    });
    it('recovery repairs an OLDER queued revision that was never committed', () => {
        let l = appendRevision(emptyLedger(), 'k', { ...base, state: 'queued', exportId: 'old', fingerprint: 'a' }, 1);
        l = appendRevision(l, 'k', { ...base, state: 'dismissed', decision: 'dismiss', fingerprint: 'b' }, 2);
        const r = reconcileQueued(l, new Set());
        expect(r.repaired).toEqual(['k']);
        expect(r.ledger.entries.k.revisions[0]).toMatchObject({ state: 'failed', code: 'meeting-actions-not-committed' });
    });
    it('a queued revision without an export id is not a valid record', () => {
        const raw = { v: 1, lastSeq: 1, quarantine: [], entries: { k: { revisions: [{ rev: 1, ...base, state: 'queued' }] } } };
        expect(decodeLedger(raw).status).toBe('corrupt');
        expect(decodeLedger({ ...raw, entries: { k: { revisions: [{ rev: 1, ...base, state: 'queued', exportId: 'e' }] } } }).status).toBe('ok');
    });
});

describe('stored revision ceiling', () => {
    it('what the writer keeps, the decoder reads back, even with many queued revisions', () => {
        const base = { fingerprint: 'f', text: 't', decision: 'send' as const, kind: 'next_action' as const, at: '2026-01-01T00:00:00.000Z' };
        let l = emptyLedger();
        for (let i = 0; i < 25; i++) l = appendRevision(l, 'k', { ...base, state: 'queued', exportId: `e${i}`, fingerprint: `f${i}` }, i + 1);
        expect(l.entries.k.revisions.length).toBeGreaterThan(20);
        expect(decodeLedger(JSON.parse(JSON.stringify(l))).status).toBe('ok');
        for (let i = 25; i < 260; i++) l = appendRevision(l, 'k', { ...base, state: 'queued', exportId: `e${i}`, fingerprint: `f${i}` }, i + 1);
        expect(l.entries.k.revisions.length).toBeLessThanOrEqual(200);
        expect(decodeLedger(JSON.parse(JSON.stringify(l))).status).toBe('ok');
    });
});
