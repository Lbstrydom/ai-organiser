/** Applying accepted changes to a meeting note, and the save that records decisions, edits the note and adds to the notes file. */
import { describe, expect, it } from 'vitest';
import { ok, err, type Result } from '../src/core/result';
import { actionFingerprint, lineKey, parseMeetingActions, type ActionLine } from '../src/services/meetingPipeline/meetingActions';
import { appendRevision, emptyLedger } from '../src/services/meetingPipeline/meetingActionsLedger';
import { buildReviewModel } from '../src/services/meetingPipeline/reviewModel';
import { MeetingActionsService, STATUS_CHANGED, type DecisionReceipt, type LineStatus, type NoteDecision } from '../src/services/meetingPipeline/meetingActionsService';
import { CANNOT_MOVE, CHANGES_CONFLICT, NOTE_CHANGED, actionText, applyActionChanges, ownerLabel, setDue, subtreeOf, type Expect, type TargetPatch } from '../src/services/meetingPipeline/noteChanges/applyActionChanges';
import { checkChanges, patchOf, type ActionCard, type NewCard } from '../src/services/meetingPipeline/noteChanges/checkChanges';
import { CHANGES_NO_ID, CHANGES_SAVE_FAILED, CHANGES_TOO_LONG_FOR_MODEL, ID_ATTEMPTS, NoteChangesService, affectedActions, committed, patchEffect, type NoteChangesPorts, type Step } from '../src/services/meetingPipeline/noteChanges/noteChangesService';
import { isOrderTwo, toOrderTwo } from '../src/services/meetingPipeline/meetingNoteOrder';
import { parseMyNotes } from '../src/services/meetingPipeline/noteChanges/myNotes';
import { codeOnlyBrief } from '../src/services/meetingPipeline/execBrief';
import { BRIEF_STORE_UNREADABLE, finalizeBrief, withStoredBrief, type ExecBriefStoreV1 } from '../src/services/meetingPipeline/execBriefFinish';
import { CHANGES_MAX, CHANGE_CHARS, FIELD_MAX, JSON_CHARS, MIN_BUDGET, NOTES_MAX, NOTE_CHARS, OUTPUT_BUDGET, REPLY_MAX_CHARS, buildChangesPrompt, fitFor, type RawChange } from '../src/services/meetingPipeline/noteChanges/readChanges';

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
const patch = (id: string, p: Omit<TargetPatch, 'blockId' | 'expect'>): TargetPatch => ({ blockId: id, ...p, expect: expectOf(id), ...(p.end === 'cancel' ? { subtree: subtreeOf(NOTE, id, MY)! } : {}) });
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
        return apply(checked.cards.filter((c): c is ActionCard => c.kind === 'action').map((c) => { const p = patchOf(c, MY); return { ...p, expect: c.expect, ...(p.end === 'cancel' ? { subtree: subtreeOf(NOTE, c.blockId, MY)! } : {}) }; }));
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
    guards: number;
    /** The fingerprint of each line's latest revision */
    prints: Map<string, string>;
    /** What the store port returns */
    store?: Result<ExecBriefStoreV1 | null>;
}

function world(reply: object, statuses: Record<string, Partial<LineStatus>> = {}): World {
    const w: World = {
        note: NOTE, asked: [], decided: [], edits: 0, notesFile: null, reply: JSON.stringify(reply), fail: {}, guards: 0, prints: new Map(),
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
        // The record's lock, as MeetingActionsService.withCheckedLines does it, over the statuses of this world.
        guarded: async (_m, checks, body) => {
            w.guards++;
            for (const c of checks) {
                const now = w.statuses.get(c.blockId) ?? { rev: 0, state: null, final: false, sent: false };
                const as = c.written ? now.rev === c.written.rev && w.prints.get(c.blockId) === c.written.fingerprint : now.rev === c.expect.rev && now.state === c.expect.state;
                if (now.sent !== c.expect.sent || !as) return err(STATUS_CHANGED);
            }
            return body(async (items) => {
                if (w.fail.decisions) return err(w.fail.decisions);
                w.decided.push([...items]);
                const receipts: DecisionReceipt[] = [];
                for (const i of items) {
                    const was = w.statuses.get(i.blockId)!;
                    const rev = was.rev + 1;
                    const fingerprint = `${i.decision}:${i.line.heading}:${i.line.text}`;
                    w.statuses.set(i.blockId, { ...was, rev, state: i.decision === 'dismiss' ? 'dismissed' : 'not-mine', final: true });
                    w.prints.set(i.blockId, fingerprint);
                    receipts.push({ blockId: i.blockId, rev, fingerprint });
                }
                return ok(receipts);
            });
        },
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
        outputLimit: () => 64_000,
        newId: (() => { let n = 0; return () => `new${String(++n).padStart(3, '0')}`; })(),
        briefStore: async () => w.store ?? ok(null),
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
        expect(saved).toEqual(ok({ done: ['decisions', 'note', 'notes'], pending: [], added: 0, written: [] }));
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
        expect(first).toEqual(ok({ done: ['decisions'], pending: ['note', 'notes'], code: NOTE_CHANGED, added: 0, written: [{ blockId: 'aio-dddddd', rev: 1, fingerprint: expect.any(String) }] }));
        expect(w.notesFile).toBeNull();
        delete w.fail.note;
        const again = await w.service.save(plan.value, first.ok ? first.value.done : [], first.ok ? first.value.written : []);
        expect(again).toEqual(ok({ done: ['decisions', 'note', 'notes'], pending: [], added: 1, notesPath: 'T/board (my notes).md', written: [expect.objectContaining({ blockId: 'aio-dddddd' })] }));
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
        expect(out).toEqual(ok({ done: [], pending: ['decisions', 'note', 'notes'], code: STATUS_CHANGED, added: 0, written: [] }));
        expect(w.note).toBe(NOTE);
        w.statuses.set('aio-dddddd', { rev: 1, state: 'sent', final: true, sent: true });
        const fresh = await w.service.refresh(r.snapshot);
        expect(fresh.ok && fresh.value.statuses.get('aio-dddddd')?.sent).toBe(true);
    });

    it('only accepted notes are stored, and nothing is written when everything is skipped', async () => {
        const w = world({ changes: [{ kind: 'done', action: 'aio-cccccc' }], notes: ['Kept', 'Skipped'] });
        const r = await readAll(w);
        const none = w.service.prepare(r.snapshot, [], [], []);
        expect(await w.service.save(none.ok ? none.value : (undefined as never))).toEqual(ok({ done: ['decisions', 'note', 'notes'], pending: [], added: 0, written: [] }));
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

// ---- audit round 1: one operation, checked as a whole before anything is written ------------------------------------------------

describe('a line that goes, and what is under it (H3, H9)', () => {
    const due = (id: string): TargetPatch => patch(id, { due: '2027-02-01' });
    it('a parent cancelled while a change is made under it is a conflict, in either order, and nothing is written', () => {
        expect(applyActionChanges(NOTE, [patch('aio-aaaaaa', { end: 'cancel' }), due('aio-aaaaab')], [], MY)).toEqual(err(CHANGES_CONFLICT));
        expect(applyActionChanges(NOTE, [due('aio-aaaaab'), patch('aio-aaaaaa', { end: 'cancel' })], [], MY)).toEqual(err(CHANGES_CONFLICT));
        expect(applyActionChanges(NOTE, [patch('aio-aaaaab', { end: 'done' }), patch('aio-aaaaaa', { end: 'cancel' })], [], MY)).toEqual(err(CHANGES_CONFLICT));
    });

    it('cancelling the child too is one consistent outcome: both go', () => {
        for (const order of [['aio-aaaaaa', 'aio-aaaaab'], ['aio-aaaaab', 'aio-aaaaaa']]) {
            const out = apply(order.map((id) => patch(id, { end: 'cancel' })));
            expect(out).not.toContain('aio-aaaaaa');
            expect(out).not.toContain('aio-aaaaab');
            expect(out).toContain('aio-bbbbbb');
        }
    });

    const cancel = patch('aio-dddddd', { end: 'cancel' });
    const withUnder = (extra: string): string => NOTE.replace('- [ ] Check the budget ^aio-dddddd', `- [ ] Check the budget ^aio-dddddd\n${extra}`);
    it('a block that changed since the cards were made is not removed: a new child, an edited child, edited text under it', () => {
        expect(applyActionChanges(withUnder('    - [ ] A new child ^aio-eeeeee'), [cancel], [], MY)).toEqual(err(NOTE_CHANGED));
        const seen = withUnder('    - [ ] Ask finance ^aio-eeeeee\n    The figures are in the shared folder.');
        const withBlock: TargetPatch = { ...cancel, subtree: subtreeOf(seen, 'aio-dddddd', MY)! };
        expect(applyActionChanges(seen, [withBlock], [], MY).ok).toBe(true);
        expect(applyActionChanges(seen.replace('Ask finance', 'Ask finance today'), [withBlock], [], MY)).toEqual(err(NOTE_CHANGED));
        expect(applyActionChanges(seen.replace('shared folder', 'other folder'), [withBlock], [], MY)).toEqual(err(NOTE_CHANGED));
    });

    it('a cancel without the block it saw is refused (fail closed)', () => {
        const { subtree: _gone, ...bare } = cancel;
        expect(applyActionChanges(NOTE, [bare], [], MY)).toEqual(err(NOTE_CHANGED));
    });
});

describe('a new action already written counts only as accepted (M11)', () => {
    const n = { blockId: 'aio-new001', text: 'Send the minutes', owner: 'Kenneth Engblom', due: '2027-01-10' };
    it('exactly as accepted: done; moved or with another day since: refused, the person\'s edit kept', () => {
        const once = apply([], [n]);
        expect(apply([], [n], once)).toBe(once);
        const elsewhere = applyActionChanges(once, [], [{ ...n, owner: 'Anna Berg' }], MY);
        expect(elsewhere).toEqual(err(NOTE_CHANGED));
        expect(applyActionChanges(once.replace('[due:: 2027-01-10]', '[due:: 2027-01-12]'), [], [n], MY)).toEqual(err(NOTE_CHANGED));
    });
});

describe('the operation (H2, H5, H7, M9, M13)', () => {
    it('an owner, due or done card whose line was sent meanwhile stops the save with nothing written', async () => {
        for (const change of [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }, { kind: 'due', action: 'aio-aaaaaa', due: '2027-01-05' }, { kind: 'done', action: 'aio-aaaaaa' }]) {
            const w = world({ changes: [change], notes: [] });
            const r = await readAll(w);
            const plan = w.service.prepare(r.snapshot, r.action, [], []);
            if (!plan.ok) throw new Error(plan.error);
            // An owner change moves what is indented under the line too, so that line is checked as well.
            expect(plan.value.checks.map((c) => c.blockId)).toEqual(change.kind === 'owner' ? ['aio-aaaaaa', 'aio-aaaaab'] : ['aio-aaaaaa']);
            w.statuses.set('aio-aaaaaa', { rev: 1, state: 'queued', final: true, sent: true });
            expect(await w.service.save(plan.value)).toEqual(ok({ done: [], pending: ['decisions', 'note', 'notes'], code: STATUS_CHANGED, added: 0, written: [] }));
            expect(w.note).toBe(NOTE);
        }
    });

    it('a cancel card on a line already final is checked too, though it records nothing', async () => {
        const w = world({ changes: [{ kind: 'cancel', action: 'aio-cccccc' }], notes: [] }, { 'aio-cccccc': { rev: 1, state: 'sent', final: true, sent: true } });
        const r = await readAll(w);
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        if (!plan.ok) throw new Error(plan.error);
        expect(plan.value.decisions).toEqual([]);
        expect(plan.value.checks).toEqual([{ blockId: 'aio-cccccc', expect: { rev: 1, state: 'sent', sent: true } }]);
        w.statuses.set('aio-cccccc', { rev: 2, state: 'dismissed', final: true, sent: true });
        expect((await w.service.save(plan.value)).ok && w.note).toBe(NOTE);
    });

    it('a note that moved on refuses before any decision is recorded (M9)', async () => {
        const w = world({ changes: [{ kind: 'cancel', action: 'aio-dddddd' }, { kind: 'owner', action: 'aio-cccccc', to: 'Anna' }], notes: [] });
        const r = await readAll(w);
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        if (!plan.ok) throw new Error(plan.error);
        w.note = NOTE.replace('Send the deck', 'Send the new deck');
        expect(await w.service.save(plan.value)).toEqual(ok({ done: [], pending: ['decisions', 'note', 'notes'], code: NOTE_CHANGED, added: 0, written: [] }));
        expect(w.decided).toEqual([]);
    });

    it('the note of another meeting at the same path, or a changed meeting id, is refused before anything is written (H5)', async () => {
        const OTHER = '99999999-2222-4333-8444-555555555555';
        for (const swap of [(t: string) => t.replace(MEETING, OTHER), (t: string) => t.replace(`aio-meeting-id: ${MEETING}\n`, '')]) {
            const w = world({ changes: [{ kind: 'cancel', action: 'aio-dddddd' }, { kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: [] });
            const r = await readAll(w);
            const plan = w.service.prepare(r.snapshot, r.action, [], []);
            if (!plan.ok) throw new Error(plan.error);
            w.note = swap(NOTE);
            const out = await w.service.save(plan.value);
            expect(out.ok && out.value.code).toBe(NOTE_CHANGED);
            expect(w.decided).toEqual([]);
            expect(w.edits).toBe(0);
        }
    });

    it('the identity is checked again on the bytes the write seam hands over', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: [] });
        const r = await readAll(w);
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        if (!plan.ok) throw new Error(plan.error);
        const read = w.note;
        // Between the check and the write the file is replaced by another meeting's note.
        Object.defineProperty(w, 'note', { configurable: true, get: () => (w.edits === 0 && w.guards > 0 ? read.replace(MEETING, '99999999-2222-4333-8444-555555555555') : read), set: () => { w.edits += 10; } });
        let reads = 0;
        const svc = w.service as unknown as { p: NoteChangesPorts };
        const port = svc.p.readNote;
        svc.p.readNote = async (path) => { reads++; return reads === 1 ? ok(read) : port(path); };
        const out = await w.service.save(plan.value);
        expect(out.ok && out.value.code).toBe(NOTE_CHANGED);
        expect(w.edits).toBe(0);
    });

    it('a conflict is found when the operation is prepared, before any effect', async () => {
        const w = world({ changes: [{ kind: 'cancel', action: 'aio-aaaaaa' }, { kind: 'due', action: 'aio-aaaaab', due: '2027-01-05' }], notes: [] });
        const r = await readAll(w);
        expect(w.service.prepare(r.snapshot, r.action, [], [])).toEqual(err(CHANGES_CONFLICT));
        expect(w.guards).toBe(0);
    });

    it('the operation is frozen', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: [] });
        const r = await readAll(w);
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        expect(plan.ok && Object.isFrozen(plan.value) && Object.isFrozen(plan.value.patches)).toBe(true);
    });

    it('ids for new actions: a bounded number of draws, then a stable error (M13)', async () => {
        const w = world({ changes: [{ kind: 'new', text: 'One', owner: 'Kenneth' }, { kind: 'new', text: 'Two', owner: 'Kenneth' }], notes: [] });
        const r = await readAll(w);
        const svc = w.service as unknown as { p: NoteChangesPorts };
        let draws = 0;
        svc.p.newId = () => { draws++; return 'new001'; };
        expect(w.service.prepare(r.snapshot, [], r.news, [])).toEqual(err(CHANGES_NO_ID));
        expect(draws).toBe(1 + ID_ATTEMPTS);
        draws = 0;
        svc.p.newId = () => { draws++; return 'NOT OK'; };
        expect(w.service.prepare(r.snapshot, [], r.news, [])).toEqual(err(CHANGES_NO_ID));
        expect(draws).toBe(ID_ATTEMPTS);
        let n = 0;
        svc.p.newId = () => (++n % 2 === 0 ? 'aaaaaa' : `new00${n}`);
        const fine = w.service.prepare(r.snapshot, [], r.news, []);
        expect(fine.ok && fine.value.news.map((x) => x.blockId)).toEqual(['aio-new001', 'aio-new003']);
    });

    it('which steps wrote something', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: [] });
        const r = await readAll(w);
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        if (!plan.ok) throw new Error(plan.error);
        expect(committed(plan.value, ['decisions'])).toBe(false);
        expect(committed(plan.value, ['decisions', 'note'])).toBe(true);
    });
});

describe('the critical section of the actions service (H2, M2)', () => {
    function service(tasks: Array<{ meetingId: string; blockId: string }> = []) {
        let data: Record<string, unknown> = {};
        const files = new Map<string, string>();
        let reads = 0;
        const approvals = [{ tasks: tasks.map((t) => ({ ...t, source: 'meeting-action' })) }];
        const plugin = {
            settings: { meetingActionsDeviceId: 'aaaa0000-0000', get sweepApprovals() { reads++; return approvals; } },
            saveSettings: async () => undefined,
            loadData: async () => JSON.parse(JSON.stringify(data)) as unknown,
            saveData: async (d: Record<string, unknown>) => { data = JSON.parse(JSON.stringify(d)) as Record<string, unknown>; },
            manifest: { dir: 'plugin' },
            app: {
                loadLocalStorage: () => 'aaaa0000-0000', saveLocalStorage: () => undefined,
                vault: { adapter: { exists: async (p: string) => files.has(p), read: async (p: string) => files.get(p) ?? '', append: async (p: string, t: string) => { files.set(p, (files.get(p) ?? '') + t); }, write: async (p: string, t: string) => { files.set(p, t); }, mkdir: async () => undefined } },
            },
        };
        return { s: new MeetingActionsService(plugin as never), reads: () => reads, approvals };
    }
    const lines = parseMeetingActions(NOTE, MY, false).lines;
    const d = lineOf(NOTE, 'aio-dddddd');

    it('reads the outbox once for all lines', async () => {
        const { s, reads } = service([{ meetingId: 'other', blockId: 'aio-aaaaaa' }, { meetingId: MEETING, blockId: 'aio-cccccc' }]);
        const st = await s.lineStatuses(MEETING, lines);
        expect(reads()).toBe(1);
        expect(st.ok && [...st.value].filter(([, v]) => v.sent).map(([k]) => k)).toEqual(['aio-cccccc']);
    });

    it('checks every line before the body runs; a line sent meanwhile stops it; a retry accepts exactly the revision this save wrote', async () => {
        const { s, approvals } = service();
        let ran = 0;
        const check = { blockId: 'aio-dddddd', expect: { rev: 0, state: null, sent: false } };
        const item: NoteDecision = { blockId: 'aio-dddddd', decision: 'dismiss', line: d, expect: { rev: 0, state: null } };
        const first = await s.withCheckedLines(MEETING, [check], async (decide) => { ran++; return decide([item]); });
        const receipt = first.ok ? first.value[0] : undefined;
        expect(receipt).toMatchObject({ blockId: 'aio-dddddd', rev: 1 });
        // Without the receipt the record moved on; with it, a retry runs.
        expect(await s.withCheckedLines(MEETING, [check], async () => { ran++; return ok(undefined); })).toEqual(err(STATUS_CHANGED));
        expect(await s.withCheckedLines(MEETING, [{ ...check, written: { rev: receipt!.rev, fingerprint: receipt!.fingerprint } }], async () => { ran++; return ok(undefined); })).toEqual(ok(undefined));
        expect(ran).toBe(2);
        // An owner change with no decision: a line sent meanwhile stops it.
        approvals[0].tasks.push({ meetingId: MEETING, blockId: 'aio-aaaaaa', source: 'meeting-action' });
        expect(await s.withCheckedLines(MEETING, [{ blockId: 'aio-aaaaaa', expect: { rev: 0, state: null, sent: false } }], async () => { ran++; return ok(undefined); })).toEqual(err(STATUS_CHANGED));
        expect(ran).toBe(2);
    });
});

// ---- audit round 2 ---------------------------------------------------------------------------------------------------------------

describe('a retry accepts exactly the revision this save wrote (round 2: H1)', () => {
    it('another decision with the same state but another fingerprint stops the retry before anything runs', async () => {
        const w = world({ changes: [{ kind: 'cancel', action: 'aio-dddddd' }], notes: [] });
        const r = await readAll(w);
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        if (!plan.ok) throw new Error(plan.error);
        w.fail.note = NOTE_CHANGED;
        const first = await w.service.save(plan.value);
        if (!first.ok) throw new Error(first.error);
        delete w.fail.note;
        // Another operation dismisses the same line again, for another line text.
        w.statuses.set('aio-dddddd', { rev: 2, state: 'dismissed', final: true, sent: false });
        w.prints.set('aio-dddddd', 'dismiss:other');
        const edits = w.edits;
        const again = await w.service.save(plan.value, first.value.done, first.value.written);
        expect(again.ok && again.value.code).toBe(STATUS_CHANGED);
        expect(w.edits).toBe(edits);
        expect(w.note).toContain('aio-dddddd');
    });

    it('in the actions service too', async () => {
        const { s } = (() => {
            let data: Record<string, unknown> = {};
            const files = new Map<string, string>();
            const plugin = {
                settings: { meetingActionsDeviceId: 'aaaa0000-0000', sweepApprovals: [] },
                saveSettings: async () => undefined,
                loadData: async () => JSON.parse(JSON.stringify(data)) as unknown,
                saveData: async (x: Record<string, unknown>) => { data = JSON.parse(JSON.stringify(x)) as Record<string, unknown>; },
                manifest: { dir: 'plugin' },
                app: { loadLocalStorage: () => 'aaaa0000-0000', saveLocalStorage: () => undefined, vault: { adapter: { exists: async (p: string) => files.has(p), read: async (p: string) => files.get(p) ?? '', append: async (p: string, t: string) => { files.set(p, (files.get(p) ?? '') + t); }, write: async (p: string, t: string) => { files.set(p, t); }, mkdir: async () => undefined } } },
            };
            return { s: new MeetingActionsService(plugin as never) };
        })();
        const d = lineOf(NOTE, 'aio-dddddd');
        const check = { blockId: 'aio-dddddd', expect: { rev: 0, state: null, sent: false } };
        const first = await s.withCheckedLines(MEETING, [check], async (decide) => decide([{ blockId: 'aio-dddddd', decision: 'dismiss', line: d, expect: { rev: 0, state: null } }]));
        const receipt = first.ok ? first.value[0] : undefined;
        // Another operation: dismissed again, for the line under another heading.
        expect(await s.decideFromNote(MEETING, [{ blockId: 'aio-dddddd', decision: 'dismiss', line: { ...d, heading: 'Anna Berg', ownerKind: 'other' }, expect: { rev: 1, state: 'dismissed' } }])).toEqual(ok(undefined));
        let ran = 0;
        expect(await s.withCheckedLines(MEETING, [{ ...check, written: { rev: receipt!.rev, fingerprint: receipt!.fingerprint } }], async () => { ran++; return ok(undefined); })).toEqual(err(STATUS_CHANGED));
        expect(ran).toBe(0);
    });
});

describe('the actions inside a block that goes (round 2: H2)', () => {
    it('join the checks once each; a child sent meanwhile stops the save with nothing written', async () => {
        const w = world({ changes: [{ kind: 'cancel', action: 'aio-aaaaaa' }, { kind: 'cancel', action: 'aio-aaaaab' }], notes: [] });
        const r = await readAll(w);
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        if (!plan.ok) throw new Error(plan.error);
        expect(plan.value.checks.map((c) => c.blockId)).toEqual(['aio-aaaaaa', 'aio-aaaaab']);
        const only = w.service.prepare(r.snapshot, r.action.filter((c) => c.blockId === 'aio-aaaaaa'), [], []);
        if (!only.ok) throw new Error(only.error);
        expect(only.value.checks.map((c) => c.blockId)).toEqual(['aio-aaaaaa', 'aio-aaaaab']);
        w.statuses.set('aio-aaaaab', { rev: 1, state: 'queued', final: true, sent: true });
        const out = await w.service.save(only.value);
        expect(out.ok && out.value.code).toBe(STATUS_CHANGED);
        expect(w.note).toBe(NOTE);
        expect(w.decided).toEqual([]);
    });

    it('a cancel card warns when an action inside its block is sent', async () => {
        const w = world({ changes: [{ kind: 'cancel', action: 'aio-aaaaaa' }, { kind: 'due', action: 'aio-bbbbbb', due: '2027-01-02' }], notes: [] }, { 'aio-aaaaab': { rev: 1, state: 'sent', final: true, sent: true } });
        const r = await readAll(w);
        expect(r.action.map((c) => [c.blockId, c.sent])).toEqual([['aio-aaaaaa', true], ['aio-bbbbbb', false]]);
    });
});

describe('a port that throws (round 2: H4, M1)', () => {
    const boom = (): never => { throw new Error('gone'); };
    it('editNote rejecting after the decision: the outcome keeps the decision and its receipt', async () => {
        const w = world({ changes: [{ kind: 'cancel', action: 'aio-dddddd' }], notes: ['x'] });
        const r = await readAll(w);
        const plan = w.service.prepare(r.snapshot, r.action, [], r.checked.notes);
        if (!plan.ok) throw new Error(plan.error);
        const svc = w.service as unknown as { p: NoteChangesPorts };
        const edit = svc.p.editNote;
        svc.p.editNote = async () => boom();
        const out = await w.service.save(plan.value);
        expect(out).toEqual(ok({ done: ['decisions'], pending: ['note', 'notes'], code: CHANGES_SAVE_FAILED, added: 0, written: [expect.objectContaining({ blockId: 'aio-dddddd', rev: 1 })] }));
        svc.p.editNote = edit;
        const again = await w.service.save(plan.value, out.ok ? out.value.done : [], out.ok ? out.value.written : []);
        expect(again.ok && again.value.pending).toEqual([]);
        expect(w.decided).toHaveLength(1);
    });

    it('notes.append rejecting after the note edit, guarded rejecting, statuses rejecting', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: ['x'] });
        const r = await readAll(w);
        const plan = w.service.prepare(r.snapshot, r.action, [], r.checked.notes);
        if (!plan.ok) throw new Error(plan.error);
        const svc = w.service as unknown as { p: NoteChangesPorts };
        svc.p.notes = { append: async () => boom() };
        expect(await w.service.save(plan.value)).toEqual(ok({ done: ['decisions', 'note'], pending: ['notes'], code: CHANGES_SAVE_FAILED, added: 0, written: [] }));
        svc.p.guarded = async () => boom();
        expect(await w.service.save(plan.value)).toEqual(ok({ done: [], pending: ['decisions', 'note', 'notes'], code: CHANGES_SAVE_FAILED, added: 0, written: [] }));
        svc.p.statuses = async () => boom();
        expect(await w.service.refresh(r.snapshot)).toEqual(err('meeting-changes-read-failed'));
        expect(await w.service.read('M/board.md', 'something', signal)).toEqual(err('meeting-changes-read-failed'));
    });
});

describe('the output contract (round 2: M3)', () => {
    it('the prompt states the limits, and the budget covers the longest reply the caps allow at two characters a token', () => {
        const prompt = buildChangesPrompt({ said: 'x', meetingDay: '2026-12-18', actions: [], attendees: [], myNames: [], known: [] });
        expect(prompt).toContain(`At most ${CHANGES_MAX} changes and ${NOTES_MAX} notes`);
        expect(prompt).toContain(`at most ${FIELD_MAX} characters`);
        const long = 'ä'.repeat(FIELD_MAX);
        const reply = JSON.stringify({
            changes: Array.from({ length: CHANGES_MAX }, () => ({ kind: 'new', text: long, owner: 'n'.repeat(FIELD_MAX), due: '2026-12-20' })),
            notes: Array.from({ length: NOTES_MAX }, () => long),
        });
        expect(reply.length).toBeLessThanOrEqual(REPLY_MAX_CHARS);
        expect(OUTPUT_BUDGET).toBeGreaterThanOrEqual(Math.ceil(reply.length / 2));
    });

    it('a model that cannot write that much takes less at once, and says so; the request asks for what it can write', async () => {
        expect(fitFor(OUTPUT_BUDGET + 1)).toEqual({ saidMax: 5000, maxTokens: OUTPUT_BUDGET, caps: { changes: CHANGES_MAX, notes: NOTES_MAX } });
        const small = fitFor(Math.floor(OUTPUT_BUDGET / 2))!;
        expect(small).toEqual({ saidMax: 2472, maxTokens: Math.floor(OUTPUT_BUDGET / 2), caps: { changes: 14, notes: 9 } });
        const w = world({ changes: [], notes: [] });
        const svc = w.service as unknown as { p: NoteChangesPorts };
        svc.p.outputLimit = () => Math.floor(OUTPUT_BUDGET / 2);
        expect(await w.service.read('M/board.md', 'x'.repeat(3000), signal)).toEqual(err(CHANGES_TOO_LONG_FOR_MODEL));
        expect(w.asked).toEqual([]);
        let asked = 0;
        const ask = svc.p.ask;
        svc.p.ask = async (p, s, max) => { asked = max; return ask(p, s, max); };
        expect((await w.service.read('M/board.md', 'x'.repeat(2000), signal)).ok).toBe(true);
        expect(asked).toBe(Math.floor(OUTPUT_BUDGET / 2));
    });
});

// ---- audit round 3 ---------------------------------------------------------------------------------------------------------------

describe('the actions a change affects (round 3: H1)', () => {
    it('an owner move takes what is under the line: a child already sent makes the card warn', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: [] }, { 'aio-aaaaab': { rev: 1, state: 'sent', final: true, sent: true } });
        const r = await readAll(w);
        expect(r.action[0].sent).toBe(true);
        // A due change alone moves nothing: no warning for the child.
        const due = world({ changes: [{ kind: 'due', action: 'aio-aaaaaa', due: '2027-01-05' }], notes: [] }, { 'aio-aaaaab': { rev: 1, state: 'sent', final: true, sent: true } });
        expect((await readAll(due)).action[0].sent).toBe(false);
    });

    it('a child queued between reading and saving stops an owner move with nothing written', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: [] });
        const r = await readAll(w);
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        if (!plan.ok) throw new Error(plan.error);
        w.statuses.set('aio-aaaaab', { rev: 1, state: 'queued', final: true, sent: true });
        const out = await w.service.save(plan.value);
        expect(out.ok && out.value.code).toBe(STATUS_CHANGED);
        expect(w.note).toBe(NOTE);
    });

    it('one derivation: removal and a move take the block, a due or tick does not', () => {
        const s = { text: NOTE, myNames: MY };
        expect(affectedActions(s, 'aio-aaaaaa', { removes: true, moves: false })).toEqual(['aio-aaaaaa', 'aio-aaaaab']);
        expect(affectedActions(s, 'aio-aaaaaa', { removes: false, moves: true })).toEqual(['aio-aaaaaa', 'aio-aaaaab']);
        expect(affectedActions(s, 'aio-aaaaaa', { removes: false, moves: false })).toEqual(['aio-aaaaaa']);
        expect(patchEffect(patch('aio-aaaaaa', { owner: 'Louis Strydom' }), MY)).toEqual({ removes: false, moves: false });
        expect(patchEffect(patch('aio-aaaaaa', { owner: 'Kenneth Engblom' }), MY)).toEqual({ removes: false, moves: true });
    });
});

describe('a block with very many actions under it (round 3: M1)', () => {
    it('checks each once, in note order, with nothing left out (no global patching: a structural check)', async () => {
        const many = Array.from({ length: 10_000 }, (_, i) => `    - [ ] Child ${i} ^aio-c${i.toString(36).padStart(5, '0')}`).join('\n');
        const text = NOTE.replace('- [ ] Check the budget ^aio-dddddd', `- [ ] Check the budget ^aio-dddddd\n${many}`);
        const w = world({ changes: [{ kind: 'cancel', action: 'aio-dddddd' }], notes: [] });
        w.note = text;
        const r = await readAll(w);
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        if (!plan.ok) throw new Error(plan.error);
        const ids = plan.value.checks.map((c) => c.blockId);
        expect(ids).toHaveLength(10_001);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids[0]).toBe('aio-dddddd');
        expect(ids.slice(1)).toEqual(Array.from({ length: 10_000 }, (_, i) => `aio-c${i.toString(36).padStart(5, '0')}`));
    });
});

describe('the reply contract follows the model (round 3: M2)', () => {
    it('a short bulk instruction with a low-output model: smaller caps in the prompt and the decoder, and the card says more was said', async () => {
        const w = world({ changes: Array.from({ length: 12 }, () => ({ kind: 'done', action: 'aio-cccccc' })), notes: [] });
        const svc = w.service as unknown as { p: NoteChangesPorts };
        svc.p.outputLimit = () => 4096;
        const caps = fitFor(4096)!.caps;
        expect(caps.changes).toBeLessThan(CHANGES_MAX);
        // The largest reply these caps allow fits the model at two characters a token.
        expect(Math.ceil((caps.changes * (FIELD_MAX * 2 + 120) + caps.notes * (FIELD_MAX + 16) + 400) / 2)).toBeLessThanOrEqual(4096);
        const r = await w.service.read('M/board.md', 'give me all of Kenneth\'s actions', signal);
        if (!r.ok) throw new Error(r.error);
        expect(w.asked[0]).toContain(`At most ${caps.changes} changes and ${caps.notes} notes`);
        expect(w.asked[0]).toContain('"more": true');
        expect(r.value.checked.more).toBe(true);
    });
});

describe('a model too small for one change and one note (round 4)', () => {
    it('refuses below the smallest budget, and every fit above it holds its own longest reply', async () => {
        for (const limit of [128, 512, MIN_BUDGET - 1]) expect(fitFor(limit)).toBeNull();
        for (let limit = MIN_BUDGET; limit < OUTPUT_BUDGET; limit += 97) {
            const fit = fitFor(limit)!;
            expect(fit.caps.changes).toBeGreaterThanOrEqual(1);
            expect(fit.caps.notes).toBeGreaterThanOrEqual(1);
            expect(Math.ceil((fit.caps.changes * CHANGE_CHARS + fit.caps.notes * NOTE_CHARS + JSON_CHARS) / 2)).toBeLessThanOrEqual(limit);
        }
        const w = world({ changes: [], notes: [] });
        (w.service as unknown as { p: NoteChangesPorts }).p.outputLimit = () => 512;
        expect(await w.service.read('M/board.md', 'short', signal)).toEqual(err(CHANGES_TOO_LONG_FOR_MODEL));
        expect(w.asked).toEqual([]);
    });
});

describe('the final gate', () => {
    it('removing every action puts the writer\'s "No actions." back, once', () => {
        const ids = ['aio-aaaaaa', 'aio-bbbbbb', 'aio-cccccc', 'aio-dddddd'];
        const out = apply(ids.map((id) => patch(id, { end: 'cancel' })));
        expect(section(out)).toBe('## Actions\n\nNo actions.\n\n');
        // And a new action takes it away again.
        const back = apply([], [{ blockId: 'aio-new001', text: 'Book it', owner: 'Unassigned' }], out);
        expect(back).not.toContain('No actions.');
    });

    it('removing some actions leaves no placeholder', () => {
        expect(apply([patch('aio-dddddd', { end: 'cancel' })])).not.toContain('No actions.');
    });
});

describe('a brief note: the Update box makes "Your move" again from the stored brief (audit C r1 finding 2, r2)', () => {
    const made = codeOnlyBrief({ rows: [{ id: 'D1', kind: 'decision', text: 'The bonus is paid' }], later: [], agenda: [], header: { attendees: [], apologies: [], documents: [] }, checks: '', shape: '', reader: [] });
    if (!made.ok) throw new Error(made.error);
    const brief = made.value;
    const raw = NOTE
        .replace('aio-note-type: meeting\n', 'aio-note-type: meeting\naio-layout: brief\n')
        .replace('## Actions\n', ['<!-- aio:meeting-glance layout=brief write=w1 -->', '## Bottom line', '', '- placeholder', '', '## Decided', '', '- The bonus is paid', '<!-- /aio:meeting-glance -->', '', '## Next steps', ''].join('\n'));
    const fin = finalizeBrief(raw, brief, MY);
    if (!fin.ok) throw new Error(fin.error);
    const BRIEF_NOTE = fin.value;
    const store = withStoredBrief(null, MEETING, 'w1', brief);
    const bottomOf = (text: string): string => text.slice(text.indexOf('## Bottom line'), text.indexOf('## Decided'));
    async function ownerChange(w: World): Promise<Awaited<ReturnType<NoteChangesService['save']>>> {
        const r = await readAll(w, 'Kenneth owns the bonus proposal, not me');
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        if (!plan.ok) throw new Error(plan.error);
        return w.service.save(plan.value);
    }

    it('an owner change away from the reader drops their Your move; the stored brief\'s bullets stay', async () => {
        expect(bottomOf(BRIEF_NOTE)).toMatch(/^- Your move: /m);
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: [] });
        w.note = BRIEF_NOTE; w.store = ok(store);
        const saved = await ownerChange(w);
        expect(saved).toEqual(ok({ done: ['decisions', 'note', 'notes'], pending: [], added: 0, written: [] }));
        expect(lineOf(w.note, 'aio-aaaaaa').heading).toBe('Kenneth Engblom');
        expect(bottomOf(w.note)).toBe(`## Bottom line\n\n${brief.bottom.map((b) => `- ${b.text}\n`).join('')}\n`);
    });

    it('a Bottom line the person edited: the owner change is written, the Bottom line is left byte for byte, and the window is told', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: [] });
        w.note = BRIEF_NOTE.replace(/^(- Your move: .*)$/m, '$1\n- My own line <!-- keep -->'); w.store = ok(store);
        const before = bottomOf(w.note);
        const saved = await ownerChange(w);
        expect(saved.ok && saved.value.bottomKept).toBe('edited');
        expect(saved.ok && saved.value.done).toEqual(['decisions', 'note', 'notes']);
        expect(lineOf(w.note, 'aio-aaaaaa').heading).toBe('Kenneth Engblom');
        expect(bottomOf(w.note)).toBe(before);
    });

    it('audit C r3 M2/M4: the notice survives a retry after the notes step failed', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: ['Kenneth said yes.'] });
        w.note = BRIEF_NOTE.replace(/^(- Your move: .*)$/m, '$1\n- My own line'); w.store = ok(store);
        const r = await readAll(w, 'Kenneth owns the bonus proposal, not me');
        const plan = w.service.prepare(r.snapshot, r.action, [], r.checked.notes);
        if (!plan.ok) throw new Error(plan.error);
        expect(plan.value.entries.length).toBeGreaterThan(0);
        w.fail.notes = 'meeting-notes-write-failed';
        const first = await w.service.save(plan.value);
        if (!first.ok) throw new Error(first.error);
        expect(first.value.pending).toEqual(['notes']);
        expect(first.value.bottomKept).toBe('edited');
        // The retry runs only the notes step: the note is not written again, and the notice is carried in the steps record
        delete w.fail.notes;
        const edits = w.edits;
        const again = await w.service.save(plan.value, first.value.done, first.value.written, first.value.bottomKept);
        expect(w.edits).toBe(edits);
        expect(again.ok && again.value.pending).toEqual([]);
        expect(again.ok && again.value.bottomKept).toBe('edited');
    });

    it('no stored brief: the owner change is written, the Bottom line is left as it is, unchecked', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: [] });
        w.note = BRIEF_NOTE; w.store = ok(null);
        const saved = await ownerChange(w);
        expect(saved.ok && saved.value.bottomKept).toBe('unchecked');
        // A store the port could not read: the same, explicitly, and the action change is still written
        const w2 = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: [] });
        w2.note = BRIEF_NOTE; w2.store = err(BRIEF_STORE_UNREADABLE);
        const saved2 = await ownerChange(w2);
        expect(saved2.ok && saved2.value.bottomKept).toBe('unchecked');
        expect(lineOf(w2.note, 'aio-aaaaaa').heading).toBe('Kenneth Engblom');
        expect(bottomOf(w2.note)).toBe(bottomOf(BRIEF_NOTE));
        expect(lineOf(w.note, 'aio-aaaaaa').heading).toBe('Kenneth Engblom');
        expect(bottomOf(w.note)).toBe(bottomOf(BRIEF_NOTE));
    });

    it('a classic note is not touched outside its actions, and says nothing about a Bottom line', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: [] });
        const saved = await ownerChange(w);
        expect(saved.ok && saved.value.bottomKept).toBeUndefined();
        expect(w.note.slice(0, w.note.indexOf('## Actions'))).toBe(NOTE.slice(0, NOTE.indexOf('## Actions')));
    });
});

describe('a note in order two: an action with another under it, through the service', () => {
    const TWO = toOrderTwo(NOTE.replace('aio-note-type: meeting', 'aio-note-type: meeting\naio-layout: levels'), MY);
    const two = (changes: object[], statuses: Record<string, Partial<LineStatus>> = {}): World => { const w = world({ changes, notes: [] }, statuses); w.note = TWO; return w; };
    const sent = { 'aio-aaaaab': { rev: 1, state: 'sent', final: true, sent: true } } as const;
    it('cancel is prepared and saved, and takes what is under it', async () => {
        expect(TWO).toContain('## Your actions');
        const w = two([{ kind: 'cancel', action: 'aio-aaaaaa' }], sent);
        const r = await readAll(w);
        expect(r.action[0].sent).toBe(true);
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        if (!plan.ok) throw new Error(plan.error);
        expect(plan.value.checks.map((c) => c.blockId)).toEqual(['aio-aaaaaa', 'aio-aaaaab']);
        const saved = await w.service.save(plan.value);
        expect(saved.ok && saved.value.pending).toEqual([]);
        expect(w.note).not.toMatch(/aio-aaaaa[ab]\b/);
        expect(w.note).toContain('Book the room ^aio-bbbbbb');
        expect(isOrderTwo(w.note)).toBe(true);
    });
    it('a move warns for a sent child, takes it along and checks it', async () => {
        const w = two([{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], sent);
        const r = await readAll(w);
        expect(r.action[0].sent).toBe(true);
        const plan = w.service.prepare(r.snapshot, r.action, [], []);
        if (!plan.ok) throw new Error(plan.error);
        expect(plan.value.checks.map((c) => c.blockId)).toEqual(['aio-aaaaaa', 'aio-aaaaab']);
        expect((await w.service.save(plan.value)).ok).toBe(true);
        const others = w.note.slice(w.note.indexOf("## Other people's actions"));
        expect(others).toContain('Draft the bonus proposal');
        expect(others).toContain('    - [ ] Ask HR for the numbers ^aio-aaaaab');
    });
});
