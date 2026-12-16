import { describe, it, expect } from 'vitest';
import { MeetingProcessingQueue, type QueuePorts } from '../src/services/meetingPipeline/processingQueue';
import { cloneJournal, emptyJournal, type JournalEntry, type ProcessingJournal } from '../src/services/meetingPipeline/processingJournal';
import { err, ok, type Result } from '../src/core/result';
import type { NoteContent } from '../src/services/meetingPipeline/meetingNoteFormat';

const CONTENT: NoteContent = { kind: 'voice', summary: 's', ideas: [], actions: [] };

const entry = (id: string, patch: Partial<JournalEntry> = {}): JournalEntry => ({
    plaudId: id, meetingId: `m-${id}`, kind: 'voice', kindSource: 'chosen', notePath: `${id}.md`, audioPath: `${id}.mp3`, audioSha256: 'h',
    stage: 'queued', attempts: 0, at: `2026-01-01T00:00:0${id.length}.000Z`, ...patch,
});

interface Harness { queue: MeetingProcessingQueue; journal: { current: ProcessingJournal }; calls: string[]; ports: QueuePorts }

function harness(entries: JournalEntry[], over: Partial<QueuePorts> = {}, failSaves = false): Harness {
    const journal = { current: emptyJournal() };
    for (const e of entries) journal.current.entries[e.plaudId] = e;
    const calls: string[] = [];
    const ports: QueuePorts = {
        journal: {
            get: () => cloneJournal(journal.current),
            save: (next): Promise<Result<void>> => { if (failSaves) return Promise.resolve(err('plaud-process-journal-corrupt')); journal.current = cloneJournal(next); return Promise.resolve(ok(undefined)); },
        },
        enabled: () => true,
        isLarge: () => Promise.resolve(false),
        transcribe: (e) => { calls.push(`transcribe:${e.plaudId}`); return Promise.resolve(ok({ entry: { ...e, stage: 'transcribed' as const, transcriptPath: 't.md', transcriptSha256: 'x' }, lines: [{ at: 0, text: 'hello' }] })); },
        transcriptAllowed: () => true,
        nameSpeakers: (lines) => Promise.resolve(lines),
        egressAllowed: () => Promise.resolve(ok(undefined)),
        generate: (e) => { calls.push(`generate:${e.plaudId}`); return Promise.resolve(ok(CONTENT)); },
        saveContent: () => Promise.resolve(ok('sha')),
        loadContent: () => Promise.resolve(ok(CONTENT)),
        readTranscript: () => Promise.resolve(ok([{ at: 0, text: 'hello' }])),
        write: (e) => { calls.push(`write:${e.plaudId}`); return Promise.resolve(ok({ ...e, stage: 'written' as const })); },
        now: () => new Date('2026-01-01T00:00:00.000Z'),
        onChange: () => undefined,
        log: () => undefined,
        ...over,
    };
    return { queue: new MeetingProcessingQueue(ports), journal, calls, ports };
}

describe('processing queue', () => {
    it('runs a queued entry through to written', async () => {
        const h = harness([entry('a')]);
        h.queue.pump();
        await h.queue.whenIdle();
        expect(h.calls).toEqual(['transcribe:a', 'generate:a', 'write:a']);
        expect(h.journal.current.entries.a.stage).toBe('written');
    });

    it('says so once more when the worker of a finished recording has ended', async () => {
        const seen: string[] = [];
        const h = harness([entry('a')], { onChange: () => { seen.push(`${h.journal.current.entries.a.stage} ${h.queue.isRunning('a')}`); } });
        h.queue.pump();
        await h.queue.whenIdle();
        await new Promise((r) => setTimeout(r, 0));
        expect(seen.at(-1)).toBe('written false');
    });

    it('a second large recording waits for the slot instead of being relaunched in a loop', async () => {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((r) => { release = r; });
        let transcribes = 0;
        let checks = 0;
        const h = harness([entry('a'), entry('bb')], {
            isLarge: () => { checks++; return Promise.resolve(true); },
            transcribe: async (e) => { transcribes++; await gate; return ok({ entry: { ...e, stage: 'transcribed' as const, transcriptPath: 't.md', transcriptSha256: 'x' }, lines: [{ at: 0, text: 'hi' }] }); },
        });
        h.queue.pump();
        await new Promise((r) => setTimeout(r, 30));
        // One worker holds the slot; the other was denied once and is parked, not polling.
        expect(transcribes).toBe(1);
        expect(checks).toBeLessThanOrEqual(2);
        release();
        await h.queue.whenIdle();
        h.queue.pump();
        await h.queue.whenIdle();
        expect(h.journal.current.entries.a.stage).toBe('written');
        expect(h.journal.current.entries.bb.stage).toBe('written');
    });

    it('a journal save that fails stops the work that depended on it and holds the queue', async () => {
        const h = harness([entry('a', { stage: 'transcribed', transcriptPath: 't.md', transcriptSha256: 'x' })], {}, true);
        h.queue.pump();
        await h.queue.whenIdle();
        expect(h.calls).not.toContain('generate:a');
        expect(h.queue.pausedCode).toBe('plaud-process-journal-corrupt');
    });

    it('a failed read of saved content keeps the generated checkpoint and does not regenerate', async () => {
        const h = harness([entry('a', { stage: 'generated', contentSha256: 'sha', transcriptPath: 't.md', transcriptSha256: 'x' })], {
            loadContent: () => Promise.resolve(err('plaud-process-generate-failed')),
        });
        h.queue.pump();
        await h.queue.whenIdle();
        const e = h.journal.current.entries.a;
        expect(e.stage).toBe('failed');
        expect(e.failedStage).toBe('generated');
        expect(e.contentSha256).toBe('sha');
        expect(h.calls).not.toContain('generate:a');
    });

    it('confirmed missing content is regenerated', async () => {
        const h = harness([entry('a', { stage: 'generated', contentSha256: 'sha', transcriptPath: 't.md', transcriptSha256: 'x' })], {
            loadContent: () => Promise.resolve(ok(null)),
        });
        h.queue.pump();
        await h.queue.whenIdle();
        // The rewind to `transcribed` is picked up by the next pump.
        await new Promise((r) => setTimeout(r, 20));
        await h.queue.whenIdle();
        expect(h.calls).toContain('generate:a');
    });

    it('a failure is recorded against the newest durable entry, keeping what an inner step saved', async () => {
        const h = harness([entry('a')], {
            transcribe: (e) => {
                // The transcription step saved its own checkpoint (an intent) and then failed.
                h.journal.current.entries.a = { ...e, stage: 'transcribing', transcriptIntent: { path: 'p.md', opId: 'op' } };
                return Promise.resolve(err('plaud-process-transcribe-failed'));
            },
        });
        h.queue.pump();
        await h.queue.whenIdle();
        const stored = h.journal.current.entries.a;
        expect(stored.stage).toBe('failed');
        expect(stored.transcriptIntent).toEqual({ path: 'p.md', opId: 'op' });
    });

    it('a release is final: a late save from work in flight does not undo it', async () => {
        let go: () => void = () => undefined;
        const wait = new Promise<void>((r) => { go = r; });
        const h = harness([entry('a')], {
            transcribe: async (e) => { await wait; return ok({ entry: { ...e, stage: 'transcribed' as const, transcriptPath: 't.md', transcriptSha256: 'x' }, lines: [{ at: 0, text: 'hi' }] }); },
        });
        h.queue.pump();
        await new Promise((r) => setTimeout(r, 10));
        h.journal.current.entries.a = { ...h.journal.current.entries.a, stage: 'released' };
        go();
        await h.queue.whenIdle();
        expect(h.journal.current.entries.a.stage).toBe('released');
    });
});

describe('restart transcription', () => {
    const split = { v: 1 as const, opId: 'o', audioSha256: 'h', durationSec: 9000, partCount: 3, partSec: 3300, overlapSec: 60, snapshot: { recipient: { provider: 'azure-speech', host: 'h', deployment: '' }, model: 'default' as const, locale: null, maxSpeakers: 4, timestamps: 'segment' as const, phrasesSha256: null }, done: { '0': { sha256: 's', model: 'default' as const } } };
    it('drops the plan and the intent, resets attempts, and runs the entry again from the start', async () => {
        const h = harness([entry('a', { stage: 'failed', failedStage: 'transcribing', code: 'plaud-process-consent-stale', attempts: 3, split, transcriptIntent: { path: 'T.md', opId: 'o' } })]);
        expect((await h.queue.restartTranscription('a')).ok).toBe(true);
        await h.queue.whenIdle();
        expect(h.calls[0]).toBe('transcribe:a');
        expect(h.journal.current.entries.a.split).toBeUndefined();
        expect(h.journal.current.entries.a.attempts).toBe(0);
    });
    it('refuses an entry whose transcript is already on record', async () => {
        const h = harness([entry('a', { stage: 'failed', transcriptPath: 't.md', transcriptSha256: 'x', split })]);
        expect((await h.queue.restartTranscription('a')).ok).toBe(false);
    });
});

describe('restart discards kept parts', () => {
    it('removes the part sidecars before clearing the plan', async () => {
        const discarded: string[] = [];
        const split = { v: 1 as const, opId: 'o', audioSha256: 'h', durationSec: 9000, partCount: 3, partSec: 3300, overlapSec: 60, snapshot: { recipient: { provider: 'azure-speech', host: 'h', deployment: '' }, model: 'default' as const, locale: null, maxSpeakers: 4, timestamps: 'word' as const, phrasesSha256: null }, done: {} };
        const h = harness([entry('a', { stage: 'failed', failedStage: 'transcribing', split })], { discardParts: (e) => { discarded.push(e.plaudId); return Promise.resolve(); } });
        await h.queue.restartTranscription('a');
        expect(discarded).toEqual(['a']);
    });
});
