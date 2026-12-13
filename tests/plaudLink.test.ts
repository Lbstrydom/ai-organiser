/**
 * Linking a recording to an inbox note: the suggestions, the insertion-only edit, the gates, the phases and their recovery.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { suggestNotes, titleScore, type LinkCandidate } from '../src/services/plaudImport/linkSuggest';
import { planLink } from '../src/services/plaudImport/plaudLinkPlan';
import { readPlaudBlock, renderPlaudBlock } from '../src/services/plaudImport/plaudBlock';
import { PlaudService } from '../src/services/plaudImport/plaudService';
import { readFrontmatterRecord } from '../src/utils/frontmatterKeys';
import { err, ok } from '../src/core/result';
import { importedText, makeRig, REC_A, REC_B, sha256, SEGMENTS, type Rig } from './helpers/plaudFakes';

const SIDECAR = 'AI Organiser/Transcripts/Plaud/2026-12-04 Work Coordination - 2027 Presentation and Project Setbacks.md';
const NOTE = '0 Inbox/Weekly sync notes.md';
const NOTE_TEXT = '---\ntags: [work]\n---\n\n# Weekly sync\n\nWe talked about the roadmap.\n';

describe('suggestNotes', () => {
    const at = (iso: string): number => Date.parse(`${iso}T09:00:00`);
    const cand = (name: string, over: Partial<LinkCandidate> = {}): LinkCandidate => ({ path: `0 Inbox/${name}.md`, name, propertyDate: null, ctime: at('2026-11-01'), mtime: at('2026-11-01'), ...over });

    it('prefers the same day, then the title, and returns at most two', () => {
        const s = suggestNotes(REC_A, [
            cand('Other', { ctime: at('2026-12-04') }),
            cand('Work coordination presentation', { ctime: at('2026-12-04') }),
            cand('Unrelated', { ctime: at('2026-10-01') }),
            cand('Yesterday', { ctime: at('2026-12-03') }),
        ]);
        expect(s.map((x) => x.path)).toEqual(['0 Inbox/Work coordination presentation.md', '0 Inbox/Other.md']);
        expect(s[0].reasons).toEqual(['same-day', 'similar-title']);
    });

    it('takes the day from a date property, then the name, then the creation time', () => {
        const byProperty = suggestNotes(REC_A, [cand('x', { propertyDate: '2026-12-04', ctime: at('2026-01-01') })]);
        const byName = suggestNotes(REC_A, [cand('2026-12-04 sync', { ctime: at('2026-01-01') })]);
        const byCtime = suggestNotes(REC_A, [cand('sync', { ctime: at('2026-12-04') })]);
        expect([byProperty.length, byName.length, byCtime.length]).toEqual([1, 1, 1]);
        expect(suggestNotes(REC_A, [cand('sync', { propertyDate: '2026-06-01', ctime: at('2026-12-04') })])).toEqual([]);
    });

    it('offers nothing for notes that are neither near in time nor in title', () => {
        expect(suggestNotes(REC_A, [cand('Gardening', { ctime: at('2026-03-01') })])).toEqual([]);
    });

    it('breaks a tie by the more recently changed note', () => {
        const s = suggestNotes(REC_A, [cand('A', { ctime: at('2026-12-04'), mtime: 1 }), cand('B', { ctime: at('2026-12-04'), mtime: 2 })]);
        expect(s.map((x) => x.path)).toEqual(['0 Inbox/B.md', '0 Inbox/A.md']);
    });

    it('scores words in common, not letters', () => {
        expect(titleScore('Work coordination', 'work coordination')).toBe(1);
        expect(titleScore('Work coordination', 'The call')).toBe(0);
    });
});

describe('planLink', () => {
    const plan = (text: string) => planLink(text, REC_A, SIDECAR, 'Work coordination');

    it('only inserts: removing the block and the key gives the note back', () => {
        const r = plan(NOTE_TEXT);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const block = readPlaudBlock(r.value.text);
        expect(block.ok && block.value?.link).toBe(SIDECAR.replace(/\.md$/, ''));
        expect(readFrontmatterRecord(r.value.text)?.['plaud-id']).toBe(REC_A.id);
        const stripped = r.value.text.replace(/\nplaud-id: [^\n]+/, '').replace(renderPlaudBlock(REC_A, SIDECAR, 'Work coordination'), '').replace(/\n+$/, '\n');
        expect(stripped).toBe(NOTE_TEXT);
        // Every character of the original is still there, in order.
        let at = 0;
        for (const ch of NOTE_TEXT) { at = r.value.text.indexOf(ch, at); expect(at).toBeGreaterThanOrEqual(0); at++; }
    });

    it('makes a note with no properties, and keeps CRLF notes readable', () => {
        const r = plan('Plain words\n');
        expect(r.ok && readFrontmatterRecord(r.value.text)?.['plaud-id']).toBe(REC_A.id);
        expect(plan('---\r\ntags: [a]\r\n---\r\n\r\nWords\r\n').ok).toBe(true);
    });

    it('refuses a note already linked, in any spelling, and one the capture inbox already handled', () => {
        expect(plan(`${NOTE_TEXT}\n<!-- aio:plaud -->\nx\n<!-- /aio:plaud -->\n`)).toEqual({ ok: false, error: 'plaud-note-already-linked' });
        expect(plan(`${NOTE_TEXT}\n<!--aio:plaud-->\n`)).toEqual({ ok: false, error: 'plaud-note-already-linked' });
        expect(plan('---\nplaud-id: f_s_other_one\n---\n\nx\n')).toEqual({ ok: false, error: 'plaud-note-already-linked' });
        expect(plan('---\n"plaud_id": x\n---\n\nx\n')).toEqual({ ok: false, error: 'plaud-note-already-linked' });
        expect(plan('---\ncapture-id: abc\n---\n\nx\n')).toEqual({ ok: false, error: 'plaud-note-already-clarified' });
        expect(plan('x\n\n<!-- aio:capture -->\ny\n<!-- /aio:capture -->\n')).toEqual({ ok: false, error: 'plaud-note-already-clarified' });
    });

    it('reads the capture and plaud keys from the properties only: a body line that merely says them is not a trace', () => {
        const r = plan('---\ntags: [a]\n---\n\ncapture-id: abc\nplaud-id: zzz\n');
        expect(r.ok).toBe(true);
        expect(r.ok && readFrontmatterRecord(r.value.text)?.['plaud-id']).toBe(REC_A.id);
        expect(plan('capture-id: abc\nplaud-id: zzz\n\nWords\n').ok).toBe(true); // no properties at all
        expect(plan('---\n{capture-id: abc}\n---\n\nx\n')).toEqual({ ok: false, error: 'plaud-note-already-clarified' }); // flow style
        // Unclosed properties are no properties: nothing is excluded, so a key line still counts.
        expect(plan('---\ncapture-id: abc\n\nno closer\n')).toEqual({ ok: false, error: 'plaud-note-already-clarified' });
    });

    it('refuses what it cannot place safely: unreadable properties, an unclosed code fence, unclosed properties', () => {
        expect(plan('---\n: : :\n  - [\n---\n\nx\n')).toEqual({ ok: false, error: 'plaud-note-unreadable' });
        expect(plan('Words\n\n```js\nnever closed\n')).toEqual({ ok: false, error: 'plaud-note-unreadable' });
        expect(plan('---\ntags: [a]\n\nno closer\n')).toEqual({ ok: false, error: 'plaud-note-unreadable' });
    });

    it('writes an alias that cannot break the link', () => {
        const r = planLink(NOTE_TEXT, REC_A, SIDECAR, 'a|b]]\nc [[d');
        expect(r.ok && readPlaudBlock(r.value.text).ok).toBe(true);
    });
});

let rig: Rig;
let svc: PlaudService;
beforeEach(() => {
    rig = makeRig();
    rig.cli.recordings = [REC_A, REC_B];
    rig.vault.files.set(NOTE, NOTE_TEXT);
    svc = new PlaudService(rig.env);
});

describe('linkOne', () => {
    it('says a recording already linked is already handled, not that Plaud is busy', async () => {
        await svc.linkOne(REC_A, NOTE);
        expect(await svc.linkOne(REC_A, NOTE)).toEqual({ ok: false, error: 'plaud-already-handled' });
    });

    it('writes the transcript file, links the note once, and records it', async () => {
        const r = await svc.linkOne(REC_A, NOTE);
        expect(r).toEqual({ ok: true, value: { path: NOTE, sidecar: SIDECAR } });
        expect(rig.vault.files.get(SIDECAR)).toBe(importedText(REC_A));
        const note = rig.vault.files.get(NOTE)!;
        expect(readFrontmatterRecord(note)?.['plaud-id']).toBe(REC_A.id);
        expect(note).toContain(`[[${SIDECAR.replace(/\.md$/, '')}|`);
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ state: 'linked', path: NOTE, sidecar: SIDECAR });
        expect(rig.store.ledger.pending).toEqual({});
        // Not offered again, and the note cannot be linked a second time.
        expect((await svc.listNew().then((l) => (l.ok ? l.value.rows.map((x) => x.id) : []))).includes(REC_A.id)).toBe(false);
        expect(await svc.linkOne(REC_B, NOTE)).toEqual({ ok: false, error: 'plaud-note-already-linked' });
        expect(rig.vault.files.has('AI Organiser/Transcripts/Plaud/2026-12-05 Standup.md')).toBe(false);
    });

    it('needs the capture inbox, an inbox note and capture to accept it', async () => {
        rig.settings.captureReady = false;
        expect(await svc.linkOne(REC_A, NOTE)).toEqual({ ok: false, error: 'plaud-link-needs-capture' });
        rig.settings.captureReady = true;
        rig.vault.files.set('Elsewhere/n.md', 'x');
        expect(await svc.linkOne(REC_A, 'Elsewhere/n.md')).toEqual({ ok: false, error: 'plaud-note-not-in-inbox' });
        rig.vault.protectedPrefixes = ['0 Inbox'];
        expect(await svc.linkOne(REC_A, NOTE)).toEqual({ ok: false, error: 'plaud-note-protected' });
        rig.vault.protectedPrefixes = [];
        rig.settings.eligibility = err('plaud-note-kept-out');
        expect(await svc.linkOne(REC_A, NOTE)).toEqual({ ok: false, error: 'plaud-note-kept-out' });
        expect(rig.vault.creates).toEqual([]);
        expect(rig.cli.transcriptCalls).toEqual([]);
        expect(rig.vault.files.get(NOTE)).toBe(NOTE_TEXT);
    });

    it('writes nothing when the transcript cannot be fetched or read', async () => {
        rig.cli.failTranscript.set(REC_A.id, 'plaud-output-unreadable');
        expect(await svc.linkOne(REC_A, NOTE)).toEqual({ ok: false, error: 'plaud-output-unreadable' });
        expect(rig.vault.creates).toEqual([]);
        expect(rig.store.ledger.pending).toEqual({});
    });

    it('declined in the review: the transcript file is trashed, the note untouched, nothing recorded', async () => {
        rig.vault.review = 'reject';
        expect(await svc.linkOne(REC_A, NOTE)).toEqual({ ok: false, error: 'rejected' });
        expect(rig.vault.trashed).toEqual([SIDECAR]);
        expect(rig.vault.files.has(SIDECAR)).toBe(false);
        expect(rig.vault.files.get(NOTE)).toBe(NOTE_TEXT);
        expect(rig.store.ledger.entries[REC_A.id]).toBeUndefined();
        expect(rig.store.ledger.pending).toEqual({});
    });

    it('a note changed during the review is judged as it is: refused inside the edit, file trashed', async () => {
        rig.vault.liveEdit = (t) => `${t}\n<!-- aio:plaud -->\nsomeone else linked it\n<!-- /aio:plaud -->\n`;
        expect(await svc.linkOne(REC_A, NOTE)).toEqual({ ok: false, error: 'plaud-note-already-linked' });
        expect(rig.vault.trashed).toEqual([SIDECAR]);
    });

    it('capture eligibility is run again inside the edit', async () => {
        let calls = 0;
        // The synchronous judgement is only ever called from inside the reviewed edit (the asynchronous one runs before it).
        rig.env.linkEligibilitySync = () => { calls++; return err('plaud-note-kept-out'); };
        expect(await new PlaudService(rig.env).linkOne(REC_A, NOTE)).toEqual({ ok: false, error: 'plaud-note-kept-out' });
        expect(calls).toBe(1);
        expect(rig.vault.trashed).toEqual([SIDECAR]);
        expect(rig.vault.files.get(NOTE)).toBe(NOTE_TEXT);
    });

    it('never trashes a transcript file that was changed meanwhile', async () => {
        rig.vault.review = 'reject';
        const original = rig.vault.applyLink.bind(rig.vault);
        rig.vault.applyLink = async (...a) => { rig.vault.files.set(SIDECAR, `${importedText(REC_A)}\nmy own notes\n`); return original(...a); };
        await svc.linkOne(REC_A, NOTE);
        expect(rig.vault.trashed).toEqual([]);
        expect(rig.vault.files.get(SIDECAR)).toContain('my own notes');
    });

    it('does not link while the transcript file name is kept out of reach', async () => {
        rig.env.sidecarEligibility = () => err('plaud-sidecar-in-inbox');
        expect(await new PlaudService(rig.env).linkOne(REC_A, NOTE)).toEqual({ ok: false, error: 'plaud-sidecar-in-inbox' });
        expect(rig.vault.creates).toEqual([]);
    });

    it('suffixes a transcript file name that is taken', async () => {
        rig.vault.files.set(SIDECAR, 'someone else');
        const r = await svc.linkOne(REC_A, NOTE);
        expect(r.ok && r.value.sidecar).toMatch(/Setbacks \(2\)\.md$/);
        expect(rig.vault.files.get(SIDECAR)).toBe('someone else');
    });
});

describe('crash injection at every durable step', () => {
    const phases = () => {
        const p = rig.store.ledger.pending[REC_A.id];
        return p && p.kind === 'link' ? p.phase : undefined;
    };

    /** Stop the world at the nth ledger save, as a crash would, then recover on a fresh service. */
    async function crashAt(n: number): Promise<void> {
        let saves = 0;
        rig.store.onSave = () => {
            if (++saves === n) throw new Error('crash');
        };
        await svc.linkOne(REC_A, NOTE).catch(() => undefined);
        rig.store.onSave = null;
        svc = new PlaudService(rig.env);
        await svc.recover();
    }

    it('when the intent cannot be saved: nothing is created and the recording shows again', async () => {
        await crashAt(1);
        expect(rig.store.ledger.pending).toEqual({});
        expect(rig.store.ledger.entries[REC_A.id]).toBeUndefined();
        expect(rig.vault.files.has(SIDECAR)).toBe(false);
    });

    it('after the file, before the phase is saved: the half-made link is rolled back', async () => {
        await crashAt(2);
        expect(rig.vault.files.has(SIDECAR)).toBe(false);
        expect(rig.store.ledger.pending).toEqual({});
        expect(rig.vault.files.get(NOTE)).toBe(NOTE_TEXT);
        expect(rig.store.ledger.entries[REC_A.id]).toBeUndefined();
    });

    it('after the note was edited, before the phase is saved: recovery records it as linked and keeps the file', async () => {
        await crashAt(3);
        expect(rig.vault.files.has(SIDECAR)).toBe(true);
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ state: 'linked', path: NOTE, sidecar: SIDECAR });
        expect(rig.store.ledger.pending).toEqual({});
        expect(rig.vault.trashed).toEqual([]);
    });

    it('after the phase, before the final save: recovery finishes it', async () => {
        await crashAt(4);
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ state: 'linked' });
        expect(rig.store.ledger.pending).toEqual({});
        expect(rig.vault.files.has(SIDECAR)).toBe(true);
    });

    it('a failed final save keeps the file and the pending record, and recovery finalises', async () => {
        rig.store.failOnSave = 4;
        const r = await svc.linkOne(REC_A, NOTE);
        expect(r.ok && r.value.warning).toBe('plaud-ledger-unsaved');
        expect(phases()).toBe('note-edited');
        expect(rig.vault.trashed).toEqual([]);
        await svc.recover();
        expect(rig.store.ledger.entries[REC_A.id].state).toBe('linked');
    });

    it('a sidecar with the id but no linking note is not counted as imported', async () => {
        rig.vault.files.set(SIDECAR, importedText(REC_A));
        const l = await svc.listNew();
        expect(l.ok && l.value.rows.map((r) => r.id)).toContain(REC_A.id);
        expect(rig.store.ledger.entries[REC_A.id]).toBeUndefined();
    });

    it('a transcript file with other bytes and no link is left to the person, and never trashed', async () => {
        rig.store.ledger.pending[REC_A.id] = { kind: 'link', phase: 'sidecar-created', notePath: NOTE, sidecar: SIDECAR, sidecarHash: sha256('what we wrote'), at: 'x', title: REC_A.title, recorded: REC_A.recorded, duration: REC_A.duration };
        rig.vault.files.set(SIDECAR, 'edited by hand');
        await svc.recover();
        expect(rig.store.ledger.pending[REC_A.id].ambiguous).toBe(true);
        expect(rig.vault.trashed).toEqual([]);
        await svc.resolvePending(REC_A.id, 'keep-file');
        expect(rig.store.ledger.pending).toEqual({});
        expect(rig.vault.files.get(SIDECAR)).toBe('edited by hand');
    });

    it('a note linked to the transcript file counts as linked by reconciliation, and a linked note without its file does not', async () => {
        const planned = planLink(NOTE_TEXT, REC_A, SIDECAR, 'x');
        if (!planned.ok) throw new Error('plan');
        rig.vault.files.set(NOTE, planned.value.text);
        const l = await svc.listNew();
        expect(l.ok && l.value.rows.map((r) => r.id)).toContain(REC_A.id);
        rig.vault.files.set(SIDECAR, importedText(REC_A, SEGMENTS));
        const l2 = await svc.listNew();
        expect(l2.ok && l2.value.rows.map((r) => r.id)).not.toContain(REC_A.id);
        expect(rig.store.ledger.entries[REC_A.id].state).toBe('linked');
    });
});

describe('recovery is cautious about what it cannot see', () => {
    const pendingLink = (phase: 'intent' | 'sidecar-created' | 'note-edited') => ({
        kind: 'link' as const, phase, notePath: NOTE, sidecar: SIDECAR, sidecarHash: sha256(importedText(REC_A)), at: 'x', title: REC_A.title, recorded: REC_A.recorded, duration: REC_A.duration,
    });

    it('never trashes the transcript file when the note cannot be read', async () => {
        rig.store.ledger.pending[REC_A.id] = pendingLink('note-edited');
        rig.vault.files.set(SIDECAR, importedText(REC_A));
        rig.vault.unreadable.add(NOTE);
        await svc.recover();
        expect(rig.vault.trashed).toEqual([]);
        expect(rig.store.ledger.pending[REC_A.id]).toBeDefined();
        expect(rig.store.ledger.pending[REC_A.id].ambiguous).toBeUndefined();
        // Once the note can be read again the link is found and recorded.
        rig.vault.unreadable.clear();
        const planned = planLink(NOTE_TEXT, REC_A, SIDECAR, 'x');
        if (!planned.ok) throw new Error('plan');
        rig.vault.files.set(NOTE, planned.value.text);
        await svc.recover();
        expect(rig.store.ledger.entries[REC_A.id].state).toBe('linked');
    });

    it('never trashes it after the note edit was committed, even when the note no longer shows the link', async () => {
        rig.store.ledger.pending[REC_A.id] = pendingLink('note-edited');
        rig.vault.files.set(SIDECAR, importedText(REC_A));
        await svc.recover();
        expect(rig.vault.trashed).toEqual([]);
        expect(rig.store.ledger.pending[REC_A.id].ambiguous).toBe(true);
    });

    it('keeps the intent, marked for the person, when the file cannot be trashed', async () => {
        rig.store.ledger.pending[REC_A.id] = pendingLink('sidecar-created');
        rig.vault.files.set(SIDECAR, importedText(REC_A));
        rig.vault.cannotTrash.add(SIDECAR);
        await svc.recover();
        expect(rig.vault.files.has(SIDECAR)).toBe(true);
        expect(rig.store.ledger.pending[REC_A.id].ambiguous).toBe(true);
    });

    it('a refused rollback after a declined review keeps the intent', async () => {
        rig.vault.review = 'reject';
        rig.vault.cannotTrash.add(SIDECAR);
        expect(await svc.linkOne(REC_A, NOTE)).toEqual({ ok: false, error: 'rejected' });
        expect(rig.vault.files.has(SIDECAR)).toBe(true);
        expect(rig.store.ledger.pending[REC_A.id].ambiguous).toBe(true);
    });

    it('does nothing on a computer that does not own the import', async () => {
        rig.store.ledger.pending[REC_A.id] = pendingLink('sidecar-created');
        rig.vault.files.set(SIDECAR, importedText(REC_A));
        rig.store.ledger.entries[REC_B.id] = { state: 'declined', at: 'x', title: REC_B.title, recorded: REC_B.recorded, duration: REC_B.duration };
        rig.settings.owns = false;
        const before = JSON.stringify(rig.store.ledger);
        const saves = rig.store.saves;
        expect(await svc.recover()).toEqual({ ok: false, error: 'plaud-other-device' });
        expect(await svc.restore(REC_B.id)).toEqual({ ok: false, error: 'plaud-other-device' });
        expect(await svc.resolvePending(REC_A.id, 'forget')).toEqual({ ok: false, error: 'plaud-other-device' });
        expect(JSON.stringify(rig.store.ledger)).toBe(before);
        expect(rig.store.saves).toBe(saves);
        expect(rig.vault.trashed).toEqual([]);
    });
});

describe('reconciliation judges every candidate on what it says now', () => {
    const linkedNote = (): string => {
        const planned = planLink(NOTE_TEXT, REC_A, SIDECAR, 'x');
        if (!planned.ok) throw new Error('plan');
        return planned.value.text;
    };

    it('finds the valid note when the first sibling has a damaged block', async () => {
        rig.vault.files.set('0 Inbox/A.md', `---\nplaud-id: ${REC_A.id}\n---\n\n<!-- aio:plaud -->\n<!-- aio:plaud -->\n`);
        rig.vault.files.set('0 Inbox/B.md', linkedNote());
        rig.vault.files.set(SIDECAR, importedText(REC_A));
        const l = await svc.listNew();
        expect(l.ok && l.value.duplicates).toEqual([REC_A.id]);
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ state: 'linked', path: '0 Inbox/B.md' });
    });

    it('does not count a note whose id changed after it was found, and does not stop on an unreadable sibling', async () => {
        rig.vault.files.set('0 Inbox/A.md', `---\nplaud-id: ${REC_A.id}\n---\n\nbody\n`);
        rig.vault.files.set('0 Inbox/B.md', `---\nplaud-id: ${REC_A.id}\n---\n\nbody\n`);
        // A scan taken before the id changed: both notes still look like owners of the id.
        const snapshot = rig.vault.notesWithPlaudId();
        rig.vault.notesWithPlaudId = () => snapshot;
        rig.vault.files.set('0 Inbox/A.md', '---\nplaud-id: f_s_zzzzzzzz\n---\n\nbody\n');
        rig.vault.unreadable.add('0 Inbox/A.md');
        await svc.listNew();
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ state: 'imported', path: '0 Inbox/B.md' });
        // Only the note that really carries the id counts.
        rig.vault.unreadable.clear();
        const rig2 = makeRig();
        rig2.cli.recordings = [REC_A];
        rig2.vault.files.set('0 Inbox/C.md', '---\nplaud-id: f_s_other_note\n---\n\nbody\n');
        const stale = rig2.vault.notesWithPlaudId.bind(rig2.vault);
        rig2.vault.notesWithPlaudId = () => [...stale(), { path: '0 Inbox/C.md', plaudId: REC_A.id }];
        await new PlaudService(rig2.env).listNew();
        expect(rig2.store.ledger.entries[REC_A.id]).toBeUndefined();
    });
});

describe('what a link target may be', () => {
    it('refuses a transcript folder whose path cannot be written as a link, before creating anything', async () => {
        rig.settings.sidecarFolder = 'Transcripts [2026]/Plaud';
        expect(await svc.linkOne(REC_A, NOTE)).toEqual({ ok: false, error: 'plaud-folder-invalid' });
        expect(rig.vault.creates).toEqual([]);
    });
});

describe('the plan itself refuses an unrepresentable link target', () => {
    it('for a bracket, bar, hash or caret in the path', () => {
        for (const bad of ['T [A]/x.md', 'T|x/y.md', 'T#x/y.md', 'T^x/y.md']) {
            expect(planLink(NOTE_TEXT, REC_A, bad, 'x')).toEqual({ ok: false, error: 'plaud-folder-invalid' });
        }
    });
});
