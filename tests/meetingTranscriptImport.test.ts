import { describe, expect, it } from 'vitest';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { createHash } from 'node:crypto';
import { err, ok, type Result } from '../src/core/result';
import { cloneJournal, decodeJournal, emptyJournal, MAX_AUTO_ATTEMPTS, reconcileImports, type JournalEntry, type ProcessingJournal } from '../src/services/meetingPipeline/processingJournal';
import { importMeetingTranscript, reconcileTranscriptImports, titleAndDate, transcriptKey, TRANSCRIPT_MAX_BYTES, type TranscriptFileInfo, type TranscriptImportPorts } from '../src/services/meetingPipeline/transcriptImport';
import { transcriptText } from '../src/services/meetingPipeline/transcriptSourceText';
import { parseMeetingTranscript } from '../src/services/meetingPipeline/meetingTranscriptParse';
import { parseTranscriptFile, type TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { hasMeetingClaim, isMeetingNote } from '../src/services/meetingPipeline/meetingClaim';
import { MeetingProcessingQueue, type QueuePorts } from '../src/services/meetingPipeline/processingQueue';
import { planWrite } from '../src/services/meetingPipeline/meetingNoteWriter';
import { isImporterName } from '../src/services/meetingPipeline/meetingNoteRename';
import type { NoteContent } from '../src/services/meetingPipeline/meetingNoteFormat';

const TEAMS_VTT = `WEBVTT

a/1-0
00:00:03.000 --> 00:00:05.000
<v Louis Strydom>Morning. First the budget.</v>

a/2-0
00:00:09.000 --> 00:00:14.000
<v Kenneth O'Brien>I'll send the revised numbers by Friday.</v>
`;

const enc = (t: string): Uint8Array => new TextEncoder().encode(t);
const sha = (b: Uint8Array): Promise<string> => Promise.resolve(createHash('sha256').update(b).digest('hex'));

interface World {
    files: Map<string, Uint8Array | string>;
    journal: { current: ProcessingJournal; loaded: boolean; failSaveAt?: number; saves: number };
    ports: TranscriptImportPorts;
    created: string[];
}

function world(over: Partial<TranscriptImportPorts> = {}): World {
    const files = new Map<string, Uint8Array | string>();
    const journal: World['journal'] = { current: emptyJournal(), loaded: true, saves: 0 };
    const created: string[] = [];
    let n = 0;
    const ports: TranscriptImportPorts = {
        enabled: () => true,
        journal: {
            isLoaded: () => journal.loaded,
            get: () => cloneJournal(journal.current),
            save: (next): Promise<Result<void>> => {
                journal.saves++;
                if (journal.failSaveAt === journal.saves) return Promise.resolve(err('plaud-process-journal-corrupt'));
                journal.current = cloneJournal(next);
                return Promise.resolve(ok(undefined));
            },
        },
        readSource: (path) => { const f = files.get(path); return Promise.resolve(f === undefined ? err('plaud-note-unreadable') : ok(typeof f === 'string' ? enc(f) : f)); },
        sourceText: (bytes, format) => transcriptText(bytes, format),
        sha256: sha,
        sourceAllowed: () => true,
        notePathAllowed: () => true,
        textAllowed: () => true,
        importFolder: () => '0 Inbox',
        transcriptFolder: () => 'AI Organiser/Transcripts/Plaud',
        ensureFolder: () => Promise.resolve(ok(undefined)),
        exists: (path) => Promise.resolve(files.has(path)),
        createNote: (path, text) => {
            if (files.has(path)) return Promise.resolve(err('exists'));
            files.set(path, text);
            created.push(path);
            return Promise.resolve(ok(undefined));
        },
        readText: (path) => { const f = files.get(path); return Promise.resolve(ok(f === undefined ? null : typeof f === 'string' ? f : new TextDecoder().decode(f))); },
        uuid: () => `00000000-0000-4000-8000-00000000000${n++}`,
        now: () => new Date('2026-12-14T10:00:00.000Z'),
        ...over,
    };
    return { files, journal, ports, created };
}

const SOURCE: TranscriptFileInfo = { path: 'Downloads/Weekly sync-20241210_100000-Meeting Recording.vtt', basename: 'Weekly sync-20241210_100000-Meeting Recording', extension: 'vtt', mtime: Date.parse('2026-12-01T12:00:00Z') };

describe('importMeetingTranscript', () => {
    it('reads a file with the text of the Teams page, and refuses it as before while call transcripts are off', async () => {
        const text = 'Weekly sync - transcript\n\nBerg, Anna 0:03\nShall we start?\n\nEk, Carl 0:09\nYes, let us begin.\n\nBerg, Anna 0:20\nGood.\n';
        const file = { ...SOURCE, path: 'Downloads/a.txt', basename: 'Weekly sync 2026-12-01', extension: 'txt' };
        const off = world();
        off.files.set(file.path, text);
        expect(await importMeetingTranscript(file, off.ports)).toEqual(err('meeting-transcript-unreadable'));
        const on = world({ pageText: true });
        on.files.set(file.path, text);
        const r = await importMeetingTranscript(file, on.ports);
        expect(r.ok && r.value.speakers).toEqual(['Berg, Anna', 'Ek, Carl']);
    });
    it('writes the transcript file and a claimed note, and leaves an entry at transcribed (the queue never transcribes it)', async () => {
        const w = world();
        w.files.set(SOURCE.path, TEAMS_VTT);
        const r = await importMeetingTranscript(SOURCE, w.ports);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.notePath).toBe('0 Inbox/2024-12-10 Weekly sync.md');
        expect(r.value.platform).toBe('teams');
        expect(r.value.speakers).toEqual(['Louis Strydom', "Kenneth O'Brien"]);
        // Transcript first, then the note.
        expect(w.created).toEqual(['AI Organiser/Transcripts/Plaud/2024-12-10 Weekly sync (transcript).md', '0 Inbox/2024-12-10 Weekly sync.md']);

        const note = w.files.get(r.value.notePath) as string;
        expect(hasMeetingClaim(note)).toBe(true);
        expect(isMeetingNote(note)).toEqual({ meetingId: '00000000-0000-4000-8000-000000000000', kind: 'meeting' });
        expect(note).toContain('source: teams\nrecorded: 2024-12-10\n');
        expect(note.trimEnd().endsWith('# Weekly sync')).toBe(true);

        const key = transcriptKey(await sha(enc(TEAMS_VTT)));
        const e = w.journal.current.entries[key];
        expect(e).toMatchObject({ stage: 'transcribed', kind: 'meeting', kindSource: 'chosen', transcriptPath: 'AI Organiser/Transcripts/Plaud/2024-12-10 Weekly sync (transcript).md', source: { kind: 'transcript', platform: 'teams', format: 'vtt', title: 'Weekly sync', recorded: '2024-12-10' } });
        expect(e.transcriptIntent).toBeUndefined();
        const parsed = parseTranscriptFile(w.files.get(e.transcriptPath!) as string);
        expect(parsed?.meetingId).toBe(e.meetingId);
        expect(parsed?.lines.map((l) => l.speaker)).toEqual(['Louis Strydom', "Kenneth O'Brien"]);
        // The stored record reads back as written.
        const decoded = decodeJournal(JSON.parse(JSON.stringify(w.journal.current)));
        expect(decoded.status === 'ok' && decoded.journal.entries[key]).toEqual(e);
        // The rename after the first write recognises the name as the importer's.
        expect(isImporterName(e.notePath, { recorded: '2024-12-10', title: 'Weekly sync', plaudId: key })).toBe(true);
    });

    it('runs through the queue to a note with owner-grouped Actions, with zero transcription calls', async () => {
        const w = world();
        w.files.set(SOURCE.path, TEAMS_VTT);
        const r = await importMeetingTranscript(SOURCE, w.ports);
        if (!r.ok) throw new Error(r.error);
        const calls: string[] = [];
        let seen: TranscriptLine[] = [];
        const content: NoteContent = {
            kind: 'meeting', title: 'Budget review', minutes: 'The budget was discussed.',
            glance: { purpose: 'Review the budget', coreIssue: 'Q3 numbers', keyFacts: [], options: [], nextSteps: [] },
            actions: [{ text: 'Send the revised numbers', owner: "Kenneth O'Brien", due: '2024-12-13' }],
        };
        let written = '';
        const queuePorts: QueuePorts = {
            journal: w.ports.journal,
            enabled: () => true,
            isLarge: () => Promise.resolve(false),
            transcribe: () => { calls.push('transcribe'); return Promise.resolve(err('meeting-transcript-import-interrupted')); },
            transcriptAllowed: () => true,
            nameSpeakers: (lines) => Promise.resolve(lines),
            egressAllowed: () => { calls.push('egress-llm'); return Promise.resolve(ok(undefined)); },
            generate: (_e, lines) => { calls.push('generate'); seen = lines; return Promise.resolve(ok(content)); },
            saveContent: () => Promise.resolve(ok('sha')),
            loadContent: () => Promise.resolve(ok(content)),
            readTranscript: async (e) => { const t = await w.ports.readText(e.transcriptPath!); const p = t.ok && t.value ? parseTranscriptFile(t.value) : null; return p ? ok(p.lines) : err('x'); },
            write: async (e, c) => {
                const text = (await w.ports.readText(e.notePath));
                const plan = planWrite(text.ok ? text.value! : '', e, c, { writeId: 'w1', myNames: ['Louis Strydom'], transcriptPath: e.transcriptPath, importedHeadings: [e.source!.title], newId: () => 'abc123' });
                if (plan.kind !== 'write') return err('refused');
                written = plan.text;
                return ok({ ...e, stage: 'written' as const });
            },
            now: () => new Date(),
            onChange: () => undefined,
            log: () => undefined,
        };
        const q = new MeetingProcessingQueue(queuePorts);
        q.pump();
        await q.whenIdle();
        expect(calls).toEqual(['egress-llm', 'generate']);
        expect(seen.map((l) => l.speaker)).toEqual(['Louis Strydom', "Kenneth O'Brien"]);
        expect(Object.values(w.journal.current.entries)[0].stage).toBe('written');
        expect(written).toContain('# Budget review');
        expect(written).toContain('## Actions');
        expect(written).toContain("Kenneth O'Brien");
        expect(written).toContain('Send the revised numbers');
    });

    it('keeps what the queue saved while the last duplicate check was reading, and yields to a claim made meanwhile', async () => {
        const key = transcriptKey(await sha(enc(TEAMS_VTT)));
        const old = { plaudId: key, meetingId: 'old', kind: 'meeting', kindSource: 'chosen', notePath: '0 Inbox/gone.md', audioPath: SOURCE.path, audioSha256: 'h', stage: 'written', attempts: 0, at: '2026-12-01T00:00:00.000Z' } as const;
        const other = { ...old, plaudId: 'rec', meetingId: 'other', notePath: '0 Inbox/other.md' };
        const run = async (during: (entries: Record<string, unknown>) => void) => {
            const w = world();
            w.files.set(SOURCE.path, TEAMS_VTT);
            w.journal.current.entries[key] = { ...old };
            w.journal.current.entries.rec = { ...other, stage: 'transcribing' };
            const { readText } = w.ports;
            let reads = 0;
            // The second read of the deleted note is the check right before the claim.
            w.ports.readText = (path) => { if (path === old.notePath && ++reads === 2) during(w.journal.current.entries); return readText(path); };
            return { w, r: await importMeetingTranscript(SOURCE, w.ports) };
        };
        const kept = await run((e) => { e.rec = { ...other, stage: 'written' }; });
        expect(kept.r.ok).toBe(true);
        expect(kept.w.journal.current.entries.rec.stage).toBe('written');
        const raced = await run((e) => { e[key] = { ...old, meetingId: 'newer', stage: 'transcribed' }; });
        expect(raced.r).toEqual({ ok: false, error: 'meeting-transcript-already-imported' });
        expect(raced.w.journal.current.entries[key].meetingId).toBe('newer');
        expect(raced.w.created).toEqual([]);
    });

    it('turned off during any write: no meeting note, and the claim is taken back', async () => {
        for (const stopAt of ['save', 'transcript', 'folder']) {
            let on = true;
            const w = world({ enabled: () => on });
            w.files.set(SOURCE.path, TEAMS_VTT);
            const { journal, createNote, ensureFolder } = w.ports;
            let claimed = false;
            w.ports.journal = { ...journal, isLoaded: () => journal.isLoaded(), get: () => journal.get(), save: (j) => { claimed = true; if (stopAt === 'save') on = false; return journal.save(j); } };
            w.ports.createNote = (path, text) => { if (stopAt === 'transcript') on = false; return createNote(path, text); };
            w.ports.ensureFolder = (f) => { if (stopAt === 'folder' && claimed) on = false; return ensureFolder(f); };
            expect(await importMeetingTranscript(SOURCE, w.ports)).toEqual({ ok: false, error: 'meeting-transcript-off' });
            expect(w.journal.current.entries).toEqual({});
            expect(w.created.filter((p) => p.startsWith('0 Inbox/'))).toEqual([]);
            expect(w.created).toHaveLength(stopAt === 'save' ? 0 : 1);
        }
    });

    it('is off: nothing read, written or recorded', async () => {
        const w = world({ enabled: () => false });
        w.files.set(SOURCE.path, TEAMS_VTT);
        const before = JSON.stringify(w.journal.current);
        expect(await importMeetingTranscript(SOURCE, w.ports)).toEqual({ ok: false, error: 'meeting-transcript-off' });
        expect(w.created).toEqual([]);
        expect(JSON.stringify(w.journal.current)).toBe(before);
        expect(w.journal.saves).toBe(0);
    });

    it('refuses a file that is not a transcript, or one the keep-out rules hold back, before writing anything', async () => {
        const w = world();
        w.files.set('notes.txt', 'Shopping list\nMilk\nEggs');
        expect(await importMeetingTranscript({ path: 'notes.txt', basename: 'notes', extension: 'txt', mtime: 0 }, w.ports)).toEqual({ ok: false, error: 'meeting-transcript-unreadable' });
        w.files.set('x.pdf', 'whatever');
        expect(await importMeetingTranscript({ path: 'x.pdf', basename: 'x', extension: 'pdf', mtime: 0 }, w.ports)).toEqual({ ok: false, error: 'meeting-transcript-unreadable' });
        const kept = world({ textAllowed: () => false });
        kept.files.set(SOURCE.path, TEAMS_VTT);
        expect(await importMeetingTranscript(SOURCE, kept.ports)).toEqual({ ok: false, error: 'plaud-process-kept-out' });
        expect(w.created).toEqual([]);
        expect(kept.created).toEqual([]);
        expect(w.journal.saves + kept.journal.saves).toBe(0);
    });

    it('a source file in a kept-out folder is refused before it is read', async () => {
        let reads = 0;
        const w = world({ sourceAllowed: () => false });
        w.files.set(SOURCE.path, TEAMS_VTT);
        const real = w.ports.readSource;
        w.ports.readSource = (path) => { reads++; return real(path); };
        expect(await importMeetingTranscript(SOURCE, w.ports)).toEqual({ ok: false, error: 'plaud-process-kept-out' });
        expect(reads).toBe(0);
        expect(w.created).toEqual([]);
    });

    it('a source file over the size cap is refused before it is read', async () => {
        let reads = 0;
        const w = world();
        w.files.set(SOURCE.path, TEAMS_VTT);
        const real = w.ports.readSource;
        w.ports.readSource = (path) => { reads++; return real(path); };
        expect(await importMeetingTranscript({ ...SOURCE, size: TRANSCRIPT_MAX_BYTES + 1 }, w.ports)).toEqual({ ok: false, error: 'meeting-transcript-too-large' });
        expect(reads).toBe(0);
    });

    it('the keep-out guard reads speaker names too', async () => {
        const w = world({ textAllowed: (_p, text) => !text.includes('Kenneth') });
        w.files.set(SOURCE.path, TEAMS_VTT);
        expect(await importMeetingTranscript(SOURCE, w.ports)).toEqual({ ok: false, error: 'plaud-process-kept-out' });
        expect(w.created).toEqual([]);
    });

    it('two imports of the same export at once: one note, one refusal', async () => {
        const w = world();
        w.files.set(SOURCE.path, TEAMS_VTT);
        const [a, b] = await Promise.all([importMeetingTranscript(SOURCE, w.ports), importMeetingTranscript(SOURCE, w.ports)]);
        expect([a.ok, b.ok].sort()).toEqual([false, true]);
        expect(w.created.filter((p) => p.startsWith('0 Inbox/'))).toHaveLength(1);
    });

    it('a failed save of the finished import is reported, and the next start completes it', async () => {
        const w = world();
        w.files.set(SOURCE.path, TEAMS_VTT);
        w.journal.failSaveAt = 2;
        const r = await importMeetingTranscript(SOURCE, w.ports);
        expect(r).toEqual({ ok: false, error: 'plaud-process-journal-corrupt' });
        const settled = await reconcileTranscriptImports(cloneJournal(w.journal.current), w.ports);
        expect(Object.values(settled.journal.entries)[0].stage).toBe('transcribed');
    });

    it('refuses the same export twice, unless the person deleted the note it made', async () => {
        const w = world();
        w.files.set(SOURCE.path, TEAMS_VTT);
        const first = await importMeetingTranscript(SOURCE, w.ports);
        if (!first.ok) throw new Error(first.error);
        expect(await importMeetingTranscript(SOURCE, w.ports)).toEqual({ ok: false, error: 'meeting-transcript-already-imported' });
        // While it is still in flight (transcribed), deleting the note does not open a second import.
        w.files.delete(first.value.notePath);
        expect(await importMeetingTranscript(SOURCE, w.ports)).toEqual({ ok: false, error: 'meeting-transcript-already-imported' });
        const key = first.value.key;
        w.journal.current.entries[key] = { ...w.journal.current.entries[key], stage: 'written' };
        const again = await importMeetingTranscript(SOURCE, w.ports);
        expect(again.ok).toBe(true);
    });

    it('a note that cannot be created takes its claim back', async () => {
        const w = world();
        w.files.set(SOURCE.path, TEAMS_VTT);
        const real = w.ports.createNote;
        w.ports.createNote = (path, text) => (path.startsWith('0 Inbox/') ? Promise.resolve(err('plaud-folder-protected')) : real(path, text));
        expect(await importMeetingTranscript(SOURCE, w.ports)).toEqual({ ok: false, error: 'plaud-folder-protected' });
        expect(w.journal.current.entries).toEqual({});
    });

    it('a port that throws is a failure Result, and the next import still runs', async () => {
        const w = world({ sha256: () => Promise.reject(new Error('boom')) });
        w.files.set(SOURCE.path, TEAMS_VTT);
        expect(await importMeetingTranscript(SOURCE, w.ports)).toEqual({ ok: false, error: 'meeting-transcript-import-failed' });
        w.ports.sha256 = sha;
        expect((await importMeetingTranscript(SOURCE, w.ports)).ok).toBe(true);
    });

    it('a duplicate title gets the importer suffixes', async () => {
        const w = world();
        w.files.set('0 Inbox/2024-12-10 Weekly sync.md', 'mine');
        w.files.set(SOURCE.path, TEAMS_VTT);
        const r = await importMeetingTranscript(SOURCE, w.ports);
        expect(r.ok && r.value.notePath).toBe('0 Inbox/2024-12-10 Weekly sync (2).md');
        expect(w.files.get('0 Inbox/2024-12-10 Weekly sync.md')).toBe('mine');
    });
});

describe('a pasted transcript', () => {
    const pasted = (over: Partial<NonNullable<TranscriptFileInfo['pasted']>> = {}): TranscriptFileInfo => ({ path: '', basename: '', extension: 'txt', mtime: new Date(2026, 11, 16, 12).getTime(), pasted: { bytes: enc(TEAMS_VTT), title: 'Weekly planning', recorded: '2026-12-10', ...over } });
    it('becomes a note with the title and date given, and no file is read', async () => {
        const w = world({ readSource: () => { throw new Error('there is no file'); }, sourceAllowed: () => { throw new Error('there is no file'); } });
        const r = await importMeetingTranscript(pasted(), w.ports);
        expect(r.ok && r.value.notePath).toBe('0 Inbox/2026-12-10 Weekly planning.md');
        const entry = Object.values(w.journal.current.entries)[0];
        expect(entry.audioPath).toBe(entry.transcriptPath);
        expect(entry.stage).toBe('transcribed');
    });
    it('gets a title and a date of its own when none is given, or no such day exists', async () => {
        for (const recorded of ['', '2026-02-31', 'today']) {
            const r = await importMeetingTranscript(pasted({ title: '', recorded }), world().ports);
            expect(r.ok && r.value.notePath).toBe('0 Inbox/2026-12-16 Teams meeting.md');
        }
    });
    it('writes nothing when the call already has a note, or when the window was closed', async () => {
        const asked: string[] = [];
        const same: Partial<TranscriptImportPorts> = { sameCall: (n) => { asked.push(`${n.key.slice(0, 3)} ${n.recorded}`); return Promise.resolve('meeting-transcript-same-call'); } };
        for (const [over, code] of [[same, 'meeting-transcript-same-call'], [{ cancelled: () => true }, 'cancelled']] as const) {
            const w = world(over);
            expect(await importMeetingTranscript(pasted(), w.ports)).toEqual({ ok: false, error: code });
            expect([w.created, w.journal.saves]).toEqual([[], 0]);
        }
        expect(asked).toEqual(['tx_ 2026-12-10']);
    });
});

describe('reconcileTranscriptImports', () => {
    async function interrupted(): Promise<{ w: World; key: string; e: JournalEntry }> {
        const w = world();
        w.files.set(SOURCE.path, TEAMS_VTT);
        w.journal.failSaveAt = 2; // the save that would record `transcribed`
        const r = await importMeetingTranscript(SOURCE, w.ports);
        expect(r.ok).toBe(false);
        const key = transcriptKey(await sha(enc(TEAMS_VTT)));
        const e = w.journal.current.entries[key];
        expect(e.stage).toBe('importing');
        return { w, key, e };
    }

    it('both files there: the import finished', async () => {
        const { w, key } = await interrupted();
        const r = await reconcileTranscriptImports(cloneJournal(w.journal.current), w.ports);
        expect(r.changed).toEqual([key]);
        expect(r.journal.entries[key].stage).toBe('transcribed');
        expect(r.journal.entries[key].transcriptSha256).toMatch(/^[0-9a-f]{64}$/);
    });

    it('no note: the import never happened', async () => {
        const { w, key, e } = await interrupted();
        w.files.delete(e.notePath);
        const r = await reconcileTranscriptImports(cloneJournal(w.journal.current), w.ports);
        expect(r.journal.entries[key]).toBeUndefined();
    });

    it('a note without its transcript: failed, for the person, never retried on its own', async () => {
        const { w, key, e } = await interrupted();
        w.files.delete(e.transcriptIntent!.path);
        const r = await reconcileTranscriptImports(cloneJournal(w.journal.current), w.ports);
        expect(r.journal.entries[key]).toMatchObject({ stage: 'failed', code: 'meeting-transcript-import-interrupted', attempts: MAX_AUTO_ATTEMPTS });
    });

    it('a read that failed decides nothing; the Plaud settle step leaves transcript entries alone', async () => {
        const { w, key } = await interrupted();
        const r = await reconcileTranscriptImports(cloneJournal(w.journal.current), { ...w.ports, readText: () => Promise.resolve(err('plaud-note-unreadable')) });
        expect(r.changed).toEqual([]);
        const plaud = reconcileImports(w.journal.current, { entries: {}, pending: {} }, new Date());
        expect(plaud.dropped).toEqual([]);
        expect(plaud.journal.entries[key].stage).toBe('importing');
    });
});

describe('journal source field', () => {
    it('a Plaud entry has no source and is stored byte-identically; an unknown platform degrades, a broken source is unreadable', () => {
        const plaudEntry: JournalEntry = { plaudId: 'abc123', meetingId: 'm', kind: 'meeting', kindSource: 'guessed', notePath: 'n.md', audioPath: 'a.ogg', audioSha256: 'h', stage: 'queued', attempts: 0, at: '2026-01-01T00:00:00.000Z' };
        const raw = { v: 1, entries: { abc123: plaudEntry } };
        const d = decodeJournal(raw);
        expect(d.status === 'ok' && JSON.stringify(d.journal)).toBe(JSON.stringify(raw));
        const newer = decodeJournal({ v: 1, entries: { abc123: { ...plaudEntry, source: { kind: 'transcript', platform: 'skype', format: 'pdf', title: 't', recorded: '2024-01-01' } } } });
        expect(newer.status === 'ok' && newer.journal.entries.abc123.source).toEqual({ kind: 'transcript', platform: 'transcript', format: 'text', title: 't', recorded: '2024-01-01' });
        expect(decodeJournal({ v: 1, entries: { abc123: { ...plaudEntry, source: { kind: 'transcript', platform: 'teams', format: 'vtt', title: '', recorded: '2024-01-01' } } } }).status).toBe('corrupt');
    });
});

describe('titleAndDate', () => {
    it('reads the platform file names, a docx date line, and falls back to the file date', () => {
        expect(titleAndDate('Weekly sync-20241210_100000-Meeting Recording', '', 0, 'teams')).toEqual({ title: 'Weekly sync', recorded: '2024-12-10' });
        expect(titleAndDate('GMT20241203-140000_Recording', '', 0, 'zoom')).toEqual({ title: 'Zoom meeting', recorded: '2024-12-03' });
        expect(titleAndDate('Project kickoff - Transcript', 'Project kickoff\nDecember 4, 2024, 10:00AM\n', 0, 'meet')).toEqual({ title: 'Project kickoff', recorded: '2024-12-04' });
        expect(titleAndDate('Board_call_transcript', '', new Date(2026, 10, 30, 12).getTime(), 'transcript')).toEqual({ title: 'Board call', recorded: '2026-11-30' });
    });
});

describe('a real Word transcript', () => {
    it('reads a Teams .docx through officeparser into named lines', async () => {
        const doc = new Document({ sections: [{ children: [
            new Paragraph('Weekly sync-20241210_100000-Meeting Recording'),
            new Paragraph('December 10, 2024, 10:00AM'),
            new Paragraph('45m 12s'),
            new Paragraph({ children: [new TextRun('Louis Strydom'), new TextRun('\t0:03')] }),
            new Paragraph('Morning everyone.'),
            new Paragraph({ children: [new TextRun("Kenneth O'Brien"), new TextRun('   1:02')] }),
            new Paragraph("I'll send the numbers by Friday."),
        ] }] });
        const bytes = new Uint8Array(await Packer.toBuffer(doc));
        const text = await transcriptText(bytes, 'docx');
        expect(text.ok).toBe(true);
        if (!text.ok) return;
        const parsed = parseMeetingTranscript(text.value, 'docx');
        expect(parsed.ok && parsed.value.lines).toEqual([
            { at: 3, speaker: 'Louis Strydom', text: 'Morning everyone.' },
            { at: 62, speaker: "Kenneth O'Brien", text: "I'll send the numbers by Friday." },
        ]);
    });

    it('a .docx that is not a Word document is unreadable, and UTF-16 text is decoded', async () => {
        expect(await transcriptText(enc('not a zip'), 'docx')).toEqual({ ok: false, error: 'meeting-transcript-unreadable' });
        const utf16 = new Uint8Array([0xff, 0xfe, ...Array.from('WEBVTT').flatMap((c) => [c.charCodeAt(0), 0])]);
        expect(await transcriptText(utf16, 'text')).toEqual({ ok: true, value: 'WEBVTT' });
    });
});
