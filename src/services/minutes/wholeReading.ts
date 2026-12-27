/**
 * One call that reads a whole meeting: does it fit, how much room the answer gets, one more try when it was cut off, and one end time
 * for all tries. When the model is to think first, that is one try before these: thinking takes minutes, and some gateways stop a request
 * after a few, so whatever goes wrong with it, the meeting is then read without. The caller brings the request, the model call and the way to read the answer, so other readings of a whole meeting
 * follow the same rules. It never falls back by itself and never repairs an answer that was cut off: the caller decides what to do then.
 */
import { err, ok, type Result } from '../../core/result';
import { logger } from '../../utils/logger';
import { parseJsonWithRepair } from '../prompts/minutesPrompts';
import { getModelOutputLimit, knownInputTokens } from '../tokenLimits';

/** Why a whole reading gave nothing. `cancelled` is the person's, everything else is a failure. */
export type WholeReadingFailure = 'too-long' | 'cut-off' | 'unreadable' | 'provider' | 'timeout' | 'cancelled' | 'declined';

export interface ModelRoom { windowTokens: number; maxOutputTokens: number }

/**
 * The size of the model in use, as far as the plugin's table knows it. Null for a local model and for a provider without an entry: then
 * nothing is read whole. A name the table does not know (an Azure deployment with a name of its own) gets the smaller window of its
 * provider. That is an estimate, not the deployment's real limit: when it is wrong the provider refuses, and the caller goes its other way.
 */
export function modelRoom(provider: string, model?: string): ModelRoom | null {
    const windowTokens = knownInputTokens(provider, model);
    return windowTokens === null ? null : { windowTokens, maxOutputTokens: getModelOutputLimit(provider, model) };
}

/** About seven hours of talk: past any real meeting, and a bound on what one call may cost. */
export const MAX_TRANSCRIPT_CHARS = 400_000;
const SPARE_TOKENS = 2_000;
const ROOM_BASE = 8_000;
const ROOM_MIN = 16_384;
const ROOM_MAX = 49_152;
/** A second try with less extra room than this would only be cut off again */
const MIN_MORE = 2_000;
/** A model that thinks first does that out of the same room as the answer */
const THINKING_ROOM = 16_000;

/**
 * A cautious estimate, not a count (the plugin has no tokenizer for these models): letters of the Latin script, digits and spaces at two
 * a token, every other character at one. If it is still too low, the provider refuses and the caller goes its other way.
 */
export function cautiousTokens(text: string): number {
    let cheap = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c === 32 || (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 0xc0 && c <= 0x24f)) cheap++;
    }
    return Math.ceil(cheap / 2) + (text.length - cheap);
}

/** `first` and, when there is more to give, `second`: the output tokens of the two tries. */
export interface AnswerRoom { first: number; second?: number }

export interface WholeRequest {
    /** Instructions; sent as the stable prefix */
    system: string;
    /** Everything else, the transcript included */
    user: string;
    /** Characters of transcript in `user` */
    transcriptChars: number;
    /** Room for the first try when it does not follow from the length of the transcript */
    firstRoom?: number;
    /** Output tokens asked for on top of today's room, which also raise its ceiling by as much (the parts of the meeting). Absent: as before. */
    extraRoom?: number;
}

/**
 * The room the parts of a meeting add to an answer: 30 parts at their checked maximum (about 190 tokens each: id, a title of 80
 * characters, three spans, a short version of 400 characters and the JSON around them) and about 15 % for the part id on every item,
 * whose own room today's sizing already holds (roughly 40 tokens each). An estimate: no tokenizer, nothing measured yet.
 */
export function partsRoom(transcriptChars: number): number {
    return 6_000 + Math.ceil(0.15 * Math.min(ROOM_MAX, Math.max(ROOM_MIN, ROOM_BASE + Math.ceil(transcriptChars / 5))));
}

/** The one place that decides whether a request is read whole. Null: it is not tried. */
export function fitsWhole(req: WholeRequest, model: ModelRoom | null): AnswerRoom | null {
    if (!model || req.transcriptChars > MAX_TRANSCRIPT_CHARS) return null;
    const extra = req.extraRoom ?? 0;
    const ceiling = ROOM_MAX + extra;
    const base = req.firstRoom ?? Math.min(ROOM_MAX, Math.max(ROOM_MIN, ROOM_BASE + Math.ceil(req.transcriptChars / 5)));
    const left = model.windowTokens - cautiousTokens(req.system) - cautiousTokens(req.user) - SPARE_TOKENS;
    if (base > model.maxOutputTokens || base > left) return null;
    // The extra room is a wish: a meeting that fits without it still fits, with as much of it as the model allows
    const first = Math.min(base + extra, model.maxOutputTokens, left);
    const second = Math.min(first * 2, ceiling, model.maxOutputTokens, left);
    return second - first >= MIN_MORE ? { first, second } : { first };
}

export interface WholeCallOptions {
    maxTokens: number;
    timeoutMs: number;
    signal: AbortSignal;
    stablePrefix: string;
    label: string;
    disableThinking?: boolean;
    enableThinking?: boolean;
}
export type WholeCall = (prompt: string, options: WholeCallOptions) => Promise<{ success: boolean; content?: string; error?: string; truncated?: boolean; declined?: boolean }>;

export type Decoded<T> = { value: T } | 'cut-off' | 'unreadable';

export interface WholeReading<T> extends WholeRequest {
    model: ModelRoom | null;
    call: WholeCall;
    decode: (answer: string) => Decoded<T>;
    /** `low` answers at once; `adaptive` first lets the model think, for at most half the time, and then goes on as `low` if that failed */
    thinking: 'low' | 'adaptive';
    label: string;
    /** For both tries together */
    budgetMs: number;
    signal?: AbortSignal;
}

type Raced<T> = { done: T } | 'timeout' | 'cancelled';

/** Wait for `work`, but not past the time or a cancel, even when the call does not listen to its signal. */
async function within<T>(work: (signal: AbortSignal) => Promise<T>, ms: number, outer?: AbortSignal): Promise<Raced<T>> {
    if (outer?.aborted) return 'cancelled';
    if (ms <= 0) return 'timeout';
    const own = new AbortController();
    let timer: number | undefined;
    let onCancel: (() => void) | undefined;
    const stop = new Promise<'timeout' | 'cancelled'>((resolve) => {
        timer = window.setTimeout(() => { resolve('timeout'); own.abort(); }, ms);
        onCancel = () => { resolve('cancelled'); own.abort(); };
        outer?.addEventListener('abort', onCancel, { once: true });
    });
    try {
        return await Promise.race([work(own.signal).then((done) => ({ done })), stop]);
    } finally {
        window.clearTimeout(timer);
        if (onCancel) outer?.removeEventListener('abort', onCancel);
    }
}

/** What went wrong, as a kind of error and an HTTP status, without its text. */
function causeOf(e: unknown): string {
    const status = (e instanceof Error ? e.message : String(e)).match(/\b[45]\d\d\b/)?.[0];
    return `${e instanceof Error ? e.name : 'error'}${status ? ` ${status}` : ''}`;
}

export async function readWhole<T>(r: WholeReading<T>): Promise<Result<T>> {
    /** Never a message of the provider or the reader: it may repeat what was said in the meeting. */
    const fail = (why: WholeReadingFailure, maxTokens?: number, cause?: string): Result<never> => {
        logger.debug('WholeReading', `${r.label}: ${why}${maxTokens === undefined ? '' : `, room ${maxTokens}`}${cause ? `, ${cause}` : ''}`);
        return err(why);
    };
    const room = fitsWhole(r, r.model);
    if (!room) return fail('too-long');
    const end = Date.now() + r.budgetMs;
    const tokensIn = cautiousTokens(r.system) + cautiousTokens(r.user);
    logger.debug('WholeReading', `${r.label}: about ${tokensIn} tokens in, room ${room.first}`);
    const tries: Array<{ maxTokens: number; think?: true }> = [{ maxTokens: room.first }, ...(room.second === undefined ? [] : [{ maxTokens: room.second }])];
    if (r.thinking === 'adaptive' && r.model) {
        tries.unshift({ maxTokens: Math.min(room.first + THINKING_ROOM, r.model.maxOutputTokens, r.model.windowTokens - tokensIn - SPARE_TOKENS), think: true });
    }
    for (const { maxTokens, think } of tries) {
        const left = end - Date.now();
        const timeoutMs = think ? Math.floor(left / 2) : left;
        let reply: Raced<Awaited<ReturnType<WholeCall>>>;
        try {
            reply = await within((signal) => r.call(r.user, {
                maxTokens, timeoutMs, signal, stablePrefix: r.system, label: r.label,
                ...(think ? { enableThinking: true } : { disableThinking: true }),
            }), timeoutMs, r.signal);
        } catch (e) {
            const failed = fail(r.signal?.aborted ? 'cancelled' : 'provider', maxTokens, causeOf(e));
            if (think && !r.signal?.aborted) continue;
            return failed;
        }
        if (reply === 'timeout' && think) { fail(reply, maxTokens); continue; }
        if (reply === 'timeout' || reply === 'cancelled') return fail(reply, maxTokens);
        // An answer that came in as the person cancelled is not used either.
        if (r.signal?.aborted) return fail('cancelled', maxTokens);
        const { done } = reply;
        if (done.truncated) continue;
        if (!done.success || !done.content) {
            const failed = fail(Date.now() >= end ? 'timeout' : 'provider', maxTokens, done.error === undefined ? 'empty answer' : causeOf(done.error));
            // Asking again, here or in another way, is not a way past the service's filter.
            if (done.declined) return fail('declined', maxTokens);
            if (think) continue;
            return failed;
        }
        let decoded: Decoded<T>;
        try {
            decoded = r.decode(done.content);
        } catch (e) {
            const failed = fail('unreadable', maxTokens, causeOf(e));
            if (think) continue;
            return failed;
        }
        if (decoded === 'unreadable') {
            const failed = fail('unreadable', maxTokens, `${done.content.length} characters`);
            if (think) continue;
            return failed;
        }
        if (decoded !== 'cut-off') return ok(decoded.value);
    }
    return fail('cut-off');
}

/**
 * A whole JSON object from an answer. One that never closes was cut off and is not closed for it: a short list that looks complete is the
 * worst answer there is. Small faults inside a closed object (a trailing comma, a line break in a text) are repaired as everywhere else.
 */
export function decodeWholeJson(answer: string): Decoded<Record<string, unknown>> {
    const start = answer.indexOf('{');
    if (start < 0) return 'unreadable';
    let depth = 0;
    let inText = false;
    for (let i = start; i < answer.length; i++) {
        const c = answer[i];
        if (inText) {
            if (c === '\\') i++;
            else if (c === '"') inText = false;
        } else if (c === '"') inText = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) {
            try {
                const value: unknown = parseJsonWithRepair(answer.slice(start, i + 1));
                if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'unreadable';
                // An empty object before the real one is a false start
                const next = Object.keys(value).length === 0 ? decodeWholeJson(answer.slice(i + 1)) : 'unreadable';
                return typeof next === 'string' ? { value: value as Record<string, unknown> } : next;
            } catch { return 'unreadable'; }
        }
    }
    return 'cut-off';
}

/** Minutes are readable when the three lists every meeting has are there; what is wrong inside a list is settled item by item. */
export function decodeMinutes(answer: string): Decoded<Record<string, unknown>> {
    const read = decodeWholeJson(answer);
    if (typeof read === 'string') return read;
    return ['actions', 'decisions', 'notable_points'].every((k) => Array.isArray(read.value[k])) ? read : 'unreadable';
}
