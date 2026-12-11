/**
 * Downloads one recording's audio from the signed link `plaud audio` printed. The link is a secret: it is a parameter here and nowhere
 * stored, and nothing logged or returned carries it (only a status number or an error's name).
 *
 * Obsidian's `requestUrl` is the only egress (native `fetch` is for SSE), and it buffers a whole response and cannot count bytes. The size
 * bound therefore rests on the server honouring HTTP Range (the storage host does): a 16-byte ranged preflight learns the total before any
 * body is requested, and the body is requested for exactly that range. A server that ignores Range on the preflight is accepted only when
 * its whole body is already within the cap. One physical transfer at a time, plugin-wide: a cancel or timeout only stops the caller waiting,
 * so the slot stays occupied until the request really settles.
 */
import { requestUrl, type RequestUrlParam, type RequestUrlResponse } from 'obsidian';
import { Result, ok, err } from '../../core/result';
import { logger } from '../../utils/logger';
import { matchesSignature } from '../captureInbox/mediaSignature';
import { PLAUD_AUDIO_MIN_BYTES_PER_SECOND, PLAUD_AUDIO_PREFLIGHT_BYTES, PLAUD_AUDIO_TIMEOUT_FLOOR_MS } from './plaudTypes';

export interface PlaudAudioPort {
    /** The whole file, validated (non-empty, within `maxBytes`, right magic bytes for `ext`). */
    download(url: string, ext: string, maxBytes: number, signal?: AbortSignal): Promise<Result<Uint8Array>>;
}

/** Obsidian's `requestUrl`. It is called WITHOUT a signal on purpose: the promise it returns is the real transfer, so the single-flight slot below can wait for it. */
export type RequestFn = (params: RequestUrlParam) => Promise<RequestUrlResponse>;

/** `bytes a-b/total` -> total, else null */
export function parseContentRangeTotal(header: string | undefined): number | null {
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec((header ?? '').trim());
    if (!m) return null;
    const total = Number(m[3]);
    return Number.isSafeInteger(total) && total > 0 && Number(m[2]) >= Number(m[1]) ? total : null;
}

/** Timeout from the advertised size: a floor for the handshake plus the minimum acceptable throughput. */
export const downloadTimeoutMs = (totalBytes: number): number => PLAUD_AUDIO_TIMEOUT_FLOOR_MS + Math.ceil((totalBytes / PLAUD_AUDIO_MIN_BYTES_PER_SECOND) * 1000);

/** The one validator both response paths use. */
export function validateAudioBuffer(ext: string, bytes: Uint8Array, maxBytes: number): Result<Uint8Array> {
    if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) return err('plaud-audio-download-failed');
    if (!matchesSignature(ext, bytes)) return err('plaud-audio-download-failed');
    return ok(bytes);
}

const header = (res: RequestUrlResponse, name: string): string | undefined => {
    const wanted = name.toLowerCase();
    for (const [k, v] of Object.entries(res.headers ?? {})) if (k.toLowerCase() === wanted) return v;
    return undefined;
};

const statusError = (status: number): string => (status === 403 ? 'plaud-audio-url-invalid' : status === 404 ? 'plaud-audio-missing' : 'plaud-audio-download-failed');

export function createPlaudAudioPort(request: RequestFn = requestUrl): PlaudAudioPort {
    /** True while a physical request is in flight: it clears when the transfer really ends, whatever the caller stopped waiting for. */
    let open = false;

    function send(params: RequestUrlParam, timeoutMs: number, signal?: AbortSignal): Promise<Result<RequestUrlResponse>> {
        if (signal?.aborted) return Promise.resolve(err('plaud-cancelled'));
        const physical = request({ ...params, throw: false });
        open = true;
        // Registered before the outcome handlers, so the slot is free by the time the caller continues.
        const release = (): void => { open = false; };
        physical.then(release, release);
        let timer: number | null = null;
        const timeout = new Promise<Result<RequestUrlResponse>>((resolve) => {
            timer = window.setTimeout(() => resolve(err('plaud-audio-download-failed')), timeoutMs);
        });
        let onAbort: (() => void) | null = null;
        // A soft cancel, as `abortableRequestUrl` does it, but kept here so `physical` stays the real transfer.
        const aborted = new Promise<Result<RequestUrlResponse>>((resolve) => {
            onAbort = (): void => resolve(err('plaud-cancelled'));
            signal?.addEventListener('abort', onAbort, { once: true });
        });
        const outcome = physical.then(
            (res): Result<RequestUrlResponse> => ok(res),
            (e: unknown): Result<RequestUrlResponse> => {
                // Only the error's name: its message can carry the link.
                const name = e instanceof Error ? e.name : 'unknown';
                logger.warn('PlaudImport', `The audio request failed (${name})`);
                return err('plaud-audio-download-failed');
            },
        );
        return Promise.race([outcome, timeout, aborted]).finally(() => {
            if (timer !== null) window.clearTimeout(timer);
            if (onAbort) signal?.removeEventListener('abort', onAbort);
        });
    }

    return {
        async download(url, ext, maxBytes, signal) {
            try {
                // A request that was stopped or timed out may still be running: never start a second transfer beside it.
                if (open) return err('plaud-busy');
                const pre = await send({ url, method: 'GET', headers: { Range: `bytes=0-${PLAUD_AUDIO_PREFLIGHT_BYTES - 1}` } }, downloadTimeoutMs(0), signal);
                if (!pre.ok) return err(pre.error);
                const first = pre.value;
                if (first.status === 200) {
                    // The server ignored Range: this body is the whole file, and it is judged like any other.
                    const whole = new Uint8Array(first.arrayBuffer);
                    if (whole.byteLength > maxBytes) return err('plaud-audio-too-large');
                    return validateAudioBuffer(ext, whole, maxBytes);
                }
                if (first.status !== 206) {
                    logger.warn('PlaudImport', `The audio preflight answered ${first.status}`);
                    return err(statusError(first.status));
                }
                const total = parseContentRangeTotal(header(first, 'content-range'));
                if (total === null || first.arrayBuffer.byteLength > PLAUD_AUDIO_PREFLIGHT_BYTES) return err('plaud-audio-download-failed');
                if (total > maxBytes) return err('plaud-audio-too-large');
                if (signal?.aborted) return err('plaud-cancelled');
                if (open) return err('plaud-busy');
                const body = await send({ url, method: 'GET', headers: { Range: `bytes=0-${total - 1}` } }, downloadTimeoutMs(total), signal);
                if (!body.ok) return err(body.error);
                const res = body.value;
                if (res.status !== 206 && res.status !== 200) {
                    logger.warn('PlaudImport', `The audio download answered ${res.status}`);
                    return err(statusError(res.status));
                }
                const bytes = new Uint8Array(res.arrayBuffer);
                if (bytes.byteLength !== total) return err('plaud-audio-download-failed');
                return validateAudioBuffer(ext, bytes, maxBytes);
            } catch (e) {
                logger.warn('PlaudImport', `The audio download failed unexpectedly (${e instanceof Error ? e.name : 'unknown'})`);
                return err('plaud-audio-download-failed');
            }
        },
    };
}
