/** A failed AI job says what is wrong and what to do, whatever the job got back. */
import { describe, expect, it } from 'vitest';
import { AiRequestError, aiErrorText, aiFailureOf } from '../src/services/aiFailure';
import { TruncatedOutputError } from '../src/services/adapters/truncation';

describe('aiErrorText', () => {
    it.each([
        ['a wrong key', 'HTTP error 401: invalid x-api-key', 'did not accept the key'],
        ['no key', 'API key is required for Claude', 'no key for your AI'],
        ['no network', 'net::ERR_INTERNET_DISCONNECTED', 'connection'],
        ['nothing running', 'net::ERR_CONNECTION_REFUSED', 'connection'],
        ['a limit', 'HTTP error 429: rate_limit_error', 'try again'],
        ['too slow', 'Request timed out', 'took too long'],
        ['cut off', new TruncatedOutputError('cut'), 'cut off'],
        ['a failed request', new AiRequestError('raw provider words', 'key-refused'), 'did not accept the key'],
        ['nothing at all', '', 'try'],
        ['no reason', undefined, 'try'],
        ['the words of no reason', new Error('Unknown error'), 'try'],
        ['a broken answer', new SyntaxError('Unexpected token < in JSON at position 0'), 'try'],
        ['a browser network fault', new Error('NetworkError when attempting to fetch resource.'), 'connection'],
    ])('%s', (_name, given, words) => {
        const said = aiErrorText(given);
        expect(said.toLowerCase()).toContain(words.toLowerCase());
        expect(said).not.toMatch(/unknown error|HTTP|net::|raw provider/i);
    });

    it('leaves a stop and the plugin\'s own sentences as they are', () => {
        expect(aiErrorText('Aborted')).toBe('Aborted');
        expect(aiErrorText('Set up your Azure endpoint in the settings.')).toBe('Set up your Azure endpoint in the settings.');
    });

    it('says the same when it is asked twice', () => {
        for (const raw of ['HTTP error 401: x', 'API key is required for Claude', 'Request timed out', 'net::ERR_FAILED']) {
            expect(aiErrorText(aiErrorText(raw))).toBe(aiErrorText(raw));
        }
    });
});

describe('a wrong Gemini key', () => {
    it('is a key that was refused, although the status is 400', () => {
        expect(aiFailureOf(400, '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key."}}')).toBe('key-refused');
        expect(aiFailureOf(400, 'Please pass a valid API key')).toBe('key-refused');
    });
});
