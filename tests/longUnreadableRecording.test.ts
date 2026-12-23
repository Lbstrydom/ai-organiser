/** A recording the speaker service cannot decode (Plaud's Opus audio) keeps its speakers, however long it is. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const split = vi.hoisted(() => ({ sec: 60 as number | null, ffmpeg: true, recode: true, recoded: 0 }));
vi.mock('../src/services/audioSplitService', async (orig) => ({
    ...(await orig<typeof import('../src/services/audioSplitService')>()),
    probeAudioDurationSec: async () => (split.sec === null ? { ok: false, error: 'probe-failed' } : { ok: true, value: split.sec }),
    checkSplitCapability: async () => (split.ffmpeg ? { ok: true, value: undefined } : { ok: false, error: 'split-no-ffmpeg' }),
    recodeWhole: async () => { split.recoded++; return split.recode ? { ok: true, value: new Uint8Array([3]) } : { ok: false, error: 'plaud-process-split-failed' }; },
}));
vi.mock('../src/utils/audioToWav', async (orig) => ({
    ...(await orig<typeof import('../src/utils/audioToWav')>()),
    convertToWav: async () => ({ ok: true, value: new Uint8Array([2]) }),
}));
const sent = vi.hoisted(() => ({ calls: [] as Array<{ filename: string; mimeType?: string; maxSpeakers?: number; stopOnGatewayTimeout?: () => Promise<boolean> }>, first: 'http-422: InvalidAudioFormat', second: 'ok' }));
vi.mock('../src/services/diarization/diarizationSelection', async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    resolveDiarizationFor: async () => ({ kind: 'available', providerName: 'azure-speech' }),
    createDiarizationProviderFor: () => ({
        transcribeWithDiarization: async (_a: unknown, _b: unknown, o: (typeof sent.calls)[number]) => {
            sent.calls.push(o);
            if (sent.calls.length === 1) return { ok: false, error: sent.first };
            if (sent.second !== 'ok') return { ok: false, error: sent.second };
            return { ok: true, value: { labelled: { segments: [{ startMs: 0, endMs: 1000, text: 'Hello', speaker: 'Speaker 1' }] } } };
        },
    }),
}));
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import type { LongRecordingPorts } from '../src/services/meetingPipeline/transcribeRecording';
import type { JournalEntry } from '../src/services/meetingPipeline/processingJournal';
import { wavBytes } from '../src/utils/audioToWav';

interface Inner { transcribeProvider(route: string, bytes: Uint8Array, entry: unknown, signal: AbortSignal): Promise<{ ok: boolean; error?: string; value?: { lines: unknown[] } }> }
const plain = vi.fn(async () => ({ ok: true, value: { lines: [{ at: 0, text: 'No speakers' }] } }));
const run = (bytes = new Uint8Array([1])): ReturnType<Inner['transcribeProvider']> => {
    const r = Object.create(ProcessingRuntime.prototype) as Inner & Record<string, unknown>;
    Object.assign(r, { plugin: { settings: {}, app: {} }, phraseNamesFor: async () => ({ names: [], people: null }), agreedTo: () => ({ ok: true }), checkEgress: async () => ({ ok: true }), transcribePlain: plain });
    return r.transcribeProvider('diarized', bytes, { audioPath: 'Audio/Garden day.ogg', maxSpeakers: 10 }, new AbortController().signal);
};
const HOURS = 3600;

describe('a recording the speaker service cannot decode', () => {
    beforeEach(() => { sent.calls = []; sent.first = 'http-422: InvalidAudioFormat'; sent.second = 'ok'; plain.mockClear(); Object.assign(split, { sec: 60, ffmpeg: true, recode: true, recoded: 0 }); });

    it('goes as a WAV copy while that fits, as before', async () => {
        expect((await run()).ok).toBe(true);
        expect(sent.calls[1]).toMatchObject({ filename: 'Garden day.wav', mimeType: 'audio/wav' });
        expect(split.recoded).toBe(0);
    });
    it('of nearly five hours goes whole as an MP3 copy, with its speaker limit, and never without speakers', async () => {
        split.sec = 4.83 * HOURS;
        expect(wavBytes(split.sec)).toBeGreaterThan(500_000_000);
        expect((await run()).value?.lines).toMatchObject([{ at: 0, text: 'Hello', speaker: 'Speaker 1' }]);
        expect(sent.calls[1]).toMatchObject({ filename: 'Garden day.mp3', mimeType: 'audio/mpeg', maxSpeakers: 10 });
        expect(plain).not.toHaveBeenCalled();
    });
    it.each([['http-503: busy', 'plaud-process-transcribe-failed'], ['http-422: AudioLengthLimitExceeded', 'plaud-process-audio-too-long'], ['http-408: Timeout', 'plaud-process-transcribe-timeout'], ['timeout', 'plaud-process-transcribe-timeout']])('long, and the copy fails with %s: tried again or cut, not settled for without speakers', async (second, error) => {
        split.sec = 4 * HOURS;
        sent.second = second;
        expect(await run()).toMatchObject({ ok: false, error });
        expect(plain).not.toHaveBeenCalled();
    });
    it.each([
        ['http-408: {"error":{"code":"Timeout"}}', 'plaud-process-transcribe-timeout'], ['http-504: ', 'plaud-process-transcribe-timeout'], ['timeout', 'plaud-process-transcribe-timeout'],
        ['http-401: ', 'plaud-process-transcribe-failed'], ['http-429: ', 'plaud-process-transcribe-failed'], ['network: net::ERR_TIMED_OUT', 'plaud-process-transcribe-failed'],
    ])('the service answers %s: %s, one request, no other provider', async (first, error) => {
        sent.first = first;
        expect(await run()).toMatchObject({ ok: false, error });
        expect(sent.calls).toHaveLength(1);
        expect(plain).not.toHaveBeenCalled();
    });
    it.each([[4 * HOURS, true, true], [2 * HOURS, true, false], [4 * HOURS, false, false], [null, true, false]])('%s seconds, FFmpeg %s: a gateway timeout ends the request at once: %s', async (sec, ffmpeg, stop) => {
        Object.assign(split, { sec, ffmpeg });
        sent.first = 'timeout';
        await run(new Uint8Array(8_000_000));
        expect(await sent.calls[0].stopOnGatewayTimeout?.()).toBe(stop);
    });
    it('long, and the copy cannot be made: tried again later', async () => {
        split.sec = 4 * HOURS;
        split.recode = false;
        expect(await run()).toMatchObject({ ok: false, error: 'plaud-process-transcribe-failed' });
        expect(plain).not.toHaveBeenCalled();
    });
    it.each([[null, true], [4 * HOURS, false]])('of unknown length, or without FFmpeg, is handled as before (%s, %s)', async (sec, ffmpeg) => {
        Object.assign(split, { sec, ffmpeg });
        await run();
        expect(sent.calls[1]).toMatchObject({ filename: 'Garden day.wav' });
    });
});

describe('a part of a long recording', () => {
    const RECIPIENT = { provider: 'azure-speech', host: 'r.cognitiveservices.azure.com', deployment: '' };
    const settings = { azureSpeechEndpoint: `https://${RECIPIENT.host}`, azureSpeechModel: 'default' };
    const ports = (now: object, audio = 'x'): LongRecordingPorts => {
        const r = Object.create(ProcessingRuntime.prototype) as { longPorts(): LongRecordingPorts };
        Object.assign(r, { plugin: { settings: { ...settings, ...now }, app: {} }, agreedTo: () => ({ ok: true }), splitPhrases: async () => [], vault: { readAudio: async () => ({ ok: true, value: new TextEncoder().encode(audio) }) } });
        return r.longPorts();
    };
    const entry = (sha = ''): JournalEntry => ({ audioPath: 'a.mp3', audioSha256: sha, split: { durationSec: 1, snapshot: { recipient: RECIPIENT, model: 'default', maxSpeakers: 7 } } }) as unknown as JournalEntry;
    const send = (now: object) => ports(now).transcribePart(new Uint8Array([1]), 0, new AbortController().signal, entry(), async () => ({ ok: true, value: undefined }));
    beforeEach(() => { sent.calls = []; sent.first = 'timeout'; });

    it('goes to the recipient and model it was planned for, and a timeout is called one', async () => {
        expect(await send({})).toMatchObject({ ok: false, error: 'plaud-process-transcribe-timeout' });
        expect(sent.calls).toHaveLength(1);
        // The speaker limit of the plan, not the one set now
        expect(sent.calls[0].maxSpeakers).toBe(7);
    });
    it.each([[{ azureSpeechModel: 'mai-transcribe' }], [{ azureSpeechEndpoint: 'https://other.cognitiveservices.azure.com' }]])('is not sent when %o was chosen while it was being prepared', async (now) => {
        expect(await send(now)).toMatchObject({ ok: false, error: 'plaud-process-split-settings-changed' });
        expect(sent.calls).toHaveLength(0);
    });
    it('is not cut from a file that was replaced meanwhile', async () => {
        expect(await ports({}, 'another recording').prepare(entry('the hash of the first'), new AbortController().signal)).toMatchObject({ ok: false, error: 'plaud-process-audio-changed' });
    });
});
