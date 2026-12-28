/** The meeting inbox folder: what is taken from it, when, once, and how an interrupted or incomplete claim is settled. Wiring: meetingInboxWiring.test.ts. */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { err, ok, type Result } from '../src/core/result';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { checkMeetingInbox } from '../src/services/meetingPipeline/meetingInboxGate';
import { claimInboxRecording, inboxKey, inboxNoteText, recordingTitleAndDate, settleInboxClaims, type InboxFile, type InboxRecordingPorts } from '../src/services/meetingPipeline/inboxRecording';
import { INBOX_LOOK_MS, INBOX_READS_PER_LOOK, INBOX_RETRY_MS, MeetingInboxScanner, type InboxRefusal, type InboxScanPorts } from '../src/services/meetingPipeline/meetingInboxScan';
import { cloneJournal, decodeJournal, emptyJournal, isInboxKey, reconcileImports, type JournalEntry, type ProcessingJournal } from '../src/services/meetingPipeline/processingJournal';
import { isMeetingNote } from '../src/services/meetingPipeline/meetingClaim';
import { isUntouchedImport, planWrite } from '../src/services/meetingPipeline/meetingNoteWriter';
import { isImporterName } from '../src/services/meetingPipeline/meetingNoteRename';
import { MeetingProcessingQueue, type QueuePorts } from '../src/services/meetingPipeline/processingQueue';
import type { NoteContent } from '../src/services/meetingPipeline/meetingNoteFormat';
import { enc, sha256Of as sha } from './helpers/testUtils';

const mp3 = (words: string): Uint8Array => enc(`ID3${words}`);
const T0 = Date.parse('2026-12-15T10:00:00Z');
const VTT = 'WEBVTT\n\na/1-0\n00:00:03.000 --> 00:00:05.000\n<v Owen Strand>Morning.</v>\n';
const A = 'Meeting inbox/Recording_20261214_093000.mp3';

const entry = (over: Partial<JournalEntry>): JournalEntry => ({
    plaudId: 'x', meetingId: '00000000-0000-4000-8000-0000000000aa', kind: 'meeting', kindSource: 'guessed', notePath: '0 Inbox/n.md', audioPath: 'a.mp3',
    audioSha256: 'h', stage: 'queued', attempts: 0, at: new Date(T0).toISOString(), ...over,
});

function world() {
    const files = new Map<string, { bytes: Uint8Array; mtime: number }>();
    const notes = new Map<string, string>();
    const journal = { current: emptyJournal(), saves: 0, failAt: new Set<number>() };
    const state: { now: number; key: string | null; readFails: Set<string>; onRead?: () => void } = { now: T0, key: 'k1', readFails: new Set() };
    const links = new Map<string, Array<{ path: string; meetingId?: string }>>();
    const running = new Set<string>();
    const started: string[] = [], transcripts: string[] = [], reads: string[] = [], refused: InboxRefusal[][] = [];
    let n = 0;
    const store = {
        isLoaded: () => true,
        get: () => cloneJournal(journal.current),
        save: (next: ProcessingJournal): Promise<Result<void>> => {
            journal.saves++;
            if (journal.failAt.has(journal.saves)) return Promise.resolve(err('plaud-process-journal-corrupt'));
            journal.current = cloneJournal(next);
            return Promise.resolve(ok(undefined));
        },
    };
    const claimPorts: InboxRecordingPorts = {
        journal: store, isRunning: (k) => running.has(k), still: () => true, importFolder: () => '0 Inbox', notePathAllowed: () => true,
        ensureFolder: () => Promise.resolve(ok(undefined)),
        exists: (p) => Promise.resolve(notes.has(p)),
        createNote: (p, t) => { if (notes.has(p)) return Promise.resolve(err('exists')); notes.set(p, t); return Promise.resolve(ok(undefined)); },
        readText: (p) => Promise.resolve(ok(notes.get(p) ?? null)),
        uuid: () => `00000000-0000-4000-8000-${String(n++).padStart(12, '0')}`,
        now: () => new Date(state.now),
    };
    const info = (path: string): InboxFile => {
        const f = files.get(path)!;
        const name = path.slice(path.lastIndexOf('/') + 1);
        return { path, basename: name.replace(/\.[^.]+$/, ''), extension: name.split('.').pop()!, size: f.bytes.byteLength, mtime: f.mtime };
    };
    const ports: InboxScanPorts = {
        intake: () => (state.key === null ? null : { key: state.key, folder: 'Meeting inbox' }),
        listFiles: () => [...files.keys()].map(info),
        stat: (p) => (files.has(p) ? info(p) : null),
        journal: store,
        pathAllowed: (p) => !p.includes('Secret'),
        isRunning: (k) => running.has(k),
        linkedFrom: () => links,
        read: (p) => {
            reads.push(p);
            const bytes = files.get(p)?.bytes ?? null;
            state.onRead?.();
            return Promise.resolve(state.readFails.has(p) ? err('plaud-note-unreadable') : ok(bytes));
        },
        sha256: (b) => Promise.resolve(sha(b)),
        claimRecording: (f, s, still) => claimInboxRecording(f, s, { ...claimPorts, still }),
        importTranscript: (f) => {
            transcripts.push(f.path);
            const s = sha(files.get(f.path)!.bytes);
            const id = `tx_${s.slice(0, 32)}`;
            journal.current.entries[id] = entry({ plaudId: id, audioPath: f.path, audioSha256: s, stage: 'transcribed' });
            return Promise.resolve(ok({ notePath: `0 Inbox/${f.basename}.md` }));
        },
        now: () => state.now,
        onStarted: (f) => started.push(f.path),
        onRefused: (r) => refused.push(r),
    };
    return {
        files, notes, journal, state, links, running, started, transcripts, reads, refused, claimPorts, ports,
        scanner: () => new MeetingInboxScanner(ports),
        // Synced files keep an old modified time: it must prove nothing.
        put: (path: string, bytes: Uint8Array, mtime = T0 - 86_400_000) => { files.set(path, { bytes, mtime }); },
    };
}
type World = ReturnType<typeof world>;

const entries = (w: World): JournalEntry[] => Object.values(w.journal.current.entries);
/** Looks one minute apart. */
const looks = async (w: World, s: MeetingInboxScanner, count: number): Promise<void> => { for (let i = 0; i < count; i++) { await s.look(); w.state.now += INBOX_LOOK_MS; } };

describe('meeting inbox: a recording', () => {
    it('becomes a claimed note and a queued entry at the second look, and the file is only read', async () => {
        const w = world();
        const bytes = mp3('hello');
        w.put(A, bytes);
        const s = w.scanner();
        await looks(w, s, 1);
        expect(entries(w)).toEqual([]);
        await looks(w, s, 1);
        const [e] = entries(w);
        expect(e).toMatchObject({
            plaudId: inboxKey(sha(bytes)), stage: 'queued', kind: 'meeting', kindSource: 'guessed', audioPath: A, audioSha256: sha(bytes),
            notePath: '0 Inbox/2026-12-14 Recording 093000.md',
        });
        const note = w.notes.get(e.notePath)!;
        expect(isMeetingNote(note)?.meetingId).toBe(e.meetingId);
        expect(note).toContain(`![[${A}]]`);
        expect(isUntouchedImport(note.split('---\n').pop()!)).toBe(true);
        expect(w.started).toEqual([A]);
        expect([...w.files.keys()]).toEqual([A]);
        expect(w.files.get(A)!.bytes).toBe(bytes);
    });

    it('waits while the file is empty, grows, or changes as it is read', async () => {
        const w = world();
        const s = w.scanner();
        w.put(A, enc(''));
        await looks(w, s, 2);
        for (let i = 1; i <= 3; i++) { w.put(A, mp3('x'.repeat(i))); await looks(w, s, 1); }
        expect(w.reads).toEqual([]);
        w.state.onRead = () => { w.put(A, mp3('longer still')); };
        await looks(w, s, 1);
        expect(w.reads).toEqual([A]);
        expect(entries(w)).toEqual([]);
        w.state.onRead = undefined;
        await looks(w, s, 3);
        expect(entries(w).map((e) => e.audioSha256)).toEqual([sha(mp3('longer still'))]);
    });

    it('is taken once: a copy in the same look, a Plaud import of it, and a deleted note make nothing', async () => {
        const w = world();
        w.put(A, mp3('one'));
        w.put('Meeting inbox/copy.mp3', mp3('one'));
        w.put('Meeting inbox/from plaud.mp3', mp3('plaud'));
        w.journal.current.entries.rec = entry({ plaudId: 'rec', audioPath: 'Recordings/p.mp3', audioSha256: sha(mp3('plaud')), stage: 'written' });
        const s = w.scanner();
        await looks(w, s, 2);
        expect(entries(w)).toHaveLength(2);
        expect(w.notes.size).toBe(1);
        // The person deleted the note; the file is still in the folder. It must not come back, not now and not after a restart.
        w.notes.clear();
        await looks(w, s, 2);
        await looks(w, w.scanner(), 3);
        expect(entries(w)).toHaveLength(2);
        expect(w.notes.size).toBe(0);
    });

    it('is not read again: not at the next looks, and not after a restart', async () => {
        const w = world();
        w.put(A, mp3('one'));
        await looks(w, w.scanner(), 5);
        await looks(w, w.scanner(), 3);
        expect(w.reads).toEqual([A]);
    });

    it('its entry runs through the queue, and the note it started as is one the writer and the rename recognise', async () => {
        const w = world();
        w.put(A, mp3('one'));
        await looks(w, w.scanner(), 2);
        const content: NoteContent = { kind: 'meeting', title: 'Budget review', glance: { purpose: 'Budget.', keyFacts: [], options: [], nextSteps: [] }, actions: [], minutes: 'M' } as unknown as NoteContent;
        let written = '';
        const ports: QueuePorts = {
            journal: w.claimPorts.journal, enabled: () => true, isLarge: () => Promise.resolve(false),
            transcribe: (e) => Promise.resolve(ok({
                entry: { ...e, stage: 'transcribed' as const, transcriptPath: 't.md', transcriptSha256: 'h' },
                lines: [{ at: 0, speaker: 'Speaker 1', text: 'hi' }, { at: 9, speaker: 'Speaker 2', text: 'yes' }],
            })),
            transcriptAllowed: () => true, nameSpeakers: (l) => Promise.resolve(l), egressAllowed: () => Promise.resolve(ok(undefined)),
            generate: () => Promise.resolve(ok(content)), saveContent: () => Promise.resolve(ok('sha')), loadContent: () => Promise.resolve(ok(content)),
            readTranscript: () => Promise.resolve(err('x')),
            write: (e, c) => {
                const plan = planWrite(w.notes.get(e.notePath)!, e, c, { writeId: 'w1', myNames: [], importedHeadings: [e.inbox!.title], newId: () => 'abc123' });
                if (plan.kind !== 'write') return Promise.resolve(err('refused'));
                written = plan.text;
                return Promise.resolve(ok({ ...e, stage: 'written' as const }));
            },
            now: () => new Date(), onChange: () => undefined, log: () => undefined,
        };
        const q = new MeetingProcessingQueue(ports);
        q.pump();
        await q.whenIdle();
        const [e] = entries(w);
        expect(e.stage).toBe('written');
        expect(written).toContain('# Budget review');
        expect(written).toContain(`![[${A}]]`);
        expect(isImporterName(e.notePath, { recorded: e.inbox!.recorded, title: e.inbox!.title, plaudId: e.plaudId })).toBe(true);
    });
});

describe('meeting inbox: a file claimed before it had fully arrived', () => {
    const half = mp3('ha');
    const whole = mp3('half and the rest');
    async function claimedHalf(stage: Partial<JournalEntry>): Promise<{ w: World; s: MeetingInboxScanner; before: JournalEntry }> {
        const w = world();
        const s = w.scanner();
        w.put(A, half);
        await looks(w, s, 2);
        const before = { ...entries(w)[0], ...stage };
        w.journal.current.entries[before.plaudId] = before;
        w.put(A, whole);
        return { w, s, before };
    }

    it('gives its note and meeting to the complete file while it has no transcript', async () => {
        const { w, s, before } = await claimedHalf({ stage: 'failed', failedStage: 'transcribing', code: 'plaud-process-transcribe-failed', attempts: 3, transcriptIntent: { path: 'p', opId: 'o' } });
        await looks(w, s, 2);
        expect(entries(w)).toHaveLength(1);
        expect(entries(w)[0]).toMatchObject({ plaudId: inboxKey(sha(whole)), meetingId: before.meetingId, notePath: before.notePath, stage: 'queued', attempts: 0 });
        expect(entries(w)[0].transcriptIntent).toBeUndefined();
        expect(w.notes.size).toBe(1);
    });

    it('is left alone while the queue works on it, and taken at a later look', async () => {
        const { w, s, before } = await claimedHalf({});
        w.running.add(before.plaudId);
        const reads = w.reads.length;
        await looks(w, s, 3);
        expect(w.reads).toHaveLength(reads);
        expect(entries(w).map((e) => e.plaudId)).toEqual([before.plaudId]);
        // The queue may also pick it up after the file was read: the claim itself looks again, right before it saves.
        const f: InboxFile = { path: A, basename: 'r', extension: 'mp3', size: whole.byteLength, mtime: 1 };
        expect((await claimInboxRecording(f, sha(whole), w.claimPorts)).ok).toBe(false);
        expect(entries(w).map((e) => e.plaudId)).toEqual([before.plaudId]);
        w.running.clear();
        await looks(w, s, 2);
        expect(entries(w).map((e) => e.plaudId)).toEqual([inboxKey(sha(whole))]);
    });

    it('a save that fails never leaves a runnable entry that was not saved', async () => {
        const { w, before } = await claimedHalf({});
        const f: InboxFile = { path: A, basename: 'Recording_20261214_093000', extension: 'mp3', size: whole.byteLength, mtime: 1 };
        w.journal.failAt = new Set([w.journal.saves + 1]);
        expect((await claimInboxRecording(f, sha(whole), w.claimPorts)).ok).toBe(false);
        expect(entries(w).map((e) => e.plaudId)).toEqual([before.plaudId]);
        // The second step fails: it stays `importing`, which the queue does not run, and the next look settles it by its note.
        w.journal.failAt = new Set([w.journal.saves + 2]);
        expect((await claimInboxRecording(f, sha(whole), w.claimPorts)).ok).toBe(false);
        expect(entries(w)).toHaveLength(1);
        expect(entries(w)[0]).toMatchObject({ plaudId: inboxKey(sha(whole)), stage: 'importing' });
        expect(await settleInboxClaims(w.claimPorts)).toEqual(ok(1));
        expect(entries(w)[0].stage).toBe('queued');
    });

    it('with a transcript it is a finished meeting: new content under the same name gets its own note', async () => {
        const { w, s } = await claimedHalf({ stage: 'written', transcriptPath: 't.md', transcriptSha256: 'h' });
        await looks(w, s, 2);
        expect(entries(w)).toHaveLength(2);
        expect(w.notes.size).toBe(2);
    });

    it('is not taken up again once its note is in a protected or kept-out folder', async () => {
        const { w, s, before } = await claimedHalf({ stage: 'kept-out' });
        w.claimPorts.notePathAllowed = () => false;
        await looks(w, s, 2);
        expect(entries(w)).toEqual([before]);
        expect(s.refusals()).toEqual([{ path: A, code: 'meeting-inbox-kept-out' }]);
    });

    it('its note was deleted, and the entry changed meanwhile: it is left as it is now', async () => {
        const { w, s, before } = await claimedHalf({});
        w.notes.clear();
        const { ensureFolder } = w.claimPorts;
        w.claimPorts.ensureFolder = (f) => { w.journal.current.entries[before.plaudId] = { ...before, stage: 'released' }; return ensureFolder(f); };
        await looks(w, s, 2);
        expect(entries(w)[0]).toMatchObject({ plaudId: before.plaudId, stage: 'released' });
        expect(entries(w)).toHaveLength(1);
    });

    it('turned off while the claim is being saved: no note, and the claim is taken back', async () => {
        const w = world();
        let on = true;
        const { journal } = w.claimPorts;
        const r = await claimInboxRecording({ path: A, basename: 'r', extension: 'mp3', size: 3, mtime: T0 }, 'ef'.repeat(32), {
            ...w.claimPorts, still: () => on, journal: { get: journal.get, save: (j) => { on = false; return journal.save(j); } },
        });
        expect(r.ok).toBe(false);
        expect(w.notes.size).toBe(0);
        expect(entries(w)).toEqual([]);
    });

    it('its note was deleted: the claim is replaced and the complete file gets a note', async () => {
        const { w, s } = await claimedHalf({});
        w.notes.clear();
        await looks(w, s, 2);
        expect(entries(w)).toHaveLength(1);
        expect(isMeetingNote(w.notes.get(entries(w)[0].notePath)!)?.meetingId).toBe(entries(w)[0].meetingId);
    });
});

describe('meeting inbox: transcripts and refusals', () => {
    it('a transcript goes through the transcript import, and the same bytes twice is one import', async () => {
        const w = world();
        w.put('Meeting inbox/Sync.vtt', enc(VTT));
        w.put('Meeting inbox/Sync copy.vtt', enc(VTT));
        await looks(w, w.scanner(), 4);
        expect(w.transcripts).toHaveLength(1);
        expect(w.reads).toHaveLength(2);
    });

    it('says why a file cannot be used, once, and judges it again only when the file or the settings change', async () => {
        const w = world();
        w.put('Meeting inbox/Secret client.mp3', mp3('a'));
        w.put('Meeting inbox/not audio.mp3', enc('plain text'));
        w.put('Meeting inbox/voice.opus', enc('OggS'));
        w.put('Meeting inbox/bad #1.mp3', mp3('b'));
        w.put('Meeting inbox/linked.mp3', mp3('c'));
        w.put('Meeting inbox/readme.md', enc('# hi'));
        w.put('Meeting inbox/photo.jpg', enc('x'));
        w.links.set('Meeting inbox/linked.mp3', [{ path: '0 Inbox/mine.md' }]);
        const s = w.scanner();
        await looks(w, s, 3);
        expect(Object.fromEntries(s.refusals().map((r) => [r.path.split('/')[1], r.code]))).toEqual({
            'Secret client.mp3': 'meeting-inbox-kept-out', 'not audio.mp3': 'meeting-inbox-unreadable', 'voice.opus': 'meeting-inbox-unreadable',
            'bad #1.mp3': 'meeting-inbox-name', 'linked.mp3': 'meeting-inbox-in-use',
        });
        expect(w.refused).toHaveLength(1);
        expect(w.reads.some((p) => p.includes('Secret') || p.includes('linked') || p.includes('opus'))).toBe(false);
        expect(entries(w)).toEqual([]);
        const before = w.reads.length;
        expect(before).toBe(2);
        w.state.key = 'k2';
        await looks(w, s, 3);
        expect(w.reads.length).toBe(before + 2);
        expect(w.refused).toHaveLength(1);
    });

    it('a file too large for any lane is refused before it is read', async () => {
        const w = world();
        const s = new MeetingInboxScanner({ ...w.ports, listFiles: () => [{ path: A, basename: 'r', extension: 'mp3', size: 201 * 1024 * 1024, mtime: 1 }] });
        await looks(w, s, 2);
        expect(s.refusals()).toEqual([{ path: A, code: 'meeting-inbox-too-large' }]);
        expect(w.reads).toEqual([]);
    });

    it('a processed file moved within the folder is known, though its own note links to it', async () => {
        const w = world();
        w.put(A, mp3('one'));
        const s = w.scanner();
        await looks(w, s, 2);
        w.files.clear();
        w.put('Meeting inbox/done/r.mp3', mp3('one'));
        w.links.set('Meeting inbox/done/r.mp3', [{ path: 'Elsewhere/renamed.md', meetingId: entries(w)[0].meetingId }]);
        await looks(w, s, 2);
        expect(entries(w)).toHaveLength(1);
        expect(s.refusals()).toEqual([]);
    });

    it('a recording attached to another meeting the record knows is left to that note', async () => {
        const w = world();
        w.put(A, mp3('attached'));
        w.journal.current.entries.rec = entry({ plaudId: 'rec', notePath: '0 Inbox/plaud.md', audioPath: 'Recordings/p.mp3', audioSha256: 'other', stage: 'written' });
        w.links.set(A, [{ path: '0 Inbox/plaud.md' }]);
        const s = w.scanner();
        await looks(w, s, 2);
        expect(entries(w)).toHaveLength(1);
        expect(s.refusals()).toEqual([{ path: A, code: 'meeting-inbox-in-use' }]);
    });

    it('reads a bounded number per look, and files that cannot be read do not hold up the others', async () => {
        const w = world();
        for (let i = 0; i < INBOX_READS_PER_LOOK; i++) { const p = `Meeting inbox/old ${i}.mp3`; w.put(p, mp3(`old ${i}`), i + 1); w.state.readFails.add(p); }
        for (let i = 0; i < 5; i++) w.put(`Meeting inbox/new ${i}.mp3`, mp3(`new ${i}`), 1000 + i);
        const s = w.scanner();
        await looks(w, s, 2);
        expect(w.reads).toHaveLength(INBOX_READS_PER_LOOK);
        expect(entries(w)).toHaveLength(0);
        await looks(w, s, 1);
        expect(entries(w)).toHaveLength(5);
        expect(w.refused).toEqual([]);
        // Downloaded at last, with the same size and time.
        w.state.readFails.clear();
        await looks(w, s, 1);
        expect(entries(w)).toHaveLength(5);
        w.state.now += INBOX_RETRY_MS;
        await looks(w, s, 2);
        expect(entries(w)).toHaveLength(25);
    });

    it('an unexpected fault is told as a failed import, and the file is tried again', async () => {
        const w = world();
        w.put(A, mp3('one'));
        const { claimRecording } = w.ports;
        w.ports.claimRecording = () => Promise.reject(new Error('boom'));
        const s = w.scanner();
        await looks(w, s, 2);
        expect(w.refused).toEqual([[{ path: A, code: 'plaud-import-failed' }]]);
        w.ports.claimRecording = claimRecording;
        w.state.now += INBOX_RETRY_MS;
        await looks(w, s, 2);
        expect(entries(w)).toHaveLength(1);
        expect(s.refusals()).toEqual([]);
    });

    it('files that are listed but not there do not hold up the others', async () => {
        const w = world();
        for (let i = 0; i < INBOX_READS_PER_LOOK; i++) w.put(`Meeting inbox/cloud ${i}.mp3`, mp3(`c ${i}`), i + 1);
        w.put('Meeting inbox/new.mp3', mp3('new'), 1000);
        const read = w.ports.read;
        w.ports.read = (p) => (p.includes('cloud') ? Promise.resolve(ok(null)) : read(p));
        const s = w.scanner();
        await looks(w, s, 3);
        expect(entries(w).map((e) => e.audioPath)).toEqual(['Meeting inbox/new.mp3']);
        expect(w.refused).toEqual([]);
    });

    it('stops when it is turned off or the settings change while a file is being read', async () => {
        for (const key of [null, 'other']) {
            const w = world();
            w.put(A, mp3('one'));
            w.put('Meeting inbox/b.mp3', mp3('two'));
            const s = w.scanner();
            await looks(w, s, 1);
            w.state.onRead = () => { w.state.key = key; };
            await looks(w, s, 1);
            expect(entries(w)).toEqual([]);
            expect(w.notes.size).toBe(0);
            expect(w.reads).toHaveLength(1);
        }
        const t = world();
        t.put('Meeting inbox/Sync.vtt', enc(VTT));
        const s = t.scanner();
        await looks(t, s, 1);
        t.state.onRead = () => { t.state.key = 'other'; };
        await looks(t, s, 1);
        expect(t.reads).toHaveLength(1);
        expect(t.transcripts).toEqual([]);
    });
});

describe('meeting inbox: the record', () => {
    const inbox = { title: 'T', recorded: '2026-12-14', size: 3, mtime: 4 };
    const key = inboxKey('ab'.repeat(32));

    it('an older version that drops the field costs only the fast path: the key still says what the entry is', async () => {
        const e = entry({ plaudId: key, stage: 'importing', inbox });
        const read = decodeJournal({ v: 1, entries: { [key]: e } });
        expect(read.status === 'ok' && read.journal.entries[key].inbox).toEqual(inbox);
        const stripped = { ...e };
        delete stripped.inbox;
        const back = decodeJournal({ v: 1, entries: { [key]: stripped } });
        if (back.status !== 'ok') throw new Error('corrupt');
        // The Plaud record has never heard of it; it must not be dropped for that.
        const kept = reconcileImports(back.journal, { entries: {}, pending: {} }, new Date(T0));
        expect(kept.dropped).toEqual([]);
        const w = world();
        w.notes.set(e.notePath, inboxNoteText(inbox, e.meetingId, e.audioPath));
        w.journal.current = kept.journal;
        await settleInboxClaims(w.claimPorts);
        expect(entries(w)[0].stage).toBe('queued');
        // A malformed one is left out; the record stays readable.
        expect(decodeJournal({ v: 1, entries: { [key]: { ...e, inbox: { title: 1 } } } }).status).toBe('ok');
    });

    it('settles an interrupted claim from the vault', async () => {
        const w = world();
        const e = entry({ plaudId: key, stage: 'importing', inbox });
        const run = async (p: Partial<InboxRecordingPorts> = {}) => { w.journal.current = { v: 1, entries: { [key]: { ...e } } }; return settleInboxClaims({ ...w.claimPorts, ...p }); };
        await run();
        expect(entries(w)).toEqual([]);
        expect(await run({ readText: () => Promise.resolve(err('x')) })).toEqual(ok(0));
        expect(entries(w)[0].stage).toBe('importing');
        w.notes.set(e.notePath, '# someone else');
        await run();
        expect(entries(w)).toEqual([]);
        // What the queue saved while the note was read is kept.
        await run({ readText: (p) => { w.journal.current.entries.other = entry({ plaudId: 'other' }); return w.claimPorts.readText(p); } });
        expect(entries(w).map((x) => x.plaudId)).toEqual(['other']);
    });

    it('takes the claim back when the note cannot be created', async () => {
        const w = world();
        const r = await claimInboxRecording({ path: A, basename: 'r', extension: 'mp3', size: 3, mtime: T0 }, 'cd'.repeat(32), { ...w.claimPorts, createNote: () => Promise.resolve(err('plaud-import-failed')) });
        expect(r).toEqual({ ok: false, error: 'plaud-import-failed' });
        expect(entries(w)).toEqual([]);
    });

    it('names the note from what phones call a recording', () => {
        expect(recordingTitleAndDate('Recording_20261214_093000', T0)).toEqual({ title: 'Recording 093000', recorded: '2026-12-14' });
        expect(recordingTitleAndDate('2026-12-01 Budget', T0)).toEqual({ title: 'Budget', recorded: '2026-12-01' });
        expect(recordingTitleAndDate('GMT20241210-100000_Recording', T0)).toEqual({ title: 'Meeting', recorded: '2024-12-10' });
        expect(recordingTitleAndDate('New Recording 12', T0).recorded).toBe('2026-12-15');
        expect(isInboxKey(key)).toBe(true);
        expect(isInboxKey('abc123')).toBe(false);
    });
});

describe('meeting inbox: where the folder may be', () => {
    it('accepts a plain folder and refuses one that overlaps, is protected, kept out or not a folder', () => {
        const code = (over: Partial<AIOrganiserSettings>, keptOut = false): string => {
            const r = checkMeetingInbox({ ...DEFAULT_SETTINGS, ...over }, '.obsidian', () => keptOut);
            return r.ok ? r.value : r.error;
        };
        expect(code({})).toBe('Meeting inbox');
        expect(code({ sweepInboxFolders: ['0 Inbox'] })).toBe('Meeting inbox');
        expect(code({ sweepInboxFolders: ['0 Inbox'], plaudImportFolder: '0 Inbox', meetingInboxFolder: '0 Inbox/Recordings' })).toBe('0 Inbox/Recordings');
        expect(code({ sweepInboxFolders: ['0 Inbox'], meetingInboxFolder: '0 Inbox' })).toBe('meeting-inbox-overlaps');
        expect(code({ sweepInboxFolders: ['0 Inbox/Sub'], meetingInboxFolder: '0 Inbox' })).toBe('meeting-inbox-overlaps');
        const minutes = { sweepInboxFolders: ['0 Inbox'], minutesOutputFolder: '0 Inbox/Meetings' };
        for (const meetingInboxFolder of ['0 Inbox/Meetings', '0 Inbox/Meetings/x']) expect(code({ ...minutes, meetingInboxFolder })).toBe('meeting-inbox-overlaps');
        expect(code({ ...minutes, meetingInboxFolder: '0 Inbox/Recordings' })).toBe('0 Inbox/Recordings');
        expect(code({ sweepInboxFolders: ['Work/Inbox'], meetingInboxFolder: 'work' })).toBe('meeting-inbox-overlaps');
        expect(code({ meetingInboxFolder: 'AI-Organiser' })).toBe('meeting-inbox-overlaps');
        expect(code({ protectedFolders: ['Meeting inbox'] })).toBe('meeting-inbox-folder-protected');
        expect(code({ meetingInboxFolder: '' })).toBe('meeting-inbox-folder-invalid');
        expect(code({ meetingInboxFolder: '../x' })).toBe('meeting-inbox-folder-invalid');
        expect(code({}, true)).toBe('meeting-inbox-kept-out');
    });
});
