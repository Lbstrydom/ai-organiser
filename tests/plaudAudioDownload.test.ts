/**
 * The audio download port: Range preflight, the size bound before any body, one validator for every response, one physical transfer at a
 * time (also after a cancel or a timeout), and that the signed link never reaches a log.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createPlaudAudioPort, type RequestFn } from '../src/services/plaudImport/plaudAudioDownload';
import { logger } from '../src/utils/logger';
import { FAKE_AUDIO_URL, OGG } from './helpers/plaudFakes';

vi.stubGlobal('window', globalThis);

type Reply = { status: number; headers?: Record<string, string>; body?: Uint8Array } | Error;

function fakeRequest(replies: Reply[]): { request: RequestFn; calls: Array<{ url: string; range: string | undefined }>; pending: (() => void)[] } {
    const calls: Array<{ url: string; range: string | undefined }> = [];
    const pending: (() => void)[] = [];
    const request: RequestFn = (params) => {
        calls.push({ url: params.url, range: (params.headers as Record<string, string> | undefined)?.Range });
        const reply = replies.shift();
        if (reply === undefined) return Promise.reject(new Error('no scripted reply'));
        if (reply instanceof Error) return Promise.reject(reply);
        const body = reply.body ?? new Uint8Array(0);
        return Promise.resolve({ status: reply.status, headers: reply.headers ?? {}, arrayBuffer: body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer } as never);
    };
    return { request, calls, pending };
}

const range = (total: number): Reply => ({ status: 206, headers: { 'Content-Range': `bytes 0-15/${total}` }, body: new Uint8Array(16) });
const MAX = 1000;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('download', () => {
    it('asks for a 16-byte range, then exactly the advertised range, and returns validated bytes', async () => {
        const f = fakeRequest([range(64), { status: 206, body: OGG(64) }]);
        const r = await createPlaudAudioPort(f.request).download(FAKE_AUDIO_URL, 'ogg', MAX);
        expect(r.ok && r.value.byteLength).toBe(64);
        expect(f.calls.map((c) => c.range)).toEqual(['bytes=0-15', 'bytes=0-63']);
    });

    it('refuses a too-large total before any body request', async () => {
        const f = fakeRequest([range(5000)]);
        expect(await createPlaudAudioPort(f.request).download(FAKE_AUDIO_URL, 'ogg', MAX)).toEqual({ ok: false, error: 'plaud-audio-too-large' });
        expect(f.calls).toHaveLength(1);
    });

    it('accepts a preflight 200 that is the whole, valid file, with no second request', async () => {
        const f = fakeRequest([{ status: 200, body: OGG(64) }]);
        const r = await createPlaudAudioPort(f.request).download(FAKE_AUDIO_URL, 'ogg', MAX);
        expect(r.ok).toBe(true);
        expect(f.calls).toHaveLength(1);
    });

    it('refuses a preflight 200 over the cap, with bad magic bytes, or empty', async () => {
        expect(await createPlaudAudioPort(fakeRequest([{ status: 200, body: OGG(2000) }]).request).download(FAKE_AUDIO_URL, 'ogg', MAX)).toEqual({ ok: false, error: 'plaud-audio-too-large' });
        expect(await createPlaudAudioPort(fakeRequest([{ status: 200, body: new Uint8Array(64).fill(9) }]).request).download(FAKE_AUDIO_URL, 'ogg', MAX)).toEqual({ ok: false, error: 'plaud-audio-download-failed' });
        expect(await createPlaudAudioPort(fakeRequest([{ status: 200 }]).request).download(FAKE_AUDIO_URL, 'ogg', MAX)).toEqual({ ok: false, error: 'plaud-audio-download-failed' });
    });

    it('refuses a body longer or shorter than advertised, and bad magic bytes', async () => {
        for (const body of [OGG(65), OGG(63), new Uint8Array(64).fill(9)]) {
            const r = await createPlaudAudioPort(fakeRequest([range(64), { status: 206, body }]).request).download(FAKE_AUDIO_URL, 'ogg', MAX);
            expect(r).toEqual({ ok: false, error: 'plaud-audio-download-failed' });
        }
    });

    it('maps the statuses: 403 expired, 404 missing, anything else failed', async () => {
        const codes: Array<[number, string]> = [[403, 'plaud-audio-url-invalid'], [404, 'plaud-audio-missing'], [500, 'plaud-audio-download-failed']];
        for (const [status, code] of codes) {
            expect(await createPlaudAudioPort(fakeRequest([{ status }]).request).download(FAKE_AUDIO_URL, 'ogg', MAX)).toEqual({ ok: false, error: code });
        }
        expect(await createPlaudAudioPort(fakeRequest([range(64), { status: 403 }]).request).download(FAKE_AUDIO_URL, 'ogg', MAX)).toEqual({ ok: false, error: 'plaud-audio-url-invalid' });
    });

    it('turns a throw into a failure and logs neither the link nor the error message', async () => {
        const err = new Error(`connect failed for ${FAKE_AUDIO_URL}`);
        const r = await createPlaudAudioPort(fakeRequest([err]).request).download(FAKE_AUDIO_URL, 'ogg', MAX);
        expect(r).toEqual({ ok: false, error: 'plaud-audio-download-failed' });
        const logged = JSON.stringify(warn.mock.calls);
        expect(logged).not.toContain('X-Amz');
        expect(logged).not.toContain('SECRETSIGNATURE');
        expect(logged).not.toContain('connect failed');
    });

    it('never logs the link on a status failure either', async () => {
        await createPlaudAudioPort(fakeRequest([{ status: 500 }]).request).download(FAKE_AUDIO_URL, 'ogg', MAX);
        await createPlaudAudioPort(fakeRequest([range(64), { status: 502 }]).request).download(FAKE_AUDIO_URL, 'ogg', MAX);
        expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRETSIGNATURE');
    });

    it('reports an abort as a cancel', async () => {
        const controller = new AbortController();
        const request: RequestFn = () => new Promise(() => undefined);
        const pending = createPlaudAudioPort(request).download(FAKE_AUDIO_URL, 'ogg', MAX, controller.signal);
        controller.abort();
        expect(await pending).toEqual({ ok: false, error: 'plaud-cancelled' });
    });
});

describe('one physical transfer at a time', () => {
    /** A request that stays open until released, as a soft-cancelled `requestUrl` does */
    function slowRequest(): { request: RequestFn; release: () => void; started: number } {
        const state = { started: 0, release: () => undefined as void };
        const request: RequestFn = () => {
            state.started++;
            return new Promise((resolve) => {
                state.release = () => resolve({ status: 206, headers: { 'Content-Range': 'bytes 0-15/64' }, arrayBuffer: new ArrayBuffer(16) } as never);
            });
        };
        return { request, release: () => state.release(), get started() { return state.started; } };
    }

    it('a download asked for after a timeout waits out the first: plaud-busy, no second request', async () => {
        vi.useFakeTimers();
        const slow = slowRequest();
        const port = createPlaudAudioPort(slow.request);
        const first = port.download(FAKE_AUDIO_URL, 'ogg', MAX);
        await vi.advanceTimersByTimeAsync(61_000);
        expect(await first).toEqual({ ok: false, error: 'plaud-audio-download-failed' });
        expect(await port.download(FAKE_AUDIO_URL, 'ogg', MAX)).toEqual({ ok: false, error: 'plaud-busy' });
        expect(slow.started).toBe(1);
        slow.release();
        await vi.advanceTimersByTimeAsync(0);
        const f2 = createPlaudAudioPort(fakeRequest([range(64), { status: 206, body: OGG(64) }]).request);
        expect((await f2.download(FAKE_AUDIO_URL, 'ogg', MAX)).ok).toBe(true);
    });

    it('a download asked for after a cancel is refused until the first request settles, then runs', async () => {
        let n = 0;
        let releaseFirst: () => void = () => undefined;
        const replies: Reply[] = [range(64), { status: 206, body: OGG(64) }];
        const request: RequestFn = () => {
            n++;
            if (n === 1) return new Promise((resolve) => { releaseFirst = () => resolve({ status: 206, headers: { 'Content-Range': 'bytes 0-15/64' }, arrayBuffer: new ArrayBuffer(16) } as never); });
            const reply = replies.shift() as { status: number; headers?: Record<string, string>; body?: Uint8Array };
            const body = reply.body ?? new Uint8Array(0);
            return Promise.resolve({ status: reply.status, headers: reply.headers ?? {}, arrayBuffer: body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) } as never);
        };
        const port = createPlaudAudioPort(request);
        const controller = new AbortController();
        const first = port.download(FAKE_AUDIO_URL, 'ogg', MAX, controller.signal);
        controller.abort();
        expect(await first).toEqual({ ok: false, error: 'plaud-cancelled' });
        expect(await port.download(FAKE_AUDIO_URL, 'ogg', MAX)).toEqual({ ok: false, error: 'plaud-busy' });
        expect(n).toBe(1);
        releaseFirst();
        await new Promise((r) => setTimeout(r, 0));
        expect((await port.download(FAKE_AUDIO_URL, 'ogg', MAX)).ok).toBe(true);
    });

    it('does not start a request when the signal is already aborted', async () => {
        const f = fakeRequest([]);
        const controller = new AbortController();
        controller.abort();
        expect(await createPlaudAudioPort(f.request).download(FAKE_AUDIO_URL, 'ogg', MAX, controller.signal)).toEqual({ ok: false, error: 'plaud-cancelled' });
        expect(f.calls).toHaveLength(0);
    });
});
