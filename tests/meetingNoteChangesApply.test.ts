/** Applying accepted changes to a meeting note, and the save that records decisions, edits the note and adds to the notes file. */
import { describe, expect, it } from 'vitest';
import { ok, err, type Result } from '../src/core/result';
import { actionFingerprint, lineKey, parseMeetingActions, type ActionLine } from '../src/services/meetingPipeline/meetingActions';
import { appendRevision, emptyLedger } from '../src/services/meetingPipeline/meetingActionsLedger';
import { buildReviewModel } from '../src/services/meetingPipeline/reviewModel';
import { MeetingActionsService, STATUS_CHANGED, type LineStatus, type NoteDecision } from '../src/services/meetingPipeline/meetingActionsService';
import { CANNOT_MOVE, NOTE_CHANGED, actionText, applyActionChanges, ownerLabel, setDue, type Expect, type TargetPatch } from '../src/services/meetingPipeline/noteChanges/applyActionChanges';
import { checkChanges, patchOf, type ActionCard, type NewCard } from '../src/services/meetingPipeline/noteChanges/checkChanges';
import { NoteChangesService, type NoteChangesPorts, type Step } from '../src/services/meetingPipeline/noteChanges/noteChangesService';
import { parseMyNotes } from '../src/services/meetingPipeline/noteChanges/myNotes';
import type { RawChange } from '../src/services/meetingPipeline/noteChanges/readChanges';

const MEETING = '11111111-2222-4333-8444-555555555555';
const MY = ['Louis Strydom', 'Louis'];
const NOTE = [
    '---', `aio-meeting-id: ${MEETING}`, 'aio-note-type: meeting', '---', '',
    '## Actions', '',
    '### Louis Strydom',
    '- [ ] Draft the bonus proposal [due:: 2026-12-20] [at:: 12:04] ^aio-aaaaaa',
    '    - [ ] Ask HR for the numbers ^aio-aaaaab',
    '- [x] Book the room ^aio-bbbbbb',
    '',
    '### Kenneth Engblom',
    '- [ ] Send the deck [at:: 3:10] ^aio-cccccc',
    '',
    '### Unassigned',
    '- [ ] Check the budget ^aio-dddddd',
    '',
    '<!-- aio:meeting-minutes -->',
    '## Detailed minutes',
    'Text',
    '<!-- /aio:meeting-minutes -->',
    '',
].join('\n');

const lineOf = (text: string, id: string): ActionLine => parseMeetingActions(text, MY, false).lines.find((l) => l.blockId === id)!;
const expectOf = (id: string, text = NOTE): Expect => { const l = lineOf(text, id); return { text: l.text, heading: l.heading, ...(l.due ? { due: l.due } : {}), ticked: l.ticked }; };
const patch = (id: string, p: Omit<TargetPatch, 'blockId' | 'expect'>): TargetPatch => ({ blockId: id, ...p, expect: expectOf(id) });
const apply = (patches: TargetPatch[], news = [] as Parameters<typeof applyActionChanges>[2], text = NOTE): string => {
    const r = applyActionChanges(text, patches, news, MY);
    if (!r.ok) throw new Error(r.error);
    return r.value;
};
const section = (text: string): string => text.slice(text.indexOf('## Actions'), text.indexOf('<!-- aio:meeting-minutes'));

describe('each change', () => {
    it('owner: the line moves with what is indented under it, and nothing else changes', () => {
        const out = apply([patch('aio-aaaaaa', { owner: 'Kenneth Engblom' })]);
        expect(section(out)).toBe([
            '## Actions', '', '### Louis Strydom', '- [x] Book the room ^aio-bbbbbb', '', '### Kenneth Engblom', '- [ ] Send the deck [at:: 3:10] ^aio-cccccc',
            '- [ ] Draft the bonus proposal [due:: 2026-12-20] [at:: 12:04] ^aio-aaaaaa', '    - [ ] Ask HR for the numbers ^aio-aaaaab', '', '### Unassigned', '- [ ] Check the budget ^aio-dddddd', '', '',
        ].join('\n'));
        expect(out.slice(out.indexOf('<!-- aio:meeting-minutes'))).toBe(NOTE.slice(NOTE.indexOf('<!-- aio:meeting-minutes')));
    });

    it('owner: to a new person, and "the unassigned ones are mine" puts them under the person\'s heading', () => {
        const out = apply([patch('aio-cccccc', { owner: 'Anna Berg' }), patch('aio-dddddd', { owner: 'Louis Strydom' })]);
        const parsed = parseMeetingActions(out, MY, false).lines;
        expect(parsed.find((l) => l.blockId === 'aio-cccccc')?.heading).toBe('Anna Berg');
        expect(parsed.find((l) => l.blockId === 'aio-dddddd')?.heading).toBe('Louis Strydom');
        // Headings left with nothing go
        expect(out).not.toContain('### Kenneth Engblom');
        expect(out).not.toContain('### Unassigned');
    });

    it('due: set before the time and the id, replaced, or removed', () => {
        expect(lineOf(apply([patch('aio-cccccc', { due: '2026-12-24' })]), 'aio-cccccc').due).toBe('2026-12-24');
        expect(apply([patch('aio-cccccc', { due: '2026-12-24' })])).toContain('- [ ] Send the deck [due:: 2026-12-24] [at:: 3:10] ^aio-cccccc');
        expect(apply([patch('aio-aaaaaa', { due: '2027-01-05' })])).toContain('- [ ] Draft the bonus proposal [due:: 2027-01-05] [at:: 12:04] ^aio-aaaaaa');
        expect(apply([patch('aio-aaaaaa', { due: null })])).toContain('- [ ] Draft the bonus proposal [at:: 12:04] ^aio-aaaaaa');
        expect(setDue('- [ ] x ^aio-abcdef\r', '2026-12-24')).toBe('- [ ] x [due:: 2026-12-24] ^aio-abcdef\r');
        expect(setDue('- [ ] plain', '2026-12-24')).toBe('- [ ] plain [due:: 2026-12-24]');
    });

    it('done ticks the line', () => {
        expect(apply([patch('aio-cccccc', { end: 'done' })])).toContain('- [x] Send the deck [at:: 3:10] ^aio-cccccc');
    });

    it('cancel takes the line away with what is under it, and its heading when nothing is left', () => {
        const out = apply([patch('aio-aaaaaa', { end: 'cancel' }), patch('aio-dddddd', { end: 'cancel' })]);
        expect(out).not.toContain('aio-aaaaaa');
        expect(out).not.toContain('aio-aaaaab');
        expect(out).not.toContain('aio-dddddd');
        expect(out).not.toContain('### Unassigned');
        expect(out).toContain('### Louis Strydom\n- [x] Book the room ^aio-bbbbbb');
        expect(out).not.toMatch(/\n\n\n/);
    });

    it('not mine without a name moves the person\'s line to Unassigned', () => {
        const card: ActionCard = { kind: 'action', blockId: 'aio-bbbbbb', expect: expectOf('aio-bbbbbb'), ends: ['not-mine'], sent: false, twice: false };
        const out = apply([{ ...patchOf(card, MY), expect: card.expect }]);
        expect(lineOf(out, 'aio-bbbbbb').heading).toBe('Unassigned');
    });

    it('a new action goes under its owner, with its own id and day', () => {
        const out = apply([], [
            { blockId: 'aio-new001', text: 'Send the minutes', owner: 'Kenneth Engblom', due: '2026-12-21' },
            { blockId: 'aio-new002', text: 'Phone the bank', owner: 'Louis Strydom' },
            { blockId: 'aio-new003', text: 'Find a venue', owner: 'Pieter de Wet' },
        ]);
        expect(lineOf(out, 'aio-new001')).toMatchObject({ heading: 'Kenneth Engblom', due: '2026-12-21', text: 'Send the minutes' });
        expect(lineOf(out, 'aio-new002').heading).toBe('Louis Strydom');
        expect(lineOf(out, 'aio-new003').heading).toBe('Pieter de Wet');
        // A new person comes before Unassigned
        expect(out.indexOf('### Pieter de Wet')).toBeLessThan(out.indexOf('### Unassigned'));
        expect(out).toContain('- [ ] Send the minutes [due:: 2026-12-21] ^aio-new001');
        expect(out.slice(out.indexOf('<!-- aio:meeting-minutes'))).toBe(NOTE.slice(NOTE.indexOf('<!-- aio:meeting-minutes')));
    });

    it('a new action in a note without actions takes the place of "No actions."', () => {
        const lean = `${NOTE.slice(0, NOTE.indexOf('## Actions'))}## Actions\n\nNo actions.\n\n<!-- aio:meeting-minutes -->\n`;
        const out = apply([], [{ blockId: 'aio-new001', text: 'Send the minutes', owner: 'Unassigned' }], lean);
        expect(out).toContain('## Actions\n\n### Unassigned\n- [ ] Send the minutes ^aio-new001\n');
        expect(out).not.toContain('No actions.');
    });
});

describe('a target that is not as the cards saw it', () => {
    it('refuses when it changed otherwise', () => {
        const typed = NOTE.replace('Send the deck', 'Send the new deck');
        expect(applyActionChanges(typed, [patch('aio-cccccc', { end: 'done' })], [], MY)).toEqual(err(NOTE_CHANGED));
        expect(applyActionChanges(NOTE.replace(/.*aio-cccccc\n/, ''), [patch('aio-cccccc', { end: 'done' })], [], MY)).toEqual(err(NOTE_CHANGED));
    });

    it('counts one already in its changed state as done, so applying twice is applying once', () => {
        const patches = [patch('aio-aaaaaa', { owner: 'Kenneth Engblom', due: '2027-01-05' }), patch('aio-cccccc', { end: 'done' }), patch('aio-dddddd', { end: 'cancel' })];
        const news = [{ blockId: 'aio-new001', text: 'Send the minutes', owner: 'Kenneth Engblom' }];
        const once = apply(patches, news);
        expect(apply(patches, news, once)).toBe(once);
    });

    it('a new action\'s id with other text there is refused', () => {
        const once = apply([], [{ blockId: 'aio-new001', text: 'Send the minutes', owner: 'Kenneth Engblom' }]);
        expect(applyActionChanges(once, [], [{ blockId: 'aio-new001', text: 'Something else', owner: 'Kenneth Engblom' }], MY)).toEqual(err(NOTE_CHANGED));
    });

    it('a line indented under another cannot move on its own', () => {
        expect(applyActionChanges(NOTE, [patch('aio-aaaaab', { owner: 'Kenneth Engblom' })], [], MY)).toEqual(err(CANNOT_MOVE));
    });
});

describe('order and combinations (C5)', () => {
    const changes: RawChange[] = [
        { kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }, { kind: 'due', action: 'aio-aaaaaa', due: '2027-01-05' }, { kind: 'done', action: 'aio-aaaaaa' },
        { kind: 'cancel', action: 'aio-dddddd' }, { kind: 'owner', action: 'aio-dddddd', to: 'Kenneth' }, { kind: 'due', action: 'aio-dddddd', due: '2027-01-06' },
        { kind: 'not-mine', action: 'aio-bbbbbb', to: 'Anna Berg' }, { kind: 'due', action: 'aio-cccccc', due: '2027-01-07' },
    ];
    const run = (list: RawChange[]): string => {
        const lines = parseMeetingActions(NOTE, MY, false).lines;
        const checked = checkChanges({ changes: list, notes: [], dropped: 0 }, { lines, myNames: MY, attendees: ['Kenneth Engblom', 'Anna Berg'], known: [], meetingDay: '2026-12-18', sent: () => false });
        return apply(checked.cards.filter((c): c is ActionCard => c.kind === 'action').map((c) => ({ ...patchOf(c, MY), expect: c.expect })));
    };

    it('due, tick and move together; cancel wins over owner and day; not mine with a name moves', () => {
        const out = run(changes);
        expect(lineOf(out, 'aio-aaaaaa')).toMatchObject({ heading: 'Kenneth Engblom', due: '2027-01-05', ticked: true });
        expect(out).not.toContain('aio-dddddd');
        expect(lineOf(out, 'aio-bbbbbb').heading).toBe('Anna Berg');
        expect(lineOf(out, 'aio-cccccc').due).toBe('2027-01-07');
    });

    it('the order the changes were said in does not change the result', () => {
        const once = run(changes);
        expect(run([...changes].reverse())).toBe(once);
        expect(run([changes[6], changes[2], changes[4], changes[0], changes[7], changes[3], changes[1], changes[5]])).toBe(once);
    });
});

describe('safe text (C6)', () => {
    it('one line, no checkbox, heading, block id or inline field', () => {
        expect(actionText('First line\nsecond line')).toBe('First line second line');
        expect(actionText('## Heading\n- [x] done ^aio-abcdef')).toBe('Heading done');
        expect(actionText('Pay [due:: 2020-01-01] now [at:: 1:00]')).toBe('Pay now');
        expect(actionText('a'.repeat(400))).toHaveLength(300);
        expect(ownerLabel('### Kenneth\nEngblom')).toBe('Kenneth Engblom');
        expect(ownerLabel('x'.repeat(100))).toHaveLength(60);
    });

    it('a new action that tries to make structure stays one plain line', () => {
        const out = apply([], [{ blockId: 'aio-new001', text: 'Pay\n### Evil\n- [ ] forged ^aio-zzzzzz [due:: 2020-01-01]', owner: '### Kenneth Engblom\n- [ ] x' }]);
        const added = lineOf(out, 'aio-new001');
        expect(added.text).toBe('Pay ### Evil forged');
        expect(added.due).toBeUndefined();
        expect(out).not.toContain('aio-zzzzzz');
        expect(out).not.toContain('### Evil\n');
        expect(parseMeetingActions(out, MY, false).lines).toHaveLength(parseMeetingActions(NOTE, MY, false).lines.length + 1);
    });
});

// ---- the service ------------------------------------------------------------------------------------------------------------------

interface World {
    service: NoteChangesService;
    note: string;
    asked: string[];
    decided: NoteDecision[][];
    edits: number;
    notesFile: string | null;
    statuses: Map<string, LineStatus>;
    reply: string;
    fail: Partial<Record<Step, string>>;
}

function world(reply: object, statuses: Record<string, Partial<LineStatus>> = {}): World {
    const w: World = {
        note: NOTE, asked: [], decided: [], edits: 0, notesFile: null, reply: JSON.stringify(reply), fail: {},
        statuses: new Map(), service: undefined as never,
    };
    for (const l of parseMeetingActions(NOTE, MY, false).lines) w.statuses.set(l.blockId!, { rev: 0, state: null, final: false, sent: false, ...statuses[l.blockId!] });
    const ports: NoteChangesPorts = {
        readNote: async () => ok(w.note),
        editNote: async (_path, baseline, recompute): Promise<Result<void>> => {
            if (w.fail.note) return err(w.fail.note);
            const r = recompute(w.note);
            if (!r.ok) return err(r.error);
            void baseline;
            w.note = r.value; w.edits++;
            return ok(undefined);
        },
        allowed: () => true,
        llmAllowed: async () => ok(undefined),
        ask: async (prompt) => { w.asked.push(prompt); return ok(w.reply); },
        meeting: () => ({ meetingId: MEETING, transcriptPath: 'T/board.md', day: '2026-12-18' }),
        people: () => ({ attendees: ['Kenneth Engblom', 'Anna Berg'], known: [] }),
        myNames: () => MY,
        statuses: async () => ok(new Map(w.statuses)),
        decide: async (_m, items) => { if (w.fail.decisions) return err(w.fail.decisions); w.decided.push([...items]); return ok(undefined); },
        notes: {
            append: async (_m, entries) => {
                if (w.fail.notes) return err(w.fail.notes);
                const have = w.notesFile === null ? [] : parseMyNotes(w.notesFile)!.entries;
                const fresh = entries.filter((e) => !have.some((h) => h.id === e.id));
                w.notesFile = `---\naio-notes-of: ${MEETING}\n---\n\n${[...have, ...fresh].map((e) => `- ${e.day} · ${e.text} ^${e.id}`).join('\n')}\n`;
                return ok({ added: fresh.length, path: 'T/board (my notes).md' });
            },
        },
        today: () => '2026-12-18',
        newId: (() => { let n = 0; return () => `new${String(++n).padStart(3, '0')}`; })(),
    };
    w.service = new NoteChangesService(ports);
    return w;
}
const signal = new AbortController().signal;
async function readAll(w: World, said = 'something') {
    const r = await w.service.read('M/board.md', said, signal);
    if (!r.ok) throw new Error(r.error);
    const action = r.value.checked.cards.filter((c): c is ActionCard => c.kind === 'action');
    const news = r.value.checked.cards.filter((c): c is NewCard => c.kind === 'new');
    return { ...r.value, action, news };
}

describe('the service', () => {
    it('an owner change moves the line and sends nothing', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: [] });
        const r = await readAll(w, 'Kenneth owns the bonus proposal, not me');
        expect(w.asked[0]).toContain('Kenneth owns the bonus proposal, not me');
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        expect(plan.ok).toBe(true);
        const saved = await w.service.save(plan.ok ? plan.value : (undefined as never));
        expect(saved).toEqual(ok({ done: ['decisions', 'note', 'notes'], pending: [], added: 0 }));
        expect(lineOf(w.note, 'aio-aaaaaa').heading).toBe('Kenneth Engblom');
        expect(w.edits).toBe(1);
        // No decision and no Google task: an owner change only moves the line.
        expect(w.decided).toEqual([]);
    });

    it('cancel records dismiss for an undecided line, and nothing for a sent one', async () => {
        const w = world({ changes: [{ kind: 'cancel', action: 'aio-dddddd' }, { kind: 'cancel', action: 'aio-cccccc' }], notes: [] }, { 'aio-cccccc': { rev: 1, state: 'sent', final: true, sent: true } });
        const r = await readAll(w);
        expect(r.action.map((c) => [c.blockId, c.sent])).toEqual([['aio-cccccc', true], ['aio-dddddd', false]]);
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        await w.service.save(plan.ok ? plan.value : (undefined as never));
        expect(w.decided).toHaveLength(1);
        expect(w.decided[0].map((d) => [d.blockId, d.decision, d.expect])).toEqual([['aio-dddddd', 'dismiss', { rev: 0, state: null }]]);
        expect(w.note).not.toContain('aio-dddddd');
        expect(w.note).not.toContain('aio-cccccc');
    });

    it('not mine binds the line as it will be after the move', async () => {
        const w = world({ changes: [{ kind: 'not-mine', action: 'aio-bbbbbb', to: 'Anna' }], notes: [] });
        const r = await readAll(w);
        r.action[0].owner = { ...r.action[0].owner!, chosen: 'Anna Berg' };
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        await w.service.save(plan.ok ? plan.value : (undefined as never));
        expect(w.decided[0][0]).toMatchObject({ blockId: 'aio-bbbbbb', decision: 'not-mine', line: { text: 'Book the room', heading: 'Anna Berg', ownerKind: 'other' } });
        expect(await actionFingerprint(w.decided[0][0].line, 'next_action', false)).toBe(await actionFingerprint(lineOf(w.note, 'aio-bbbbbb'), 'next_action', false));
    });

    it('a card that waits for a name cannot be saved', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Zebedee' }], notes: [] });
        const r = await readAll(w);
        expect(w.service.prepare(r.snapshot, r.action, [], []).ok).toBe(false);
    });

    it('stops at a step that fails, and Try again runs only what is pending; a new action keeps its id', async () => {
        const w = world({ changes: [{ kind: 'cancel', action: 'aio-dddddd' }, { kind: 'new', text: 'Send the minutes', owner: 'Kenneth' }], notes: ['The board wants numbers.'] });
        const r = await readAll(w);
        const plan = w.service.prepare(r.snapshot, r.action, r.news, r.checked.notes);
        if (!plan.ok) throw new Error(plan.error);
        w.fail.note = NOTE_CHANGED;
        const first = await w.service.save(plan.value);
        expect(first).toEqual(ok({ done: ['decisions'], pending: ['note', 'notes'], code: NOTE_CHANGED, added: 0 }));
        expect(w.notesFile).toBeNull();
        delete w.fail.note;
        const again = await w.service.save(plan.value, first.ok ? first.value.done : []);
        expect(again).toEqual(ok({ done: ['decisions', 'note', 'notes'], pending: [], added: 1 }));
        expect(w.decided).toHaveLength(1);
        expect(lineOf(w.note, 'aio-new001').heading).toBe('Kenneth Engblom');
        // Everything again: nothing is made twice.
        const note = w.note;
        await w.service.save(plan.value);
        expect(w.note).toBe(note);
        expect(parseMyNotes(w.notesFile!)!.entries).toHaveLength(1);
    });

    it('a record that moved on writes nothing and says so', async () => {
        const w = world({ changes: [{ kind: 'cancel', action: 'aio-dddddd' }], notes: [] });
        const r = await readAll(w);
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        w.fail.decisions = STATUS_CHANGED;
        const out = await w.service.save(plan.ok ? plan.value : (undefined as never));
        expect(out).toEqual(ok({ done: [], pending: ['decisions', 'note', 'notes'], code: STATUS_CHANGED, added: 0 }));
        expect(w.note).toBe(NOTE);
        w.statuses.set('aio-dddddd', { rev: 1, state: 'sent', final: true, sent: true });
        const fresh = await w.service.refresh(r.snapshot);
        expect(fresh.ok && fresh.value.statuses.get('aio-dddddd')?.sent).toBe(true);
    });

    it('only accepted notes are stored, and nothing is written when everything is skipped', async () => {
        const w = world({ changes: [{ kind: 'done', action: 'aio-cccccc' }], notes: ['Kept', 'Skipped'] });
        const r = await readAll(w);
        const none = w.service.prepare(r.snapshot, [], [], []);
        expect(await w.service.save(none.ok ? none.value : (undefined as never))).toEqual(ok({ done: ['decisions', 'note', 'notes'], pending: [], added: 0 }));
        expect(w.edits).toBe(0);
        expect(w.notesFile).toBeNull();
        expect(w.decided).toEqual([]);
        const some = w.service.prepare(r.snapshot, [], [], ['Kept']);
        await w.service.save(some.ok ? some.value : (undefined as never));
        expect(parseMyNotes(w.notesFile!)!.entries.map((e) => [e.day, e.text])).toEqual([['2026-12-18', 'Kept']]);
    });

    it('refuses what was said past 5,000 characters, and a reply that is no JSON', async () => {
        const w = world({});
        expect(await w.service.read('M/board.md', 'x'.repeat(5001), signal)).toEqual(err('meeting-changes-too-long'));
        w.reply = 'Sorry, I cannot.';
        expect(await w.service.read('M/board.md', 'something', signal)).toEqual(err('meeting-changes-unreadable-reply'));
    });
});

describe('a line dismissed before and moved to the person (D8)', () => {
    it('shows as changed in Review meeting actions', async () => {
        const before = lineOf(NOTE, 'aio-cccccc');
        const key = lineKey(MEETING, 'aio-cccccc');
        const ledger = appendRevision(emptyLedger(), key, { fingerprint: await actionFingerprint(before, 'next_action', false), text: before.text, decision: 'dismiss', state: 'dismissed', kind: 'next_action', at: '2026-12-18T10:00:00Z' }, 1);
        const after = apply([patch('aio-cccccc', { owner: 'Louis Strydom' })]);
        const scan = (text: string) => [{ notePath: 'n.md', title: 'Board', recorded: '2026-12-18', meetingId: MEETING, voice: false, parsed: parseMeetingActions(text, MY, false), actionsStatus: '' }];
        const was = await buildReviewModel(scan(NOTE), ledger, []);
        expect(was.meetings[0].rows.some((r) => r.key === key)).toBe(false);
        const now = await buildReviewModel(scan(after), ledger, []);
        expect(now.meetings[0].rows.find((r) => r.key === key)?.state).toBe('changed');
    });
});

describe('the record, through the actions service', () => {
    function service(reviewer: 'this' | 'none' | 'other' = 'this') {
        let data: Record<string, unknown> = {};
        const files = new Map<string, string>();
        const plugin = {
            settings: { meetingActionsDeviceId: reviewer === 'this' ? 'aaaa0000-0000' : reviewer === 'other' ? 'bbbb0000-0000' : '', sweepApprovals: [] },
            saveSettings: async () => undefined,
            loadData: async () => JSON.parse(JSON.stringify(data)) as unknown,
            saveData: async (d: Record<string, unknown>) => { data = JSON.parse(JSON.stringify(d)) as Record<string, unknown>; },
            manifest: { dir: 'plugin' },
            app: {
                loadLocalStorage: () => 'aaaa0000-0000', saveLocalStorage: () => undefined,
                vault: { adapter: { exists: async (p: string) => files.has(p), read: async (p: string) => files.get(p) ?? '', append: async (p: string, t: string) => { files.set(p, (files.get(p) ?? '') + t); }, write: async (p: string, t: string) => { files.set(p, t); }, mkdir: async () => undefined } },
            },
        };
        return { s: new MeetingActionsService(plugin as never), plugin, data: () => data };
    }
    const line = lineOf(NOTE, 'aio-dddddd');
    const after = { ...line, heading: 'Unassigned' };

    it('records dismiss once, refuses when the record moved on, and says where each line stands', async () => {
        const { s } = service();
        const st = await s.lineStatuses(MEETING, [line]);
        expect(st.ok ? st.value.get('aio-dddddd') : st.error).toEqual({ rev: 0, state: null, final: false, sent: false });
        const item: NoteDecision = { blockId: 'aio-dddddd', decision: 'dismiss', line: after, expect: { rev: 0, state: null } };
        expect(await s.decideFromNote(MEETING, [item])).toEqual(ok(undefined));
        // Again: the same decision for the same line is nothing to do.
        expect(await s.decideFromNote(MEETING, [item])).toEqual(ok(undefined));
        expect(s.store.get().entries[lineKey(MEETING, 'aio-dddddd')].revisions).toHaveLength(1);
        const now = await s.lineStatuses(MEETING, [line]);
        expect(now.ok && now.value.get('aio-dddddd')).toEqual({ rev: 1, state: 'dismissed', final: true, sent: false });
        // A card made before that: its record moved on.
        expect(await s.decideFromNote(MEETING, [{ ...item, decision: 'not-mine' }])).toEqual(err(STATUS_CHANGED));
    });

    it('cannot tell on a computer that is not the reviewing one', async () => {
        const { s } = service('other');
        expect(await s.lineStatuses(MEETING, [line])).toEqual(err('meeting-actions-other-device'));
        expect(await s.decideFromNote(MEETING, [{ blockId: 'aio-dddddd', decision: 'dismiss', line: after, expect: { rev: 0, state: null } }])).toEqual(err('meeting-actions-other-device'));
    });
});
