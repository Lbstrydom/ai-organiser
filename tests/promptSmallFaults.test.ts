/** Faults the prompt review found: each was a limit too small to do the job, met without a word. */
import { vi } from 'vitest';

const sent: Array<Record<string, unknown>> = [];
const asked: unknown[] = [];
vi.mock('../src/services/pdfTranslationService', () => ({
    pdfServiceFor: async () => ({
        sendMultimodal: async (_p: unknown, options: unknown) => { asked.push(options); return { success: true, content: 'text' }; },
        dispose: () => undefined,
    }),
}));
vi.mock('obsidian', async () => ({
    ...(await vi.importActual<Record<string, unknown>>('./mocks/obsidian')),
    requestUrl: (o: { body: string }) => {
        sent.push(JSON.parse(o.body) as Record<string, unknown>);
        const answer = { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] };
        return Promise.resolve({ status: 200, text: JSON.stringify(answer), json: answer });
    },
}));

import { App } from 'obsidian';
import { CloudLLMService } from '../src/services/cloudService';
import { ContentExtractionService } from '../src/services/contentExtractionService';
import { buildNoteChatPrompt, noteChatLimit } from '../src/services/prompts/chatPrompts';

describe('chat about a note', () => {
    const note = `${'a'.repeat(30_000)}THE-END`;

    it('sends a long note whole when the model has room', () => {
        const prompt = buildNoteChatPrompt('q', note, 't', '', noteChatLimit(700_000));
        expect(prompt).toContain('THE-END');
        expect(prompt).not.toContain('were not given');
    });

    it('tells the model what it left out when the note does not fit', () => {
        const prompt = buildNoteChatPrompt('q', note, 't', '', noteChatLimit(20_000));
        expect(prompt).not.toContain('THE-END');
        expect(prompt).toContain(`${note.length - 12_000} more characters that you were not given`);
    });
});

describe('the room asked for a picture or PDF answer', () => {
    it('is clamped to what the model allows, so a smaller model is not refused', async () => {
        const service = new CloudLLMService({ type: 'openai', endpoint: 'https://api.openai.com/v1/chat/completions', apiKey: 'test-key', modelName: 'gpt-4o', language: 'en' }, {} as App);
        await service.sendMultimodal([{ type: 'text', text: 'read it' }], { maxTokens: 32_000 });
        const body = sent.at(-1)!;
        expect(body.max_tokens ?? body.max_completion_tokens).toBe(16_384);
    });
});

describe('the text of a PDF', () => {
    it('is given ten minutes, because a long one takes longer than a summary may', async () => {
        const service = new ContentExtractionService({} as App, {} as never, {} as never) as unknown as Record<string, any>;
        service.pdfExtractionConfig = { language: '' };
        service.pdfService = { readPdfAsBase64: async () => ({ success: true, content: { base64Data: '', fileName: 'a.pdf' } }) };
        await service.extractPdfWithMultimodal({ isExternal: false, url: 'a.pdf', displayName: 'a.pdf', resolvedFile: {} });
        expect(asked).toEqual([{ maxTokens: 32_000, timeoutMs: 600_000 }]);
    });
});
