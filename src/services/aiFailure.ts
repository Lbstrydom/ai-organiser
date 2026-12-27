/**
 * Why an AI did not answer, as one of a few kinds that a person can act on. The one place that reads the error replies of the companies;
 * every kind is a guidance code (friendlyErrors.ts), so no screen shows the raw text of a provider.
 */
import { describeError, formatGuidance, type GuidanceCode } from '../core/friendlyErrors';
import type { Translations } from '../i18n/types';
import { getTranslations } from '../i18n';
import { logger } from '../utils/logger';
import { isModelNotFound } from './modelNames/modelNotFound';
import { isPdfPageLimitError } from './pdfService';
import { TruncatedOutputError } from './adapters/truncation';
import { DeclinedError, isDeclinedHttp } from './adapters/declined';
import { isAzureRateLimitError } from './azure/azureRateLimitError';
import { ConnectionTestResult, type ConnectionTestError } from './types';

export type AiFailure = 'key-refused' | 'no-access' | 'no-credit' | 'model-unknown' | 'not-there' | 'busy' | 'no-connection' | 'not-running' | 'no-answer'
    /** It answered, but the answer shows that it cannot do the job. */
    | 'wrong-answer'
    /** The AI works, but it may not search the web. */
    | 'search-refused'
    /** The address set for the AI has no writing out of recordings. */
    | 'no-recordings';

const GUIDANCE: Record<AiFailure, GuidanceCode> = {
    'key-refused': 'ai-key-refused',
    'no-access': 'ai-no-access',
    'no-credit': 'ai-no-credit',
    'model-unknown': 'model-not-found',
    'not-there': 'ai-not-there',
    busy: 'ai-busy',
    'no-connection': 'ai-no-connection',
    'not-running': 'local-ai-not-running',
    'no-answer': 'ai-no-answer',
    'wrong-answer': 'ai-wrong-answer',
    'search-refused': 'ai-search-refused',
    'no-recordings': 'ai-address-no-recordings',
};

/** What happened and what to do next. */
export function aiFailureText(t: Translations, failure: AiFailure): string {
    return formatGuidance(describeError(t, GUIDANCE[failure]));
}

/**
 * What a person is told when an AI job failed, from whatever the job has: a caught error, or its words with the kind of
 * failure when the service knows it. Every job's error passes here, so no screen shows a provider's own text.
 */
export function aiErrorText(error: unknown, failure = failureIn(error), t: Translations = getTranslations()): string {
    const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
    // A stop is no failure, and callers read these words.
    // The Azure limit writes its own sentence, with the numbers.
    if (/^(cancell?ed|aborted)$/i.test(message.trim()) || isPdfPageLimitError(message) || isAzureRateLimitError(error)) return message;
    const say = (code: GuidanceCode): string => formatGuidance(describeError(t, code));
    if (/api key (is )?(required|missing|not (set|configured))|api key is required/i.test(message)) return say('ai-key-missing');
    if (error instanceof TruncatedOutputError) return say('ai-cut-off');
    if (error instanceof DeclinedError) return say('ai-declined');
    if (/timed out|request timeout/i.test(message)) return say('ai-timed-out');
    // The names of a missing model are already explained, with the name, where the reply was read.
    if (failure === 'model-unknown' && message) return message;
    if (failure) return aiFailureText(t, failure);
    const status = /(?:HTTP(?: error)?|API error:?) (\d{3})/i.exec(message);
    if (status) return aiFailureText(t, aiFailureOf(Number(status[1]), message));
    if (/net::|ENOTFOUND|ECONNREFUSED|ECONNRESET|failed to fetch|network ?error/i.test(message)) return aiFailureText(t, 'no-connection');
    if (/rate limit|queue-full/i.test(message)) return aiFailureText(t, 'busy');
    // What is left is mostly the plugin's own sentence (what to set up); only an empty one says nothing.
    // A program's own complaint (a broken answer, a fault in the code) is not a sentence for a person.
    const technical = error instanceof TypeError || error instanceof SyntaxError || error instanceof RangeError
        || /unknown error|invalid response format|unexpected (token|end)|in JSON|is not a function|cannot read/i.test(message);
    return message && !technical ? message : aiFailureText(t, 'no-answer');
}

/** Why a test says nothing about the job: the reasons for a "?". */
export const UNCLEAR = ['busy', 'no-connection', 'no-video', 'test-refused', 'loading', 'stopped', 'declined'] as const;
export type Unclear = (typeof UNCLEAR)[number];
export const isUnclear = (told: AiFailure | Unclear | null | undefined): told is Unclear => (UNCLEAR as readonly unknown[]).includes(told);

const UNCLEAR_GUIDANCE: Record<Unclear, GuidanceCode> = {
    busy: GUIDANCE.busy,
    'no-connection': GUIDANCE['no-connection'],
    'no-video': 'ai-test-no-video',
    'test-refused': 'ai-test-refused',
    loading: 'ai-test-loading',
    stopped: 'ai-test-stopped',
    declined: 'ai-declined',
};
function unclearText(t: Translations, why: Unclear): string {
    return formatGuidance(describeError(t, UNCLEAR_GUIDANCE[why]));
}

/** What a test showed, in words. */
export function toldText(t: Translations, told: AiFailure | Unclear): string {
    return isUnclear(told) ? unclearText(t, told) : aiFailureText(t, told);
}

/** Google and xAI answer a wrong key with 400, not 401; Google a blocked one with 403. */
const KEY_WRONG = /api[ _-]?key[ _](?:not valid|invalid|expired)|(?:invalid|incorrect|expired) (?:x-)?api[ _-]?key|api key was reported|pass a valid api key/i;
/** Not "exceeded your current quota": Google says that for too many requests in a minute. */
const NO_CREDIT = /insufficient[ _](?:quota|balance|funds|credits?)|credit balance/i;

/** `status` 0 stands for no reply at all. */
export function aiFailureOf(status: number, body = ''): AiFailure {
    if (status === 0) return 'no-connection';
    if (status === 402 || NO_CREDIT.test(body)) return 'no-credit';
    if (status === 401 || KEY_WRONG.test(body)) return 'key-refused';
    if (isModelNotFound(status, body)) return 'model-unknown';
    if (status === 403) return 'no-access';
    if (status === 404 || status === 405) return 'not-there';
    if (status === 429 || status >= 500) return 'busy';
    return 'no-answer';
}

/** A failed request that knows its kind. The message stays as it was, for the log and for screens that show it. */
export class AiRequestError extends Error {
    constructor(message: string, readonly failure: AiFailure) {
        super(message);
        this.name = 'AiRequestError';
    }
}

/** The kind of a caught error; undefined when it was no failed request (stopped, cut off, a mistake of our own). */
export function failureIn(error: unknown): AiFailure | undefined {
    return error instanceof AiRequestError ? error.failure : undefined;
}

/** True for the reply of an AI in any of the forms the adapters read; false for an error in a 200, or the page of a sign-in portal. */
export function isAiReply(text: string): boolean {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        return false;
    }
    if (typeof data !== 'object' || data === null) return false;
    const reply = data as Record<string, unknown>;
    if (reply.error) return false;
    return [reply.choices, reply.content, reply.predictions].some((part) => Array.isArray(part)) || (typeof reply.message === 'object' && reply.message !== null);
}

/** The answer of a connection test: one request, no retries, never a throw. */
export async function connectionAnswer(
    signal: AbortSignal | undefined,
    request: () => Promise<{ status: number; text: string }>,
    noReply: AiFailure = 'no-connection',
): Promise<{ result: ConnectionTestResult; error?: ConnectionTestError }> {
    const failed = (failure: AiFailure): { result: ConnectionTestResult; error: ConnectionTestError } =>
        ({ result: ConnectionTestResult.Failed, error: { failure, message: aiFailureText(getTranslations(), failure) } });
    const stopped = { result: ConnectionTestResult.Failed, error: { message: 'stopped' } };
    if (signal?.aborted) return stopped;
    try {
        const { status, text } = await request();
        if (signal?.aborted) return stopped;
        // A filter that refused the test's own words shows that the connection works.
        if (isDeclinedHttp(status, text)) return { result: ConnectionTestResult.Success };
        if (status < 200 || status >= 300) return failed(aiFailureOf(status, text));
        return isAiReply(text) ? { result: ConnectionTestResult.Success } : failed('not-there');
    } catch (error) {
        if (signal?.aborted) return stopped;
        logger.warn('AI', 'The connection test got no reply', error);
        return failed(failureIn(error) ?? noReply);
    }
}
