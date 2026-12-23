import { describe, it, expect } from 'vitest';
import { err, ok, type Result } from '../src/core/result';
import { planSplit, diarizedLimit, exceedsLimit, minBytesForLimit, SPLIT_OVERLAP_SEC } from '../src/services/azure/speechLimits';
import { decodeJournal, type JournalEntry, type SplitRecord } from '../src/services/meetingPipeline/processingJournal';
import { newSplitRecord, transcribeInParts, type LongPorts, type PartResult } from '../src/services/meetingPipeline/longRecording';
import { transcribeRecording, type LongRecordingPorts, type TranscribePorts } from '../src/services/meetingPipeline/transcribeRecording';
import { parseTranscriptFile, renderTranscriptFile } from '../src/services/meetingPipeline/transcriptFile';
import type { SplitSource } from '../src/services/audioSplitService';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const SNAP: SplitRecord['snapshot'] = { recipient: { provider: 'azure-speech', host: 'r.cognitiveservices.azure.com', deployment: '' }, model: 'default', locale: null, maxSpeakers: 4, timestamps: 'segment', phrasesSha256: null };
/** A plan as it was stored before the limit was raised: 50-minute parts, 60 s overlap. It is finished as it was planned. */
const oldPlan = (durationSec: number) => planSplit(durationSec, { maxSec: 3 * 3600, maxBytes: 200 * 1024 * 1024 }, 50 * 60, 60);
const baseEntry = (over: Partial<JournalEntry> = {}): JournalEntry => ({
    plaudId: 'p1', meetingId: ID, kind: 'meeting', kindSource: 'guessed', notePath: 'Inbox/m.md', audioPath: 'a.mp3', audioSha256: 'x', stage: 'transcribing', attempts: 0, at: '2026-01-01T00:00:00.000Z', ...over,
});

describe('planSplit', () => {
    const lim = diarizedLimit('default');
    it('one part when the recording fits', () => {
        expect(planSplit(1800, lim).partCount).toBe(1);
    });
    it('even parts, each overlapping the next, covering the whole recording', () => {
        for (const dur of [18_000, 19_000, 21_600, 40_000]) {
            const p = planSplit(dur, lim);
            expect(p.partSec).toBeLessThanOrEqual(lim.maxSec - 300);
            expect(p.startsSec[0]).toBe(0);
            expect(p.startsSec[p.partCount - 1] + p.partSec).toBeGreaterThanOrEqual(dur);
            for (let i = 1; i < p.partCount; i++) expect(p.startsSec[i - 1] + p.partSec - p.startsSec[i]).toBe(SPLIT_OVERLAP_SEC);
            // no part is a sliver
            expect(dur - p.startsSec[p.partCount - 1]).toBeGreaterThan(p.partSec / 2);
        }
    });
    it('both models have the documented 5 hours', () => {
        expect([lim.maxSec, diarizedLimit('mai-transcribe').maxSec]).toEqual([18_000, 18_000]);
    });
    it('the headroom applies only where splitting exists', () => {
        expect(exceedsLimit(17_800, lim, true)).toBe(true);
        expect(exceedsLimit(17_800, lim, false)).toBe(false);
        expect(exceedsLimit(18_100, lim, false)).toBe(true);
        expect(minBytesForLimit(lim)).toBe(18_000_000);
    });
});

describe('journal split record', () => {
    const rec = newSplitRecord('op', 'x', 14400, oldPlan(14400), SNAP);
    it('round-trips', () => {
        const j = decodeJournal({ v: 1, entries: { p1: baseEntry({ split: { ...rec, done: { '0': { sha256: 'h', model: 'default' } } } }) } });
        expect(j.status).toBe('ok');
        if (j.status === 'ok') expect(j.journal.entries.p1.split?.done['0'].sha256).toBe('h');
    });
    it('keeps that its parts go one at a time, over a restart', () => {
        const j = decodeJournal({ v: 1, entries: { p1: baseEntry({ split: { ...rec, oneAtATime: true } }) } });
        expect(j.status === 'ok' && j.journal.entries.p1.split?.oneAtATime).toBe(true);
        const plain = decodeJournal({ v: 1, entries: { p1: baseEntry({ split: rec }) } });
        expect(plain.status === 'ok' && plain.journal.entries.p1.split).toEqual(rec);
    });
    it('anything off is corrupt, never repaired', () => {
        const bad = (s: unknown): string => decodeJournal({ v: 1, entries: { p1: { ...baseEntry(), split: s } } }).status;
        expect(bad({ ...rec, partCount: 0 })).toBe('corrupt');
        expect(bad({ ...rec, oneAtATime: 'yes' })).toBe('corrupt');
        expect(bad({ ...rec, done: { '9': { sha256: 'h', model: 'default' } } })).toBe('corrupt');
        expect(bad({ ...rec, snapshot: { ...SNAP, model: 'gpt' } })).toBe('corrupt');
        expect(bad('x')).toBe('corrupt');
    });
});

function harness(over: Partial<LongPorts> = {}, entryIn?: JournalEntry) {
    const plan = oldPlan(14400);
    const entry = entryIn ?? baseEntry({ split: newSplitRecord('op', 'x', 14400, plan, SNAP) });
    const saved: JournalEntry[] = [];
    const store = new Map<string, PartResult>();
    const log: string[] = [];
    let disposed = 0;
    let inflight = 0; let maxInflight = 0;
    const src: SplitSource = { dir: 'd', compressedPath: 'c', durationSec: 14400 };
    const part = (i: number): PartResult => ({ segments: [{ startMs: 0, endMs: 5000, speaker: 'Speaker 1', text: `part ${i} hello world again today` }], model: 'default' });
    const ports: LongPorts = {
        prepare: async () => { log.push('prepare'); return ok(src); },
        dispose: () => { disposed++; },
        cut: async (_s, i) => ok(new Uint8Array([i])),
        beforePart: async () => ok(undefined),
        transcribePart: async (b, i) => { inflight++; maxInflight = Math.max(maxInflight, inflight); await Promise.resolve(); await Promise.resolve(); inflight--; log.push(`t${i}`); return ok(part(b[0])); },
        loadPart: async (_e, i, sha) => ok(store.get(`${i}:${sha}`) ?? null),
        savePart: async (_e, i, p) => { store.set(`${i}:s${i}`, p); return ok(`s${i}`); },
        saveEntry: async (e) => { saved.push(e); return ok(undefined); },
        ...over,
    };
    return { ports, entry, saved, store, log, plan, stats: () => ({ disposed, maxInflight }) };
}

describe('transcribeInParts', () => {
    it('runs every part, two at a time, records each, disposes once, and stitches', async () => {
        const h = harness();
        const r = await transcribeInParts(h.entry, h.ports, new AbortController().signal);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(h.log.filter((l) => l.startsWith('t')).sort()).toEqual(Array.from({ length: h.plan.partCount }, (_, i) => `t${i}`));
        expect(h.stats().maxInflight).toBeLessThanOrEqual(2);
        expect(h.stats().disposed).toBe(1);
        expect(Object.keys(r.value.entry.split!.done)).toHaveLength(h.plan.partCount);
        expect(r.value.meta.parts).toBe(h.plan.partCount);
        // every journal save kept all earlier parts
        for (let i = 1; i < h.saved.length; i++) expect(Object.keys(h.saved[i].split!.done).length).toBeGreaterThanOrEqual(Object.keys(h.saved[i - 1].split!.done).length);
    });

    it('a retry after a failed part transcribes only the parts that did not finish', async () => {
        const h = harness({ transcribePart: async (b, i) => (i === 2 ? err('plaud-process-transcribe-failed') : ok({ segments: [{ startMs: 0, endMs: 5000, speaker: 'Speaker 1', text: `part ${b[0]} words words words words` }], model: 'default' as const })) });
        const first = await transcribeInParts(h.entry, h.ports, new AbortController().signal);
        expect(first.ok).toBe(false);
        expect(h.stats().disposed).toBe(1);
        const lastSaved = h.saved[h.saved.length - 1];
        expect(lastSaved.split!.done['2']).toBeUndefined();
        const calls: number[] = [];
        const h2 = harness({
            loadPart: h.ports.loadPart,
            transcribePart: async (b, i) => { calls.push(i); return ok({ segments: [{ startMs: 0, endMs: 5000, speaker: 'Speaker 1', text: `part ${b[0]} words words words words` }], model: 'default' as const }); },
        }, lastSaved);
        // the first harness's store is the durable one
        (h2.ports as { loadPart: LongPorts['loadPart'] }).loadPart = h.ports.loadPart;
        const second = await transcribeInParts(lastSaved, h2.ports, new AbortController().signal);
        expect(second.ok).toBe(true);
        const finished = Object.keys(lastSaved.split!.done).map(Number);
        expect(calls.sort()).toEqual(Array.from({ length: h.plan.partCount }, (_, i) => i).filter((i) => !finished.includes(i)));
    });

    it('a stored part that no longer hashes is transcribed again', async () => {
        const h = harness();
        const rec = h.entry.split!;
        const e = { ...h.entry, split: { ...rec, done: { '0': { sha256: 'gone', model: 'default' as const } } } };
        const r = await transcribeInParts(e, h.ports, new AbortController().signal);
        expect(r.ok).toBe(true);
        expect(h.log).toContain('t0');
    });

    it('a storage fault while reading a kept part is an error, not a silent re-transcription', async () => {
        const h = harness({ loadPart: async () => err('plaud-process-split-storage') });
        const e = { ...h.entry, split: { ...h.entry.split!, done: { '0': { sha256: 's0', model: 'default' as const } } } };
        const r = await transcribeInParts(e, h.ports, new AbortController().signal);
        expect(r).toEqual(err('plaud-process-split-storage'));
        expect(h.log).not.toContain('prepare');
    });

    it('cancellation stops the rest, awaits the running part, disposes, and reports cancelled', async () => {
        const ac = new AbortController();
        const h = harness({ transcribePart: async (b) => { ac.abort(); return ok({ segments: [{ startMs: 0, endMs: 1, text: `p${b[0]}` }], model: 'default' as const }); } });
        const r = await transcribeInParts(h.entry, h.ports, ac.signal);
        expect(r).toEqual(err('plaud-cancelled'));
        expect(h.stats().disposed).toBe(1);
        expect(h.log.filter((l) => l.startsWith('t')).length).toBeLessThanOrEqual(0 + 2);
    });

    it('a consent change before a part sends nothing more and says so', async () => {
        let n = 0;
        const h = harness({ beforePart: async () => (n++ >= 1 ? err('plaud-process-consent-stale') : ok(undefined)) });
        const r = await transcribeInParts(h.entry, h.ports, new AbortController().signal);
        expect(r).toEqual(err('plaud-process-consent-stale'));
        expect(h.stats().disposed).toBe(1);
    });

    it('a failed journal save fails the run rather than losing a part', async () => {
        const h = harness({ saveEntry: async () => err('plaud-process-note-changed') });
        const r = await transcribeInParts(h.entry, h.ports, new AbortController().signal);
        expect(r.ok).toBe(false);
    });
});

describe('transcribeRecording admission', () => {
    const bytes = new Uint8Array(20_000_000);
    function ports(longOver: Partial<LongRecordingPorts> = {}, withLong = true): { p: TranscribePorts; calls: string[]; saved: JournalEntry[] } {
        const calls: string[] = [];
        const saved: JournalEntry[] = [];
        const long: LongRecordingPorts = {
            model: () => 'default',
            probeDuration: async () => ok(21_000),
            canSplit: async () => ok(undefined),
            makeSnapshot: async () => SNAP,
            snapshotAllowed: async () => ok(undefined),
            discardParts: async () => { calls.push('discard'); },
            prepare: async () => ok({ dir: 'd', compressedPath: 'c', durationSec: 14000 }),
            dispose: () => undefined,
            cut: async (_s, i) => ok(new Uint8Array([i])),
            beforePart: async () => ok(undefined),
            transcribePart: async (b) => ok({ segments: [{ startMs: 0, endMs: 5000, speaker: 'Speaker 1', text: `seg ${b[0]} alpha beta gamma delta` }], model: 'default' as const }),
            loadPart: async () => ok(null),
            savePart: async (_e, i) => ok(`s${i}`),
            saveEntry: async () => ok(undefined),
            ...longOver,
        };
        const p: TranscribePorts = {
            ...(withLong ? { long } : {}),
            notePathAllowed: () => true,
            readAudio: async () => ok(bytes),
            sha256: async () => 'x',
            hasDiarizer: async () => true,
            canChunk: () => true,
            transcribe: async () => { calls.push('whole'); return ok({ lines: [{ at: 0, text: 'whole recording' }] }); },
            egressAllowed: async () => ok(undefined),
            uuid: () => 'op',
            transcriptPath: async () => ok('T.md'),
            createTranscript: async () => ok(undefined),
            readTranscript: async () => ok(null),
            saveEntry: async (e) => { saved.push(e); return ok(undefined); },
            now: () => new Date('2026-01-01T00:00:00Z'),
        };
        return { p, calls, saved };
    }
    const run = (p: TranscribePorts, e = baseEntry({ stage: 'queued' })): Promise<Result<unknown>> => transcribeRecording(e, p, new AbortController().signal);

    it('a recording within the limit goes whole, with no split record', async () => {
        const h = ports({ probeDuration: async () => ok(3000) });
        const r = await run(h.p);
        expect(r.ok).toBe(true);
        expect(h.calls).toContain('whole');
        expect(h.saved.every((e) => !e.split)).toBe(true);
    });
    it('off path is byte-identical: no long ports, same whole call', async () => {
        const h = ports({}, false);
        expect((await run(h.p)).ok).toBe(true);
        expect(h.calls).toEqual(['whole']);
    });
    it('a long recording is split, journaled before any part, and the split record is gone at commit', async () => {
        const h = ports();
        const r = await run(h.p);
        expect(r.ok).toBe(true);
        expect(h.calls).not.toContain('whole');
        expect(h.saved[0].split).toBeTruthy();
        expect(h.saved[h.saved.length - 1].split).toBeUndefined();
        expect(h.calls).toContain('discard');
    });
    it('without a splitter it says what to do, by cause', async () => {
        expect(await run(ports({ canSplit: async () => err('split-mobile') }).p)).toEqual(err('plaud-process-audio-too-long-mobile'));
        expect(await run(ports({ canSplit: async () => err('split-no-ffmpeg') }).p)).toEqual(err('plaud-process-audio-too-long-no-ffmpeg'));
    });
    it('past the maximum it is refused', async () => {
        expect(await run(ports({ probeDuration: async () => ok(7 * 3600) }).p)).toEqual(err('plaud-process-audio-too-long'));
    });
    it('a probe that fails leaves the recording to be tried whole', async () => {
        const h = ports({ probeDuration: async () => err('probe-failed') });
        expect((await run(h.p)).ok).toBe(true);
        expect(h.calls).toContain('whole');
    });
    it('a resume with a stored split uses it and checks its consent, never the whole route', async () => {
        const plan = oldPlan(14000);
        const e = baseEntry({ stage: 'failed', split: newSplitRecord('op0', 'x', 14000, plan, SNAP) });
        const h = ports({ snapshotAllowed: async () => err('plaud-process-consent-stale') });
        expect(await run(h.p, e)).toEqual(err('plaud-process-consent-stale'));
        expect(h.calls).not.toContain('whole');
    });
});

describe('transcript meta', () => {
    it('a split transcript says so and still parses; an ordinary one is unchanged', () => {
        const lines = [{ at: 1, speaker: 'Speaker 1', text: 'hi' }];
        const plain = renderTranscriptFile(ID, 'op', lines);
        expect(plain).toBe(`---\naio-transcript-of: ${ID}\naio-transcript-op: op\n---\n\n[00:01] **Speaker 1:** hi\n`);
        const text = renderTranscriptFile(ID, 'op', lines, { parts: 3, stitch: 'Speakers linked across 3 parts: all confirmed.', counts: 'matched=4 uncertain=0 absent=0 unresolved=0 fallback=0' });
        expect(text).toContain('aio-transcript-parts: 3');
        expect(text).toContain('aio-transcript-stitch-counts: "matched=4');
        expect(parseTranscriptFile(text)?.lines).toEqual(lines);
    });
});

describe('audit fixes', () => {
    it('a limit-length recording is too long when no splitter exists (the service takes shorter audio only)', () => {
        expect(exceedsLimit(18_000, diarizedLimit('default'), false)).toBe(true);
    });
    it('a plan that does not cover the recording is corrupt', () => {
        const rec = newSplitRecord('op', 'x', 14000, planSplit(14000, diarizedLimit('default')), SNAP);
        expect(decodeJournal({ v: 1, entries: { p1: { ...baseEntry(), split: { ...rec, partSec: 1 } } } }).status).toBe('corrupt');
    });
    it('cancellation before stitching cached parts is honoured', async () => {
        const h = harness();
        const done: SplitRecord['done'] = {};
        for (let i = 0; i < h.plan.partCount; i++) done[String(i)] = { sha256: `s${i}`, model: 'default' };
        const e = { ...h.entry, split: { ...h.entry.split!, done } };
        const ports = { ...h.ports, loadPart: async () => ok({ segments: [{ startMs: 0, endMs: 1, text: 'a' }], model: 'default' as const }) };
        const ac = new AbortController(); ac.abort();
        expect(await transcribeInParts(e, ports, ac.signal)).toEqual(err('plaud-cancelled'));
    });
    it('a port that rejects fails the run as a Result and still disposes once', async () => {
        const h = harness({ savePart: async () => { throw new Error('disk'); } });
        const r = await transcribeInParts(h.entry, h.ports, new AbortController().signal);
        expect(r.ok).toBe(false);
        expect(h.stats().disposed).toBe(1);
    });
});
