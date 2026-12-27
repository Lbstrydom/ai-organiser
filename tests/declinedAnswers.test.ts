/**
 * An answer the AI service declines, in the reply shapes of the companies: always a failure that says so, never half an answer as
 * success, and nothing is noted against the key or the job.
 */
vi.mock('obsidian', async () => {
    const mod = await vi.importActual<Record<string, unknown>>('./mocks/obsidian');
    return { ...mod, requestUrl: vi.fn() };
});

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { requestUrl, App } from 'obsidian';
import { isDeclinedHttp, isDeclinedResponse } from '../src/services/adapters/declined';
import { listenToAi } from '../src/services/aiHeard';
import { LocalLLMService } from '../src/services/localService';
import { TaggingMode } from '../src/services/prompts/types';
import type { AdapterType } from '../src/services/adapters';
import { makeService, sseResponse, stubFetch } from './helpers/streamHarness';

const request = requestUrl as unknown as ReturnType<typeof vi.fn>;
const reply = (body: unknown, status = 200): void => {
    request.mockResolvedValue({ status, text: JSON.stringify(body), json: body, headers: {} });
};

const HALF = 'and another column test to see';
const claudeDeclined = (text?: string): unknown => ({
    content: text ? [{ type: 'text', text }] : [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: 'provider words' },
});
const openAiDeclined = (text?: string): unknown => ({ choices: [{ message: { content: text ?? null }, finish_reason: 'content_filter' }] });
const openAiRefusal = { choices: [{ message: { content: null, refusal: 'I cannot help with that.' }, finish_reason: 'stop' }] };

const SHAPES: Array<[string, AdapterType, unknown]> = [
    ['Claude, no text', 'claude', claudeDeclined()],
    ['Claude, half a text', 'claude', claudeDeclined(HALF)],
    ['Azure Claude, half a text', 'azure-claude', claudeDeclined(HALF)],
    ['OpenAI filter, no text', 'openai', openAiDeclined()],
    ['OpenAI filter, half a text', 'openai', openAiDeclined(HALF)],
    ['OpenAI refusal field', 'openai', openAiRefusal],
    ['Gemini, half a text', 'gemini', openAiDeclined(HALF)],
];

let told: unknown[];
let stop: () => void;
beforeEach(() => {
    told = [];
    stop = listenToAi((_use, failure) => told.push(failure));
    request.mockReset();
});
afterEach(() => { stop(); vi.unstubAllGlobals(); });

describe('the detector', () => {
    it('knows the native Gemini forms and a refused prompt', () => {
        expect(isDeclinedResponse({ candidates: [{ finishReason: 'SAFETY' }] })).toBe(true);
        expect(isDeclinedResponse({ candidates: [{ finishReason: 'RECITATION', content: { parts: [{ text: HALF }] } }] })).toBe(true);
        expect(isDeclinedResponse({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } })).toBe(true);
        expect(isDeclinedHttp(400, JSON.stringify({ error: { code: 'content_filter', message: 'filtered' } }))).toBe(true);
    });

    it('leaves every other stop alone', () => {
        for (const reason of ['end_turn', 'stop', 'max_tokens', 'length', 'tool_use', 'pause_turn', 'STOP', 'MAX_TOKENS', 'OTHER']) {
            expect(isDeclinedResponse({ stop_reason: reason, choices: [{ finish_reason: reason, message: { refusal: null } }], candidates: [{ finishReason: reason }] })).toBe(false);
        }
        expect(isDeclinedHttp(400, JSON.stringify({ error: { code: 'invalid_request_error' } }))).toBe(false);
        expect(isDeclinedHttp(200, '{}')).toBe(false);
    });
});

describe.each(SHAPES)('%s', (_name, type, body) => {
    const check = (result: { success: boolean; content?: string; error?: string; declined?: boolean }): void => {
        expect(result.success).toBe(false);
        expect(result.declined).toBe(true);
        expect(result.content).toBeUndefined();
        expect(result.error).toContain('declined');
        expect(result.error).not.toContain('provider words');
        expect(told).toEqual([]);
    };

    it('a text request fails as declined, once', async () => {
        reply(body);
        check(await makeService(type).summarizeText('x'));
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('a picture request fails as declined', async () => {
        reply(body);
        check(await makeService(type).sendMultimodal([{ type: 'image', data: 'AA==', mediaType: 'image/jpeg' }]));
    });

    it('tagging throws the same words', async () => {
        reply(body);
        await expect(makeService(type).analyzeTags('text', [], TaggingMode.GenerateNew, 3)).rejects.toThrow('declined');
        expect(request).toHaveBeenCalledTimes(1);
        expect(told).toEqual([]);
    });
});

describe('a refused prompt (HTTP 400 content_filter)', () => {
    const body = { error: { code: 'content_filter', message: 'provider words' } };

    it('is declined, not a broken job, and is not sent again', async () => {
        reply(body, 400);
        const service = makeService('openai');
        expect(await service.summarizeText('x')).toMatchObject({ success: false, declined: true });
        expect(await service.sendMultimodal([{ type: 'text', text: 'x' }])).toMatchObject({ success: false, declined: true });
        await expect(service.analyzeTags('text', [], TaggingMode.GenerateNew, 3)).rejects.toThrow('declined');
        expect(request).toHaveBeenCalledTimes(3);
        expect(told).toEqual([]);
    });

    it('is declined when the answer was to be streamed', async () => {
        stubFetch(() => new Response(JSON.stringify(body), { status: 400 }));
        expect(await makeService('openai').summarizeTextStream('x', () => undefined)).toMatchObject({ success: false, declined: true });
        expect(told).toEqual([]);
    });
});

const data = (value: unknown): string => `data: ${JSON.stringify(value)}`;
const claudeStream = (text?: string): string[] => [
    ...(text ? [data({ type: 'content_block_delta', delta: { type: 'text_delta', text } })] : []),
    data({ type: 'message_delta', delta: { stop_reason: 'refusal' } }),
];
const openAiStream = (text?: string): string[] => [
    ...(text ? [data({ choices: [{ delta: { content: text } }] })] : []),
    data({ choices: [{ delta: {}, finish_reason: 'content_filter' }] }),
    'data: [DONE]',
];
const STREAMS: Array<[string, AdapterType, (text?: string) => string[]]> = [
    ['Claude', 'claude', claudeStream], ['Azure Claude', 'azure-claude', claudeStream], ['OpenAI', 'openai', openAiStream], ['Gemini', 'gemini', openAiStream],
];

describe.each(STREAMS)('%s stream', (_name, type, lines) => {
    it('with no text is declined, not an empty stream to send again', async () => {
        const sent = stubFetch(() => sseResponse(lines()));
        const result = await makeService(type).summarizeTextStream('x', () => undefined);
        expect(result).toMatchObject({ success: false, declined: true });
        expect(result.partial).toBeUndefined();
        expect(result.code).toBeUndefined();
        expect(sent).toHaveLength(1);
        expect(told).toEqual([]);
    });

    it('with half a text is a cut-off failure', async () => {
        stubFetch(() => sseResponse(lines(HALF)));
        const chunks: string[] = [];
        const result = await makeService(type).summarizeTextStream('x', (c) => chunks.push(c));
        expect(chunks.join('')).toBe(HALF);
        expect(result).toMatchObject({ success: false, declined: true, partial: true });
        expect(result.content).toBeUndefined();
        expect(result.error).toContain('not complete');
        expect(told).toEqual([]);
    });
});

describe('the local service', () => {
    const local = (): LocalLLMService => new LocalLLMService({ endpoint: 'http://localhost:1234', modelName: 'm' } as never, {} as App);

    it('does not pass half a filtered answer as success', async () => {
        reply(openAiDeclined(HALF));
        stubFetch(() => sseResponse([])); // the local service needs a window for its timer
        expect(await local().summarizeText('x')).toMatchObject({ success: false, declined: true });
        expect(told).toEqual([]);
    });

    it('nor when streamed', async () => {
        stubFetch(() => sseResponse(openAiStream(HALF)));
        expect(await local().summarizeTextStream('x', () => undefined)).toMatchObject({ success: false, declined: true, partial: true });
    });
});

describe('an answer that is not declined', () => {
    it('is returned as before', async () => {
        reply({ content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' });
        const result = await makeService('claude').summarizeText('x');
        expect(result).toMatchObject({ success: true, content: 'done' });
        expect(result.declined).toBeUndefined();
        expect(told).toEqual([null]);
    });
});

describe('a stream that breaks after the service declined', () => {
    it('is still declined, and is not sent again', async () => {
        const body = new ReadableStream<Uint8Array>({
            start(c) { c.enqueue(new TextEncoder().encode(claudeStream()[0] + '\n')); },
            pull(c) { c.error(new Error('connection reset')); },
        });
        stubFetch(() => new Response(body, { status: 200 }));
        expect(await makeService('claude').summarizeTextStream('x', () => undefined)).toMatchObject({ success: false, declined: true });
    });
});

describe('a local endpoint that refuses the prompt (HTTP 400 content_filter)', () => {
    it('is asked once and says declined', async () => {
        stubFetch(() => sseResponse([])); // the local service needs a window for its timer
        reply({ error: { code: 'content_filter' } }, 400);
        const service = new LocalLLMService({ endpoint: 'http://localhost:1234', modelName: 'm' } as never, {} as App);
        expect(await service.summarizeText('x')).toMatchObject({ success: false, declined: true });
        expect(request).toHaveBeenCalledTimes(1);
    });
});
