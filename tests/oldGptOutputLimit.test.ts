/** The minutes ask for 16384 tokens of answer. A model that cannot give that many refuses the whole request, so the request is lowered. */
import { describe, expect, it } from 'vitest';
import { App } from 'obsidian';
import { CloudLLMService } from '../src/services/cloudService';
import type { AdapterType } from '../src/services/adapters';
import { getModelOutputLimit } from '../src/services/tokenLimits';

const asked = (modelName: string): unknown => {
    const svc = new CloudLLMService({ type: 'openai' as AdapterType, endpoint: 'https://api.openai.com/v1/chat/completions', apiKey: 'k', modelName, language: 'en' }, {} as App);
    const body = (svc as unknown as { buildSummarizeRequestBody(p: string, o: { maxTokens: number }): Record<string, unknown> }).buildSummarizeRequestBody('hi', { maxTokens: 16384 });
    return body.max_tokens ?? body.max_completion_tokens;
};

describe('the answer length asked of an older GPT model', () => {
    it.each([
        ['gpt-4-turbo', 4096], ['gpt-4-turbo-2024-04-09', 4096], ['gpt-4-turbo-preview', 4096], ['gpt-4-0125-preview', 4096], ['gpt-4-1106-preview', 4096],
        ['gpt-3.5-turbo', 4096], ['gpt-3.5-turbo-0125', 4096],
        ['gpt-4o', 16384], ['gpt-4o-mini', 16384], ['gpt-4.1', 16384],
    ])('%s: at most %i', (model, limit) => { expect(asked(model)).toBe(limit); });
    it('the name Azure and OpenRouter use', () => {
        expect(getModelOutputLimit('azure-openai', 'gpt-35-turbo')).toBe(4096);
        expect(getModelOutputLimit('openrouter', 'openai/gpt-4-turbo')).toBe(4096);
    });
});
