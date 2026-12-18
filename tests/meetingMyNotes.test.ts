/** The person's notes file of a meeting: its format, its store, the setting and the gate. */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { ok, err, type Result } from '../src/core/result';
import { noteChangesOn } from '../src/services/plaudImport/plaudGate';
import { appendEntries, entryId, splitNote, makeEntry, noteText, notesPath, parseMyNotes, renderMyNotes } from '../src/services/meetingPipeline/noteChanges/myNotes';
import { MyNotesStore, NOTES_CHANGED, NOTES_UNREADABLE, NOTES_WRITE_FAILED, type MyNotesPorts } from '../src/services/meetingPipeline/noteChanges/myNotesStore';

const ID = '11111111-2222-4333-8444-555555555555';
const TRANSCRIPT = 'Transcripts/2026-12-18 Board.md';
const PATH = 'Transcripts/2026-12-18 Board (my notes).md';

describe('the notes file format', () => {
    it('lies beside the transcript', () => {
        expect(notesPath(TRANSCRIPT)).toBe(PATH);
        expect(notesPath('Transcripts/x')).toBe('Transcripts/x (my notes).md');
    });

    it('reads back what it writes, entry for entry', () => {
        const entries = ['The board wants numbers before Christmas.', 'Kenneth said · the plan is fine'].map((t) => makeEntry('2026-12-18', t)!);
        const text = renderMyNotes({ meetingId: ID, entries });
        expect(text).toBe(`---\naio-notes-of: ${ID}\n---\n\n- 2026-12-18 · The board wants numbers before Christmas. ^${entries[0].id}\n- 2026-12-18 · Kenneth said · the plan is fine ^${entries[1].id}\n`);
        expect(parseMyNotes(text)).toEqual({ meetingId: ID, entries });
    });

    it('gives an id from the day and the text, the same each time', () => {
        expect(entryId('2026-12-18', 'a')).toMatch(/^n-[a-z0-9]{6}$/);
        expect(entryId('2026-12-18', 'a')).toBe(entryId('2026-12-18', 'a'));
        expect(entryId('2026-12-18', 'a')).not.toBe(entryId('2026-12-19', 'a'));
    });

    it('reads a line the person wrote by hand with no day and an id from its text', () => {
        const parsed = parseMyNotes(`---\naio-notes-of: ${ID}\n---\n\n# My notes\n\n- Something I remembered\nA plain line too\n`);
        expect(parsed?.entries).toEqual([
            { id: entryId('', 'Something I remembered'), day: '', text: 'Something I remembered' },
            { id: entryId('', 'A plain line too'), day: '', text: 'A plain line too' },
        ]);
    });

    it('is not a notes file without its property', () => {
        expect(parseMyNotes('- 2026-12-18 · x')).toBeNull();
        expect(parseMyNotes('---\nother: 1\n---\n- x')).toBeNull();
    });

    it('keeps an entry to one line that cannot open structure or forge an id', () => {
        expect(noteText('first\nsecond ^n-abcdef')).toBe('first second');
        expect(noteText('## A heading')).toBe('A heading');
        expect(noteText('- [ ] a task ^aio-abc123')).toBe('a task');
        expect(noteText('x'.repeat(500))).toHaveLength(400);
        expect(makeEntry('2026-12-18', '  \n ')).toBeNull();
    });

    it('adds at the end, keeps what the person wrote, and adds an entry only once', () => {
        const a = makeEntry('2026-12-18', 'First')!;
        const b = makeEntry('2026-12-19', 'Second')!;
        const made = appendEntries(null, ID, [a]);
        expect(made?.added).toEqual([a]);
        const edited = `${made!.text}- I wrote this myself\n\n`;
        const next = appendEntries(edited, ID, [a, b]);
        expect(next?.added).toEqual([b]);
        expect(next?.text).toBe(`---\naio-notes-of: ${ID}\n---\n\n- 2026-12-18 · First ^${a.id}\n- I wrote this myself\n- 2026-12-19 · Second ^${b.id}\n`);
        expect(appendEntries(next!.text, ID, [a, b])).toEqual({ text: next!.text, added: [] });
        expect(appendEntries(next!.text, 'another-meeting', [a])).toBeNull();
    });

    it('puts a blank line after the properties of an empty file', () => {
        const a = makeEntry('2026-12-18', 'First')!;
        expect(appendEntries(`---\naio-notes-of: ${ID}\n---\n`, ID, [a])?.text).toBe(`---\naio-notes-of: ${ID}\n---\n\n- 2026-12-18 · First ^${a.id}\n`);
    });
});

function world(files: Record<string, string> = {}, found: string[] = []) {
    const writes: Array<{ op: 'create' | 'change'; path: string; text: string }> = [];
    const ports: MyNotesPorts = {
        readText: async (path) => ok(files[path] ?? null),
        exists: async (path) => path in files,
        create: async (path, text): Promise<Result<void>> => {
            if (path in files) return err('exists');
            files[path] = text; writes.push({ op: 'create', path, text }); return ok(undefined);
        },
        change: async (path, baseline, text): Promise<Result<void>> => {
            if (files[path] !== baseline) return err('stale');
            files[path] = text; writes.push({ op: 'change', path, text }); return ok(undefined);
        },
        found: () => found,
    };
    return { files, writes, store: new MyNotesStore(ports) };
}
const meeting = { meetingId: ID, transcriptPath: TRANSCRIPT };

describe('the notes store', () => {
    it('makes the file beside the transcript, then adds to it', async () => {
        const w = world();
        const a = makeEntry('2026-12-18', 'First')!;
        expect(await w.store.append(meeting, [a])).toEqual(ok({ added: 1, path: PATH }));
        const b = makeEntry('2026-12-18', 'Second')!;
        expect(await w.store.append(meeting, [a, b])).toEqual(ok({ added: 1, path: PATH }));
        expect(w.writes.map((x) => x.op)).toEqual(['create', 'change']);
        expect(parseMyNotes(w.files[PATH])?.entries.map((e) => e.text)).toEqual(['First', 'Second']);
    });

    it('writes nothing when every entry is there already', async () => {
        const a = makeEntry('2026-12-18', 'First')!;
        const w = world({ [PATH]: renderMyNotes({ meetingId: ID, entries: [a] }) });
        expect(await w.store.append(meeting, [a])).toEqual(ok({ added: 0, path: PATH }));
        expect(w.writes).toEqual([]);
    });

    it('finds a renamed file by its property', async () => {
        const a = makeEntry('2026-12-18', 'First')!;
        const w = world({ 'Elsewhere/renamed.md': renderMyNotes({ meetingId: ID, entries: [a] }) }, ['Elsewhere/renamed.md']);
        const r = await w.store.read(meeting);
        expect(r.ok && r.value?.path).toBe('Elsewhere/renamed.md');
        await w.store.append(meeting, [makeEntry('2026-12-18', 'Second')!]);
        expect(w.writes.map((x) => x.path)).toEqual(['Elsewhere/renamed.md']);
    });

    it('refuses two files for one meeting, and a file beside the transcript that is not its notes', async () => {
        const one = renderMyNotes({ meetingId: ID, entries: [] });
        expect(await world({ [PATH]: one, 'B.md': one }, ['B.md']).store.read(meeting)).toEqual(err(NOTES_UNREADABLE));
        const w = world({ [PATH]: 'something the person keeps here' });
        expect(await w.store.append(meeting, [makeEntry('2026-12-18', 'x')!])).toEqual(err(NOTES_UNREADABLE));
        expect(w.files[PATH]).toBe('something the person keeps here');
    });

    it('leaves the file as it was when it changed meanwhile', async () => {
        const w = world({ [PATH]: renderMyNotes({ meetingId: ID, entries: [] }) });
        const ports = (w.store as unknown as { p: MyNotesPorts }).p;
        const change = ports.change;
        ports.change = async (path, baseline, text) => { w.files[path] = `${baseline}- typed meanwhile\n`; return change(path, baseline, text); };
        expect(await w.store.append(meeting, [makeEntry('2026-12-18', 'x')!])).toEqual(err(NOTES_CHANGED));
        expect(w.files[PATH]).toContain('typed meanwhile');
        expect(w.files[PATH]).not.toContain('· x');
    });
});

describe('the setting and the gate', () => {
    const on = { ...DEFAULT_SETTINGS, meetingReadWhole: true, meetingNoteChanges: true, featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'plaud-import': true } };

    it('is off by default, and a stored value that is not true is off', () => {
        expect(DEFAULT_SETTINGS.meetingNoteChanges).toBe(false);
        for (const v of [undefined, 'yes', 1, null]) expect(migrateOldSettings({ meetingNoteChanges: v })?.meetingNoteChanges).toBe(false);
        expect(migrateOldSettings({ meetingNoteChanges: true })?.meetingNoteChanges).toBe(true);
    });

    it('is on only with the feature, the whole reading and the setting', () => {
        expect(noteChangesOn(on)).toBe(true);
        expect(noteChangesOn({ ...on, meetingNoteChanges: false })).toBe(false);
        expect(noteChangesOn({ ...on, meetingReadWhole: false })).toBe(false);
        expect(noteChangesOn({ ...on, featureFlags: { ...on.featureFlags, 'plaud-import': false } })).toBe(false);
    });
});

describe('a port that throws (M4, M12)', () => {
    const a = makeEntry('2026-12-18', 'First')!;
    const boom = async (): Promise<never> => { throw new Error('disk gone'); };
    for (const port of ['exists', 'found', 'readText'] as const) {
        it(`${port} throwing: read and append resolve to an error`, async () => {
            const w = world({ [PATH]: renderMyNotes({ meetingId: ID, entries: [] }) });
            const ports = (w.store as unknown as { p: Record<string, unknown> }).p;
            const real = ports[port];
            ports[port] = port === 'found' ? () => { throw new Error('cache gone'); } : boom;
            expect(await w.store.read(meeting)).toEqual(err(NOTES_UNREADABLE));
            expect(await w.store.append(meeting, [a])).toEqual(err(NOTES_UNREADABLE));
            // The queue recovers: the next addition works.
            ports[port] = real;
            expect(await w.store.append(meeting, [a])).toEqual(ok({ added: 1, path: PATH }));
        });
    }
    for (const port of ['create', 'change'] as const) {
        it(`${port} throwing: append resolves to an error, and the next one works`, async () => {
            const w = world(port === 'change' ? { [PATH]: renderMyNotes({ meetingId: ID, entries: [] }) } : {});
            const ports = (w.store as unknown as { p: Record<string, unknown> }).p;
            const real = ports[port];
            ports[port] = boom;
            expect(await w.store.append(meeting, [a])).toEqual(err(NOTES_WRITE_FAILED));
            ports[port] = real;
            expect(await w.store.append(meeting, [a])).toEqual(ok({ added: 1, path: PATH }));
        });
    }
});

describe('the final gate', () => {
    it('a long text becomes notes that each fit, split at paragraphs, sentences and words, none dropped', () => {
        const sentence = 'The venue was too small for the board and the guests. ';
        const long = `${sentence.repeat(20)}\n\nShort paragraph.\n\n${'word '.repeat(150)}${'x'.repeat(900)}`;
        const parts = splitNote(long);
        expect(parts.every((p) => p.length > 0 && p.length <= 400)).toBe(true);
        expect(parts.join(' ').replace(/\s+/g, '')).toBe(long.replace(/\s+/g, ''));
        expect(parts).toContain('Short paragraph.');
        expect(parts[0].endsWith('guests.')).toBe(true);
        expect(parts.every((p) => makeEntry('2026-12-18', p)?.text === p)).toBe(true);
    });

    it('a write refused before its recompute (baseline-changed) is a changed file too', async () => {
        const w = world({ [PATH]: renderMyNotes({ meetingId: ID, entries: [] }) });
        (w.store as unknown as { p: MyNotesPorts }).p.change = async () => err('baseline-changed');
        expect(await w.store.append(meeting, [makeEntry('2026-12-18', 'x')!])).toEqual(err(NOTES_CHANGED));
    });
});
