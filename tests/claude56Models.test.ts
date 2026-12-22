import { describe, it, expect, vi } from 'vitest';

vi.mock('obsidian', async () => {
    const mod = await import('./mocks/obsidian');
    return { ...mod, requestUrl: vi.fn() };
});

import { requestUrl } from 'obsidian';
import { ClaudeWebSearchAdapter } from '../src/services/research/adapters/claudeWebSearchAdapter';
import { computeAvailableModelIds, resolveModelOverride } from '../src/services/cloudService';
import { PROVIDER_DEFAULT_MODEL } from '../src/services/adapters/providerRegistry';
import {
    bedrockToClaudeModelId, claudeAlwaysThinkingParams, claudeMinCacheableTokens,
    claudePricePerMTok, claudeSupportsAdaptiveThinking, claudeThinkingAlwaysOn,
} from '../src/services/adapters/modelCapabilities';

describe('direct Claude runs on Opus and Sonnet 5.6', () => {
    const ids = computeAvailableModelIds('claude');

    it('resolves the latest names to 5.6', () => {
        expect(resolveModelOverride('claude', 'latest-opus', ids)).toBe('claude-opus-5-6');
        expect(resolveModelOverride('claude', 'latest-sonnet', ids)).toBe('claude-sonnet-5-6');
    });

    it.each([[undefined, 'claude-sonnet-5-6'], ['latest-opus', 'claude-opus-5-6']])('web search with %s sends %s', async (model, expected) => {
        const send = requestUrl as unknown as ReturnType<typeof vi.fn>;
        send.mockReset().mockResolvedValue({ status: 200, headers: {}, text: '', json: { content: [{ type: 'text', text: 'ok' }] } });
        await new ClaudeWebSearchAdapter(async () => 'k', { model }).searchAndSynthesize('question');
        expect(JSON.parse((send.mock.calls[0][0] as { body: string }).body).model).toBe(expected);
    });

    it('keeps a hand-picked model', () => {
        expect(resolveModelOverride('claude', 'claude-opus-4-7', ids)).toBe('claude-opus-4-7');
        expect(ids).toEqual(expect.arrayContaining(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-sonnet-4-6']));
    });

    it('defaults Bedrock to Sonnet 5.6', () => {
        expect(bedrockToClaudeModelId(PROVIDER_DEFAULT_MODEL.bedrock)).toBe('claude-sonnet-5-6');
    });

    it.each(['claude-opus-5-6', 'claude-sonnet-5-6'])('%s: thinking, effort, cache minimum', (id) => {
        expect(claudeSupportsAdaptiveThinking(id)).toBe(true);
        expect(claudeThinkingAlwaysOn(id)).toBe(true);
        expect(claudeAlwaysThinkingParams(id, 1024)).toEqual({ output_config: { effort: 'low' }, max_tokens: 4096 });
        expect(claudeMinCacheableTokens(id)).toBe(512);
    });

    it('prices them', () => {
        expect(claudePricePerMTok('claude-opus-5-6')).toEqual({ input: 4, output: 20 });
        expect(claudePricePerMTok('claude-sonnet-5-6')).toEqual({ input: 2, output: 10 });
    });
});
