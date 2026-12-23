// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { ok } from '../src/core/result';
import { MAX_MEETING_DOCUMENTS } from '../src/services/meetingPipeline/agendaLink';
import { NOTE, TALK, signal, talk, world } from './helpers/meetingDocWorld';

const full = async (w: Awaited<ReturnType<typeof world>>) => {
    const { run, chosen } = await w.start();
    expect((await w.service.readPictures(run, signal(), () => {})).ok).toBe(true);
    const found = await w.service.find(run, signal(), () => {});
    if (!found.ok) throw new Error(found.error);
    return { run, chosen, links: found.value.links };
};

describe('one run', () => {
    it('shows what it will send, sends that, and writes only the ticked links', async () => {
        const w = await world();
        const before = w.state.files.get(NOTE);
        const { run, links } = await full(w);
        expect(run.preview).toMatchObject({ requests: 2, transcriptSends: 1, files: [{ name: 'plan.pptx', places: 1, compared: 1, pictures: 1 }] });
        expect([w.state.pictures, w.state.texts.length]).toEqual([1, 1]);
        expect(links).toHaveLength(1);
        expect(w.state.files.get(NOTE)).toBe(before);
        expect(await w.service.add(run, [0])).toEqual(ok({ added: 1 }));
        const note = w.state.files.get(NOTE) ?? '';
        const where = /\[\[(Transcripts\/plan \([0-9a-f]{6}\)\.md)\|plan \(1 slide\)\]\]/.exec(note)?.[1] ?? '';
        expect(where).not.toBe('');
        expect(note).not.toMatch(/Compared|Possibly|Start in 2027|On the slide/);
        // What the note no longer carries is in the document's own file, with a way back to the file itself
        const own = w.state.files.get(where) ?? '';
        expect(own).toContain('aio-document-of: 11111111-2222-4333-8444-555555555555');
        expect(own).toContain('Source: [[Docs/plan.pptx]]');
        expect(own).toContain('\n- Start in 2027');
        expect(await w.service.add(run, [0])).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
        const opened = await w.service.open(NOTE);
        expect(opened.ok && opened.value.sources).toMatchObject([{ name: 'plan (1 slide)', changed: false }]);
        expect((await w.service.remove(NOTE, opened.ok ? opened.value.sources[0].id : '')).ok).toBe(true);
        expect(w.state.files.get(NOTE)).toBe(before);
    });

    it('sends nothing for a run that was dropped, replaced or made up', async () => {
        const w = await world();
        const first = (await w.start()).run;
        const second = (await w.start()).run;
        for (const run of [first, { preview: second.preview }]) {
            expect(await w.service.readPictures(run, signal(), () => {})).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
            expect(await w.service.find(run, signal(), () => {})).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
        }
        w.service.drop();
        expect((await w.service.find(second, signal(), () => {})).ok).toBe(false);
        expect([w.state.pictures, w.state.texts.length]).toEqual([0, 0]);
    });

    const changes: Array<[string, (w: Awaited<ReturnType<typeof world>>) => void, string]> = [
        ['the provider', (w) => { w.state.provider = 'openai'; }, 'meeting-docs-recipient-changed'],
        ['the setting', (w) => { w.state.enabled = false; }, 'meeting-docs-run-ended'],
        ['the stored consent', (w) => { w.state.stale = true; }, 'plaud-process-consent-stale'],
        ['a protected folder', (w) => { w.state.protectedFolders = ['Docs']; }, 'meeting-docs-kept-out'],
        ['a keep-out word in the document', (w) => { w.state.terms = ['2027']; }, 'meeting-docs-kept-out'],
        ['a keep-out word in a picture', (w) => { w.state.terms = ['MEUR']; }, 'meeting-docs-kept-out'],
        ['the transcript', (w) => { w.state.files.set(TALK, talk('a different thing was said here today')); }, 'meeting-docs-transcript-changed'],
        ['the corrections list', (w) => { w.state.corrections = ['rollout => roll-out']; }, 'meeting-docs-transcript-changed'],
        ['the meeting id', (w) => { w.state.files.set(NOTE, '# gone'); }, 'meeting-docs-not-meeting'],
    ];
    it.each(changes)('stops before the next request when %s changes', async (_name, change, code) => {
        const w = await world();
        const { run } = await w.start();
        expect((await w.service.readPictures(run, signal(), () => {})).ok).toBe(true);
        change(w);
        expect(await w.service.find(run, signal(), () => {})).toMatchObject({ ok: false, error: code });
        expect(w.state.texts).toHaveLength(0);
        expect(await w.service.find(run, signal(), () => {})).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
    });

    it('writes nothing for a run that ends while the note is read, and keeps nothing of an earlier meeting', async () => {
        const w = await world();
        const { run } = await full(w);
        const before = w.state.files.get(NOTE);
        const pending = w.service.add(run, [0]);
        w.service.drop();
        expect(await pending).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
        expect(w.state.files.get(NOTE)).toBe(before);
        const { chosen } = await w.start(false);
        expect((await w.service.open('Meetings/other.md')).ok).toBe(false);
        expect(w.service.confirm(chosen)).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
    });

    it('sends no picture after Cancel', async () => {
        const w = await world();
        const { run } = await w.start();
        const stop = new AbortController();
        const pending = w.service.readPictures(run, stop.signal, () => {});
        stop.abort();
        expect(await pending).toMatchObject({ ok: false, error: 'meeting-docs-cancelled' });
        expect(w.state.pictures).toBe(0);
    });

    it('sends only the missing request again after a failure, and keeps the run when the write fails', async () => {
        const w = await world();
        const { run } = await w.start(false);
        w.state.failNext = true;
        expect(await w.service.find(run, signal(), () => {})).toMatchObject({ ok: false, error: 'meeting-docs-find-failed' });
        const found = await w.service.find(run, signal(), () => {});
        expect(found.ok && found.value.links).toHaveLength(1);
        expect(w.state.texts).toHaveLength(2);
        expect(await w.service.add(run, [7])).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
        w.state.failEdit = true;
        expect(await w.service.add(run, [0])).toMatchObject({ ok: false, error: 'write-failed' });
        w.state.failEdit = false;
        expect((await w.service.add(run, [0])).ok).toBe(true);
        expect(w.state.pictures).toBe(0);
    });
});

describe('an agenda read with the meeting', () => {
    it('is only named in the note, and nothing is sent', async () => {
        const w = await world({ functions: () => true });
        expect(w.service.agendaWithMeeting()).toBe(true);
        const picked = await w.service.read({ vaultPath: 'Docs/plan.pptx' }, { notes: false, hidden: false });
        if (!picked.ok) throw new Error(picked.error);
        expect(await w.service.useAgenda(NOTE, picked.value)).toEqual(ok(undefined));
        expect(w.state.files.get(NOTE)).toContain('aio-agenda: "[[Docs/plan.pptx]]"\n---\n');
        expect([w.state.texts.length, w.state.pictures]).toEqual([0, 0]);
    });
    it('must be a file in the vault, outside a protected folder', async () => {
        const w = await world({ functions: () => true });
        const pasted = await w.service.read({ pasted: { name: 'agenda.pptx', bytes: w.bytes } }, { notes: false, hidden: false });
        if (!pasted.ok) throw new Error(pasted.error);
        const before = w.state.files.get(NOTE);
        expect(await w.service.useAgenda(NOTE, pasted.value)).toMatchObject({ ok: false, error: 'meeting-docs-agenda-not-in-vault' });
        const inVault = await w.service.read({ vaultPath: 'Docs/plan.pptx' }, { notes: false, hidden: false });
        w.state.protectedFolders = ['Docs'];
        if (inVault.ok) expect(await w.service.useAgenda(NOTE, inVault.value)).toMatchObject({ ok: false, error: 'meeting-docs-kept-out' });
        expect(w.state.files.get(NOTE)).toBe(before);
    });
    it('is compared as before while the minutes by function are off', async () => {
        const w = await world();
        expect(w.service.agendaWithMeeting()).toBe(false);
        const picked = await w.service.read({ vaultPath: 'Docs/plan.pptx' }, { notes: false, hidden: false });
        if (picked.ok) expect(await w.service.useAgenda(NOTE, picked.value)).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
    });
});

describe('saving an agenda in place of an earlier check of it', () => {
    const named = async (w: Awaited<ReturnType<typeof world>>) => {
        const picked = await w.service.read({ vaultPath: 'Docs/plan.pptx' }, { notes: false, hidden: false });
        if (!picked.ok) throw new Error(picked.error);
        return picked.value;
    };
    it('takes out the earlier part in the same edit', async () => {
        const w = await world({ functions: () => true });
        const { run } = await full(w);
        expect((await w.service.add(run, [0])).ok).toBe(true);
        const opened = await w.service.open(NOTE);
        const id = opened.ok ? opened.value.sources[0].id : '';
        expect(await w.service.useAgenda(NOTE, await named(w), id)).toEqual(ok(undefined));
        const note = w.state.files.get(NOTE) ?? '';
        expect(note).toContain('aio-agenda: "[[Docs/plan.pptx]]"');
        expect(note).not.toContain('plan (1 slide)');
    });
    it('keeps a part the person changed, and still saves the agenda', async () => {
        const w = await world({ functions: () => true });
        const { run } = await full(w);
        expect((await w.service.add(run, [0])).ok).toBe(true);
        const opened = await w.service.open(NOTE);
        const id = opened.ok ? opened.value.sources[0].id : '';
        w.state.files.set(NOTE, (w.state.files.get(NOTE) ?? '').replace('plan (1 slide)', 'plan (1 slide), my own words'));
        expect(await w.service.useAgenda(NOTE, await named(w), id)).toEqual(ok(undefined));
        expect(w.state.files.get(NOTE)).toContain('my own words');
        expect(w.state.files.get(NOTE)).toContain('aio-agenda: "[[Docs/plan.pptx]]"');
    });
});

describe('documents read with the meeting', () => {
    const read = async (w: Awaited<ReturnType<typeof world>>, vaultPath = 'Docs/plan.pptx') => {
        const picked = await w.service.read({ vaultPath }, { notes: false, hidden: false });
        if (!picked.ok) throw new Error(picked.error);
        return picked.value;
    };
    it('are named in the note, added to those named before, and nothing is sent', async () => {
        const w = await world({ functions: () => true });
        const deck = await read(w);
        expect(w.service.contextDocument(deck)).toBe(true);
        w.state.files.set(NOTE, (w.state.files.get(NOTE) ?? '').replace('---\n', '---\naio-documents: ["[[Docs/old.pdf]]"]\n'));
        expect(await w.service.nameWithMeeting(NOTE, { documents: [{ picked: deck }] })).toMatchObject({ ok: true });
        expect(w.state.files.get(NOTE)).toContain('aio-documents: ["[[Docs/old.pdf]]", "[[Docs/plan.pptx]]"]');
        expect(await w.service.nameWithMeeting(NOTE, { documents: [{ picked: deck }] })).toMatchObject({ ok: true });
        expect(w.state.files.get(NOTE)?.match(/Docs\/plan\.pptx/g)).toHaveLength(1);
        expect([w.state.texts.length, w.state.pictures]).toEqual([0, 0]);
    });
    it('never lists the agenda as a document too, whether it was the agenda before or comes in both places', async () => {
        const w = await world({ functions: () => true });
        expect((await w.service.open(NOTE)).ok).toBe(true);
        const picked = await w.service.read({ vaultPath: 'Docs/plan.pptx' }, { notes: false, hidden: false });
        if (!picked.ok) throw new Error(picked.error);
        const deck = picked.value;
        for (const named of [{ agenda: { picked: deck }, documents: [{ picked: deck }] }, { documents: [{ picked: deck }] }]) {
            expect((await w.service.nameWithMeeting(NOTE, named)).ok).toBe(true);
            expect(w.state.files.get(NOTE)).toContain('aio-agenda: "[[Docs/plan.pptx]]"');
            expect(w.state.files.get(NOTE)).not.toContain('aio-documents');
        }
    });
    it('name the agenda and the documents in one edit, taking out an earlier check of the deck', async () => {
        const w = await world({ functions: () => true });
        const { run } = await full(w);
        expect((await w.service.add(run, [0])).ok).toBe(true);
        const opened = await w.service.open(NOTE);
        const id = opened.ok ? opened.value.sources[0].id : '';
        const deck = await read(w);
        expect(await w.service.nameWithMeeting(NOTE, { agenda: { picked: deck }, documents: [{ picked: deck, replaceId: id }] })).toMatchObject({ ok: true });
        const note = w.state.files.get(NOTE) ?? '';
        expect(note).toContain('aio-agenda: "[[Docs/plan.pptx]]"');
        // One file in both places is the agenda only
        expect(note).not.toContain('aio-documents');
        expect(note).not.toContain('[[Docs/plan.pptx|plan.pptx]]');
    });
    it('refuse a file outside the vault, a protected folder and too many, leaving the note as it was', async () => {
        const w = await world({ functions: () => true });
        const before = w.state.files.get(NOTE);
        const pasted = await w.service.read({ pasted: { name: 'deck.pptx', bytes: w.bytes } }, { notes: false, hidden: false });
        if (!pasted.ok) throw new Error(pasted.error);
        expect(await w.service.nameWithMeeting(NOTE, { documents: [{ picked: pasted.value }] })).toMatchObject({ ok: false, error: 'meeting-docs-agenda-not-in-vault' });
        const deck = await read(w);
        w.state.files.set(NOTE, (w.state.files.get(NOTE) ?? '').replace('---\n', `---\naio-documents: [${Array.from({ length: MAX_MEETING_DOCUMENTS }, (_, i) => `"[[d${i}.pdf]]"`).join(', ')}]\n`));
        const six = w.state.files.get(NOTE);
        expect(await w.service.nameWithMeeting(NOTE, { documents: [{ picked: deck }] })).toMatchObject({ ok: false, error: 'meeting-documents-too-many' });
        expect(w.state.files.get(NOTE)).toBe(six);
        w.state.files.set(NOTE, before ?? '');
        w.state.protectedFolders = ['Docs'];
        expect(await w.service.nameWithMeeting(NOTE, { documents: [{ picked: deck }] })).toMatchObject({ ok: false, error: 'meeting-docs-kept-out' });
        expect(w.state.files.get(NOTE)).toBe(before);
    });
    it('never rewrite a list the person made wrong, and never take out the part of another file of the same name', async () => {
        const w = await world({ functions: () => true });
        const { run } = await full(w);
        expect((await w.service.add(run, [0])).ok).toBe(true);
        const opened = await w.service.open(NOTE);
        const id = opened.ok ? opened.value.sources[0].id : '';
        const deck = await read(w);
        const other = { ...deck, hash: `ffffffffffff${deck.hash.slice(12)}` };
        expect(await w.service.nameWithMeeting(NOTE, { documents: [{ picked: other, replaceId: id }] })).toMatchObject({ ok: true });
        expect(w.state.files.get(NOTE)).toContain('plan (1 slide)');
        w.state.files.set(NOTE, (w.state.files.get(NOTE) ?? '').replace(/aio-documents: .*\n/, 'aio-documents: ["[[Docs/a.pdf]]", 42]\n'));
        const wrong = w.state.files.get(NOTE);
        expect(await w.service.nameWithMeeting(NOTE, { documents: [{ picked: deck }] })).toMatchObject({ ok: false, error: 'meeting-documents-list-invalid' });
        expect(w.state.files.get(NOTE)).toBe(wrong);
    });
    it('are read again at a remake under the keep-out rules of that moment', async () => {
        const w = await world({ functions: () => true });
        expect((await w.service.readNamed('Docs/plan.pptx', true, new AbortController().signal)).ok).toBe(true);
        w.state.terms = ['2027'];
        expect(await w.service.readNamed('Docs/plan.pptx', true, new AbortController().signal)).toMatchObject({ ok: false, error: 'meeting-docs-kept-out' });
        w.state.terms = [];
        w.state.protectedFolders = ['Docs'];
        expect(await w.service.readNamed('Docs/plan.pptx', true, new AbortController().signal)).toMatchObject({ ok: false, error: 'meeting-docs-kept-out' });
    });
    it('are compared as before while the minutes by function are off', async () => {
        const w = await world();
        const deck = await read(w);
        expect(w.service.contextDocument(deck)).toBe(false);
        expect(await w.service.nameWithMeeting(NOTE, { documents: [{ picked: deck }] })).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
    });
});
