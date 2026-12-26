// @vitest-environment happy-dom
/**
 * A cut-off translation is never returned as finished: it is asked for again with more room,
 * translated from the text in parts, or reported with what to do next.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const requestUrlMock = vi.hoisted(() => vi.fn());
vi.mock('obsidian', async () => ({ ...await import('./mocks/obsidian'), requestUrl: requestUrlMock }));

const extract = vi.hoisted(() => ({ fromUrl: vi.fn() }));
vi.mock('../src/services/documentExtractionService', () => ({
    DocumentExtractionService: class {
        extractFromUrl = extract.fromUrl;
        extractText = vi.fn(async () => ({ success: false }));
    },
}));

const summarize = vi.hoisted(() => vi.fn());
vi.mock('../src/services/llmFacade', () => ({ summarizeText: summarize, pluginContext: () => ({}) }));

import { translatePdfWithLLM } from '../src/services/pdfTranslationService';
import { translateSourceContent, extractAndTranslatePdf } from '../src/commands/translateCommands';
import { CloudLLMService } from '../src/services/cloudService';
import { getModelOutputLimit } from '../src/services/tokenLimits';
import { describeError, formatGuidance } from '../src/core/friendlyErrors';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { en } from '../src/i18n/en';

const pdf = { base64Data: 'AA==' } as never;
const tooLong = formatGuidance(describeError(en, 'translation-truncated'));
const FULL = getModelOutputLimit('claude', 'claude-main');

const done = { success: true, content: 'whole translation' };
const cut = { success: true, content: 'only the sta', truncated: true, outputBudget: 4096 };

function plugin(overrides: Partial<AIOrganiserSettings> = {}, send = vi.fn()) {
    const settings: AIOrganiserSettings = {
        ...structuredClone(DEFAULT_SETTINGS),
        serviceType: 'cloud', cloudServiceType: 'claude', cloudModel: 'claude-main', cloudApiKey: 'k', ...overrides,
    };
    return {
        send,
        plugin: {
            settings, t: en, app: {}, llmService: { sendMultimodal: send },
            withForeground: (fn: () => unknown) => fn(),
            secretStorageService: { isAvailable: () => false, getSecret: () => Promise.resolve(null) },
        } as never,
    };
}

beforeEach(() => { vi.restoreAllMocks(); requestUrlMock.mockReset(); summarize.mockReset(); extract.fromUrl.mockReset(); });

describe.each([
    ['main service', false],
    ['temporary PDF service', true],
])('translatePdfWithLLM on the %s', (_name, temporary) => {
    function setup(...replies: Array<Record<string, unknown>>) {
        const send = vi.fn();
        for (const r of replies) send.mockResolvedValueOnce(r);
        if (!temporary) return plugin({}, send);
        vi.spyOn(CloudLLMService.prototype, 'sendMultimodal').mockImplementation(send);
        // A main provider without PDF support: the Claude key builds a temporary service.
        return { plugin: plugin({ cloudServiceType: 'openai', providerSettings: { claude: { apiKey: 'c' } } as never }).plugin, send };
    }

    it('sends a short PDF once, as before', async () => {
        const { plugin: p, send } = setup(done);
        expect(await translatePdfWithLLM(p, pdf, 'p')).toEqual(done);
        expect(send.mock.calls.map(c => c[1])).toEqual([{ maxTokens: 4096 }]);
    });

    it('asks again with the full output limit when the reply is cut off', async () => {
        const { plugin: p, send } = setup(cut, done);
        expect(await translatePdfWithLLM(p, pdf, 'p')).toEqual(done);
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[1][1]).toEqual({ maxTokens: FULL, timeoutMs: 600_000 });
        expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
    });

    it.each([
        ['is cut off again', cut],
        ['runs out of time', { success: false, error: 'The AI took too long.', timedOut: true }],
    ])('returns no text when the second reply %s', async (_label, second) => {
        const { plugin: p } = setup(cut, second);
        const result = await translatePdfWithLLM(p, pdf, 'p');
        expect(result).toMatchObject({ success: false, code: 'translation-truncated' });
        expect(result.content).toBeUndefined();
    });

    it('keeps the reason when the second request fails for something else', async () => {
        const failure = { success: false, error: 'rate limit' };
        const { plugin: p } = setup(cut, failure);
        expect(await translatePdfWithLLM(p, pdf, 'p')).toEqual(failure);
    });

    it('does not repeat a request that already had the full limit', async () => {
        const { plugin: p, send } = setup({ ...cut, outputBudget: FULL });
        expect((await translatePdfWithLLM(p, pdf, 'p')).code).toBe('translation-truncated');
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('passes any other failure through', async () => {
        const failure = { success: false, error: 'maximum of 100 PDF pages' };
        const { plugin: p, send } = setup(failure);
        expect(await translatePdfWithLLM(p, pdf, 'p')).toEqual(failure);
        expect(send).toHaveBeenCalledTimes(1);
    });
});

describe('a second request that runs out of time in the real service', () => {
    it('is reported as too long, whatever the words are', async () => {
        vi.useFakeTimers();
        const real = new CloudLLMService({ type: 'claude', endpoint: 'https://example.test', apiKey: 'k', modelName: 'claude-main' }, {} as never);
        const { plugin: p } = plugin({}, vi.fn((...args: Parameters<CloudLLMService['sendMultimodal']>) => real.sendMultimodal(...args)));
        requestUrlMock
            .mockResolvedValueOnce({ status: 200, text: JSON.stringify({ content: [{ type: 'text', text: 'start' }], stop_reason: 'max_tokens' }), headers: {} })
            .mockReturnValue(new Promise(() => {}));
        const made = translatePdfWithLLM(p, pdf, 'p');
        await vi.advanceTimersByTimeAsync(30 * 60_000);
        expect(await made).toMatchObject({ success: false, code: 'translation-truncated' });
        vi.useRealTimers();
    });
});

describe('the service reports a cut-off reply', () => {
    const service = (type: 'claude' | 'gemini') => new CloudLLMService(
        { type, endpoint: 'https://example.test', apiKey: 'k', modelName: `${type}-main` }, {} as never);
    const reply = (body: unknown) => requestUrlMock.mockResolvedValue({ status: 200, text: JSON.stringify(body), headers: {} });
    const parts = [{ type: 'text' as const, text: 'p' }];

    it.each([
        ['claude', { content: [{ type: 'text', text: 'start' }], stop_reason: 'max_tokens' }],
        ['gemini', { choices: [{ message: { content: 'start' }, finish_reason: 'length' }] }],
    ] as const)('%s, on both request kinds', async (type, body) => {
        reply(body);
        const s = service(type);
        expect(await s.sendMultimodal(parts, { maxTokens: 4096 }))
            .toMatchObject({ success: true, content: 'start', truncated: true, outputBudget: 4096 });
        expect(await s.summarizeText('p')).toMatchObject({ success: true, truncated: true });
        await s.dispose();
    });

    it.each(['max_tokens', 'model_context_window_exceeded'])('also when no text came back (%s)', async (reason) => {
        reply({ content: [{ type: 'thinking' }], stop_reason: reason });
        const s = service('claude');
        expect(await s.sendMultimodal(parts)).toMatchObject({ success: false, truncated: true });
        expect(await s.summarizeText('p')).toMatchObject({ success: false, truncated: true });
        await s.dispose();
    });

    it('adds nothing to a finished reply', async () => {
        reply({ content: [{ type: 'text', text: 'all' }], stop_reason: 'end_turn' });
        const s = service('claude');
        expect(await s.sendMultimodal(parts)).toEqual({ success: true, content: 'all' });
        expect(await s.summarizeText('p')).not.toHaveProperty('truncated');
        await s.dispose();
    });
});

/** Replies are cut off whenever the chunk in the prompt is longer than `fits`; otherwise it is echoed. */
function modelThatFits(fits: number) {
    summarize.mockImplementation(async (_ctx: unknown, prompt: string) => {
        const chunk = prompt.split('<content_to_translate>\n')[1].split('\n</content_to_translate>')[0];
        return chunk.length > fits
            ? { success: true, content: chunk.slice(0, fits), truncated: true }
            : { success: true, content: chunk };
    });
}
const paragraphs = Array.from({ length: 8 }, (_, i) => `Paragraph ${i} ${'word '.repeat(100)}end.`).join('\n\n');

describe('text translation', () => {
    it('halves a cut-off chunk until it all fits, losing nothing', async () => {
        modelThatFits(1200);
        expect(await translateSourceContent(plugin().plugin, paragraphs, 'Dutch', 'claude')).toBe(paragraphs);
        expect(summarize.mock.calls.length).toBeGreaterThan(1);
    });

    it('says what to do when even small parts are cut off', async () => {
        modelThatFits(10);
        await expect(translateSourceContent(plugin().plugin, paragraphs, 'Dutch', 'claude')).rejects.toThrow(tooLong);
        // One request per level of halving, then it stops.
        expect(summarize).toHaveBeenCalledTimes(4);
    });

    it('sends a short text once', async () => {
        modelThatFits(1000);
        expect(await translateSourceContent(plugin().plugin, 'short', 'Dutch', 'claude')).toBe('short');
        expect(summarize).toHaveBeenCalledTimes(1);
    });
});

describe('a PDF too long for one multimodal reply', () => {
    const pdfService = { readExternalPdfAsBase64: vi.fn(async () => ({ success: true, content: pdf })) } as never;
    const run = () => extractAndTranslatePdf(
        plugin({}, vi.fn().mockResolvedValue(cut)).plugin, pdfService, 'https://x.test/a.pdf', false, 'Dutch', 'claude');

    it('is translated from its text in parts', async () => {
        modelThatFits(100_000);
        extract.fromUrl.mockResolvedValue({ success: true, text: paragraphs });
        expect(await run()).toMatchObject({ success: true, translation: paragraphs });
    });

    it.each([
        ['has no text', { success: false }],
        ['has only stray text', { success: true, text: 'page 1' }],
    ])('reports what to do when it %s', async (_label, extracted) => {
        extract.fromUrl.mockResolvedValue(extracted);
        const result = await run();
        expect(result).toMatchObject({ success: false, error: tooLong });
        expect(result.translation).toBeUndefined();
        expect(summarize).not.toHaveBeenCalled();
    });
});
