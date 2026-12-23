/**
 * A call of up to five hours goes to Azure whole (so one person keeps one speaker number), and what is over that is cut into as few
 * parts as possible. Synthetic recordings only.
 */
import { describe, it, expect } from 'vitest';
import { err, ok, type Result } from '../src/core/result';
import { planSplit, diarizedLimit, exceedsLimit } from '../src/services/azure/speechLimits';
import type { JournalEntry, SplitRecord } from '../src/services/meetingPipeline/processingJournal';
import type { PartResult } from '../src/services/meetingPipeline/longRecording';
import { transcribeRecording, isAudioTooLong, isSpeechTimeout, type LongRecordingPorts, type Route, type TranscribePorts } from '../src/services/meetingPipeline/transcribeRecording';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const SNAP: SplitRecord['snapshot'] = { recipient: { provider: 'azure-speech', host: 'r.cognitiveservices.azure.com', deployment: '' }, model: 'default', locale: null, maxSpeakers: 4, timestamps: 'word', phrasesSha256: null };
const entry = (): JournalEntry => ({
    plaudId: 'p1', meetingId: ID, kind: 'meeting', kindSource: 'guessed', notePath: 'Inbox/m.md', audioPath: 'a.mp3', audioSha256: 'x', stage: 'queued', attempts: 0, at: '2026-01-01T00:00:00.000Z',
});

interface Harness { p: TranscribePorts; routes: Array<Route | 'part'>; saved: JournalEntry[]; files: string[] }
function harness(durationSec: number, over: { whole?: () => Promise<Result<never>>; long?: Partial<LongRecordingPorts>; withLong?: boolean; egress?: (r: Route) => Result<void> } = {}): Harness {
    const routes: Array<Route | 'part'> = [];
    const saved: JournalEntry[] = [];
    const files: string[] = [];
    const bytes = new Uint8Array(20_000_000);
    const long: LongRecordingPorts = {
        model: () => 'default',
        probeDuration: async () => ok(durationSec),
        canSplit: async () => ok(undefined),
        makeSnapshot: async () => SNAP,
        snapshotAllowed: async () => ok(undefined),
        discardParts: async () => undefined,
        prepare: async () => ok({ dir: 'd', compressedPath: 'c', durationSec }),
        dispose: () => undefined,
        cut: async (_s, i) => ok(new Uint8Array([i])),
        beforePart: async () => ok(undefined),
        transcribePart: async (b) => { routes.push('part'); return ok({ segments: [{ startMs: 0, endMs: 5000, speaker: 'Speaker 1', text: `part ${b[0]} alpha beta gamma delta` }], model: 'default' as const }); },
        loadPart: async () => ok(null),
        savePart: async (_e, i) => ok(`s${i}`),
        saveEntry: async (e) => { saved.push(e); return ok(undefined); },
        ...over.long,
    };
    const p: TranscribePorts = {
        ...(over.withLong === false ? {} : { long }),
        notePathAllowed: () => true,
        readAudio: async () => ok(bytes),
        sha256: async () => 'x',
        hasDiarizer: async () => true,
        canChunk: () => true,
        transcribe: async (route) => { routes.push(route); return over.whole ? over.whole() : ok({ lines: [{ at: 0, text: 'the whole recording' }] }); },
        egressAllowed: async (route) => (over.egress ? over.egress(route) : ok(undefined)),
        uuid: () => 'op',
        transcriptPath: async () => ok('T.md'),
        createTranscript: async (_path, content) => { files.push(content); return ok(undefined); },
        readTranscript: async () => ok(null),
        saveEntry: async (e) => { saved.push(e); return ok(undefined); },
        now: () => new Date('2026-01-01T00:00:00Z'),
    };
    return { p, routes, saved, files };
}
const run = (h: Harness, e = entry()) => transcribeRecording(e, h.p, new AbortController().signal);
const tooLong = async (): Promise<Result<never>> => err('plaud-process-audio-too-long');
const HOURS_4_50 = 4 * 3600 + 50 * 60;

describe('a call of almost five hours', () => {
    it('is planned as one request', async () => {
        expect(exceedsLimit(HOURS_4_50, diarizedLimit('default'), true)).toBe(false);
        expect(planSplit(HOURS_4_50, diarizedLimit('default')).partCount).toBe(1);
        const h = harness(HOURS_4_50);
        expect((await run(h)).ok).toBe(true);
        expect(h.routes).toEqual(['diarized']);
        expect(h.saved.some((e) => e.split)).toBe(false);
    });
    it('over the limit, as few parts as possible with ten minutes of overlap', () => {
        const plan = planSplit(6 * 3600, diarizedLimit('default'));
        expect([plan.partCount, plan.overlapSec]).toEqual([2, 600]);
    });
    it('a recording under the old limit is written exactly as before', async () => {
        const before = harness(2 * 3600, { withLong: false });
        const now = harness(2 * 3600);
        await run(before);
        await run(now);
        expect(now.routes).toEqual(['diarized']);
        expect(now.files).toEqual(before.files);
        expect(now.saved).toEqual(before.saved);
    });
});

describe('Azure refuses a whole recording for its length', () => {
    it('cuts it into parts by itself, journaled before any part', async () => {
        const h = harness(HOURS_4_50, { whole: tooLong });
        const r = await run(h);
        expect(r.ok).toBe(true);
        expect(h.routes[0]).toBe('diarized');
        expect(h.routes.filter((x) => x === 'part')).toHaveLength(3);
        const plan = h.saved.find((e) => e.split)!.split!;
        expect(plan.partSec).toBeLessThanOrEqual(2 * 3600);
        expect(plan.overlapSec).toBe(600);
        expect(h.saved[h.saved.length - 1].split).toBeUndefined();
    });
    it('a shorter refused recording becomes two parts', async () => {
        const h = harness(3 * 3600 + 600, { whole: tooLong });
        expect((await run(h)).ok).toBe(true);
        expect(h.routes.filter((x) => x === 'part')).toHaveLength(2);
    });
    it('asks the consent for parts, and sends none without it', async () => {
        const h = harness(HOURS_4_50, { whole: tooLong, egress: (route) => (route === 'diarized-split' ? err('plaud-process-consent-stale') : ok(undefined)) });
        expect(await run(h)).toEqual(err('plaud-process-consent-stale'));
        expect(h.routes).toEqual(['diarized']);
    });
    it('without a splitter says what to do, by cause', async () => {
        const h = harness(HOURS_4_50, { whole: tooLong, long: { canSplit: async () => err('split-mobile') } });
        expect(await run(h)).toEqual(err('plaud-process-audio-too-long-mobile'));
    });
    it('a recording too short to cut keeps the provider answer', async () => {
        const h = harness(900, { whole: tooLong });
        expect(await run(h)).toEqual(err('plaud-process-audio-too-long'));
        expect(h.routes).toEqual(['diarized']);
    });
    it('any other error is not a reason to cut', async () => {
        const h = harness(HOURS_4_50, { whole: async (): Promise<Result<never>> => err('http-500: boom') });
        expect(await run(h)).toEqual(err('http-500: boom'));
        expect(h.routes).toEqual(['diarized']);
    });
    it('reads the length refusal from the service error', () => {
        expect(isAudioTooLong('http-400: {"code":"InvalidRequest","innerError":{"code":"AudioLengthLimitExceeded"}}')).toBe(true);
        expect(isAudioTooLong('http-413: ')).toBe(true);
        expect(isAudioTooLong('http-422: {"message":"The audio is too long to process."}')).toBe(true);
        expect(isAudioTooLong('http-400: {"message":"Audio duration exceeds the maximum."}')).toBe(true);
        expect(isAudioTooLong('http-422: {"code":"InvalidAudioFormat","message":"The audio could not be decoded."}')).toBe(false);
        expect(isAudioTooLong('http-400: {"message":"Invalid locale."}')).toBe(false);
    });
});

describe('the speech service takes too long over a whole recording', () => {
    const tookTooLong = async (): Promise<Result<never>> => err('plaud-process-transcribe-timeout');
    it.each([2 * 3600 + 1, 4 * 3600 + 49 * 60, HOURS_4_50])('of %s seconds: cut in two in the same run, never sent whole again', async (sec) => {
        const h = harness(sec, { whole: tookTooLong });
        expect((await run(h)).ok).toBe(true);
        expect(h.routes).toEqual(['diarized', 'part', 'part']);
        const plan = h.saved.find((e) => e.split)!.split!;
        expect([plan.partCount, plan.overlapSec]).toEqual([2, 600]);
        expect(2 * plan.partSec - plan.overlapSec).toBeGreaterThanOrEqual(sec);
        expect(plan.snapshot).toEqual(SNAP);
        expect(plan.oneAtATime).toBe(true);
        expect(h.files[0]).toContain('aio-transcript-parts: 2');
    });
    it.each([900, 2 * 3600])('a recording of %s seconds keeps its retries', async (sec) => {
        const h = harness(sec, { whole: tookTooLong });
        expect(await run(h)).toEqual(err('plaud-process-transcribe-timeout'));
        expect(h.routes).toEqual(['diarized']);
        expect(h.saved.some((e) => e.split)).toBe(false);
    });
    it.each<[string, Partial<LongRecordingPorts>]>([
        ['FFmpeg is missing', { canSplit: async () => err('split-no-ffmpeg') }],
        ['the length is unknown', { probeDuration: async () => err('probe-failed') }],
    ])('says that it took too long when it cannot be cut because %s', async (_why, long) => {
        const h = harness(HOURS_4_50, { whole: tookTooLong, long });
        expect(await run(h)).toEqual(err('plaud-process-transcribe-timeout'));
        expect(h.routes).toEqual(['diarized']);
    });
    it('asks the consent for parts, and sends none without it', async () => {
        const h = harness(HOURS_4_50, { whole: tookTooLong, egress: (route) => (route === 'diarized-split' ? err('plaud-process-consent-stale') : ok(undefined)) });
        expect(await run(h)).toEqual(err('plaud-process-consent-stale'));
        expect(h.routes).toEqual(['diarized']);
    });
    it('plans the halves with the request the whole was sent with, and cuts nothing when that changed meanwhile', async () => {
        let model: 'default' | 'mai-transcribe' = 'default';
        const long: Partial<LongRecordingPorts> = {
            model: () => model,
            makeSnapshot: async () => ({ ...SNAP, model }),
            snapshotAllowed: async (s) => (s.model === model ? ok(undefined) : err('plaud-process-split-settings-changed')),
        };
        const changed = harness(HOURS_4_50, { whole: async () => { model = 'mai-transcribe'; return tookTooLong(); }, long });
        expect(await run(changed)).toEqual(err('plaud-process-transcribe-timeout'));
        expect(changed.routes).toEqual(['diarized']);
        expect(changed.saved.some((e) => e.split)).toBe(false);
    });
    it('a half that takes too long is tried again alone: no new cut, and the finished half is kept', async () => {
        const store = new Map<number, PartResult>();
        let slow = true;
        const h = harness(HOURS_4_50, { whole: tookTooLong, long: {
            transcribePart: async (_b, i) => { h.routes.push('part'); return i === 1 && slow ? err('plaud-process-transcribe-timeout') : ok({ segments: [{ startMs: 0, endMs: 5000, speaker: 'Speaker 1', text: 'alpha beta gamma delta' }], model: 'default' }); },
            savePart: async (_e, i, part) => { store.set(i, part); return ok(`s${i}`); },
            loadPart: async (_e, i) => { const part = store.get(i); return ok(part ?? null); },
        } });
        expect(await run(h)).toEqual(err('plaud-process-transcribe-timeout'));
        const left = h.saved[h.saved.length - 1];
        expect(Object.keys(left.split!.done)).toEqual(['0']);
        h.routes.length = 0;
        slow = false;
        expect((await run(h, left)).ok).toBe(true);
        expect(h.routes).toEqual(['part']);
    });
    it('sends the halves one after the other; parts cut for their length go two at a time as before', async () => {
        const most = async (whole: () => Promise<Result<never>>): Promise<number> => {
            let now = 0, max = 0;
            const h = harness(HOURS_4_50, { whole, long: { transcribePart: async () => { max = Math.max(max, ++now); await new Promise((r) => setTimeout(r, 5)); now--; return ok({ segments: [{ startMs: 0, endMs: 5000, speaker: 'Speaker 1', text: 'alpha beta gamma delta' }], model: 'default' }); } } });
            expect((await run(h)).ok).toBe(true);
            return max;
        };
        expect(await most(tookTooLong)).toBe(1);
        expect(await most(tooLong)).toBe(2);
    });
    it('is read from a 408, a 504 or our own limit, and from nothing else', () => {
        for (const e of ['http-408: {"error":{"code":"Timeout"}}', 'http-504: ', 'http-504', 'timeout']) expect(isSpeechTimeout(e)).toBe(true);
        for (const e of ['http-401: ', 'http-429: timeout', 'http-500: ', 'http-503: timeout', 'network: net::ERR_TIMED_OUT', 'aborted', 'http-422: AudioLengthLimitExceeded']) expect(isSpeechTimeout(e)).toBe(false);
    });
});

describe('a half-finished plan from before the limit was raised', () => {
    it('finishes as it was planned, although the recording would now go whole', async () => {
        const old = planSplit(4 * 3600, { maxSec: 3 * 3600, maxBytes: 200 * 1024 * 1024 }, 50 * 60, 60);
        const split = { v: 1 as const, opId: 'op0', audioSha256: 'x', durationSec: 4 * 3600, partCount: old.partCount, partSec: old.partSec, overlapSec: old.overlapSec, snapshot: SNAP, done: {} };
        const h = harness(4 * 3600);
        expect((await run(h, { ...entry(), stage: 'failed', split })).ok).toBe(true);
        expect(h.routes).toEqual(Array.from({ length: old.partCount }, () => 'part'));
        expect(old.partCount).toBeGreaterThan(4);
        expect(h.saved[0].split).toMatchObject({ partCount: old.partCount, partSec: old.partSec, overlapSec: 60 });
    });
});
