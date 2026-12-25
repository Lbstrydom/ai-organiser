/** What the replies of the companies mean, from their documented forms. */
import { describe, expect, it, vi } from 'vitest';
import { en } from '../src/i18n/en';
import { AiRequestError, aiFailureOf, aiFailureText, connectionAnswer, isAiReply, type AiFailure } from '../src/services/aiFailure';
import { ConnectionTestResult } from '../src/services/types';

it('a request that already knows its kind keeps it; without a reply the caller says what that means', async () => {
    const of = async (error: Error, noReply?: AiFailure): Promise<string | undefined> => (await connectionAnswer(undefined, async () => { throw error; }, noReply)).error?.failure;
    expect(await of(new AiRequestError('x', 'busy'))).toBe('busy');
    expect(await of(new Error('x'))).toBe('no-connection');
    expect(await of(new Error('x'), 'not-running')).toBe('not-running');
});

it('stopped: no request before, no success after', async () => {
    const request = vi.fn(async () => ({ status: 200, text: '{"choices":[{}]}' }));
    expect((await connectionAnswer(AbortSignal.abort(), request)).error).toEqual({ message: 'stopped' });
    expect(request).not.toHaveBeenCalled();
    const stop = new AbortController();
    request.mockImplementationOnce(async () => { stop.abort(); return { status: 200, text: '{"choices":[{}]}' }; });
    expect((await connectionAnswer(stop.signal, request)).error).toEqual({ message: 'stopped' });
});

describe('aiFailureOf', () => {
    const replies: Array<[string, number, string, AiFailure]> = [
        ['OpenAI, wrong key', 401, '{"error":{"message":"Incorrect API key provided: sk-x.","code":"invalid_api_key"}}', 'key-refused'],
        ['Claude, wrong key', 401, '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}', 'key-refused'],
        ['Google, wrong key', 400, '[{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}]', 'key-refused'],
        ['Google, reported key', 403, '{"error":{"message":"Your API key was reported as leaked. Please use another API key."}}', 'key-refused'],
        ['OpenAI, no credit', 429, '{"error":{"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota"}}', 'no-credit'],
        ['Google, too many requests', 429, '{"error":{"code":429,"message":"You exceeded your current quota, please check your plan","status":"RESOURCE_EXHAUSTED"}}', 'busy'],
        ['Claude, no credit', 400, '{"error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}', 'no-credit'],
        ['DeepSeek, no credit', 402, '{"error":{"message":"Insufficient Balance"}}', 'no-credit'],
        ['Azure, unknown deployment', 404, '{"error":{"code":"DeploymentNotFound","message":"The API deployment for this resource does not exist."}}', 'model-unknown'],
        ['OpenAI, unknown model', 404, '{"error":{"message":"The model `x` does not exist or you do not have access to it.","code":"model_not_found"}}', 'model-unknown'],
        ['wrong address, other form', 405, 'Method Not Allowed', 'not-there'],
        ['wrong address', 404, '<html>Not found</html>', 'not-there'],
        ['no permission', 403, '{"error":{"message":"Public access is disabled."}}', 'no-access'],
        ['overloaded', 529, '{"error":{"type":"overloaded_error"}}', 'busy'],
        ['no reply', 0, '', 'no-connection'],
        ['anything else', 400, '{"error":{"message":"max_tokens is too small"}}', 'no-answer'],
    ];
    it.each(replies)('%s', (_name, status, body, kind) => { expect(aiFailureOf(status, body)).toBe(kind); });

    it('every kind has its own two sentences', () => {
        const texts = new Set(replies.map(([, , , kind]) => aiFailureText(en, kind)));
        expect(texts.size).toBe(new Set(replies.map(([, , , kind]) => kind)).size);
        expect([...texts].some((text) => text.includes(en.guidance.unknown.message))).toBe(false);
    });
});

describe('isAiReply', () => {
    it.each([
        ['{"choices":[]}', true], ['{"content":[{"type":"text","text":"ok"}]}', true], ['{"message":{"content":[]}}', true], ['{"predictions":[]}', true],
        ['{"message":"not found"}', false], ['{"error":{}}', false], ['<html>Sign in</html>', false], ['null', false], ['[]', false],
    ])('%s: %s', (text, yes) => { expect(isAiReply(text)).toBe(yes); });
});

describe('connectionAnswer', () => {
    it('a sign-in page with status 200 is no success', async () => {
        const answer = await connectionAnswer(undefined, async () => ({ status: 200, text: '<html>Sign in to the network</html>' }));
        expect(answer).toMatchObject({ result: ConnectionTestResult.Failed, error: { failure: 'not-there' } });
    });
    it('stopped is no failure of the AI', async () => {
        const stop = new AbortController();
        const answer = await connectionAnswer(stop.signal, () => { stop.abort(); return Promise.reject(new Error('x')); });
        expect(answer.error?.failure).toBeUndefined();
    });
});
