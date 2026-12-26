/** Note text for search goes to the address that was set for the company, never past it to the default one. */
import { describe, it, expect, vi } from 'vitest';

const sent = vi.hoisted(() => vi.fn(async () => ({ status: 200, text: '', headers: {}, json: { data: [{ index: 0, embedding: [1] }] } })));
vi.mock('obsidian', async () => ({ ...await import('./mocks/obsidian'), requestUrl: sent }));

import AIOrganiserPlugin from '../src/main';
import { createEmbeddingServiceFromSettings } from '../src/services/embeddings/embeddingServiceFactory';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';

async function addressUsed(over: Partial<AIOrganiserSettings>): Promise<string> {
    const settings = { ...structuredClone(DEFAULT_SETTINGS), featureFlags: {}, serviceType: 'cloud', embeddingProvider: 'openai', ...over } as AIOrganiserSettings;
    const { service } = await createEmbeddingServiceFromSettings(settings, 'key-of-the-test');
    sent.mockClear();
    await service!.generateEmbedding('a note');
    return (sent.mock.calls[0] as unknown as [{ url: string }])[0].url;
}

describe('where search sends text', () => {
    it.each([
        ['openai', 'https://proxy.example.test/v1/chat/completions', 'https://proxy.example.test/v1/embeddings'],
        ['openai', 'https://proxy.example.test/v1/', 'https://proxy.example.test/v1/embeddings'],
        ['openai', 'http://127.0.0.1:8080/v1/responses', 'http://127.0.0.1:8080/v1/embeddings'],
        ['openrouter', 'https://proxy.example.test/api/v1/chat/completions', 'https://proxy.example.test/api/v1/embeddings'],
        ['openai', 'https://proxy.example.test/v1/chat/completions?tenant=a', 'https://proxy.example.test/v1/embeddings?tenant=a'],
    ] as const)('%s set to %s', async (company, set, used) => {
        expect(await addressUsed({ cloudServiceType: company, embeddingProvider: company, cloudEndpoint: set })).toBe(used);
    });

    it('goes to the company when no other address is set, or the main AI is another one', async () => {
        const openai = 'https://api.openai.com/v1/embeddings';
        expect(await addressUsed({ cloudServiceType: 'openai', cloudEndpoint: 'https://api.openai.com/v1/chat/completions' })).toBe(openai);
        expect(await addressUsed({ cloudServiceType: 'openai', cloudEndpoint: '' })).toBe(openai);
        expect(await addressUsed({ cloudServiceType: 'claude', cloudEndpoint: 'https://proxy.example.test/v1/messages' })).toBe(openai);
    });
});

describe('a changed address', () => {
    it('counts as a change, so the search service is built again', () => {
        const mark = (cloudEndpoint: string, cloudServiceType = 'openai') =>
            (AIOrganiserPlugin.prototype as unknown as { embeddingCredentialOf(k: string, s: unknown): string })
                .embeddingCredentialOf('k', { ...structuredClone(DEFAULT_SETTINGS), cloudServiceType, cloudEndpoint });
        const standard = mark('');
        expect(mark('https://proxy.example.test/v1')).not.toBe(standard);
        expect(mark('https://api.openai.com/v1/chat/completions')).toBe(standard);
        expect(mark('https://proxy.example.test/v1', 'claude')).toBe(standard);
    });
});
