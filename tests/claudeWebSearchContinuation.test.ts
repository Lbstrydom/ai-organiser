/** The parts of a Claude web search answer that comes in more than one turn are joined, and its sources get their findings. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('obsidian', async () => {
    const mod = await import('./mocks/obsidian');
    return { ...mod, requestUrl: vi.fn(), Platform: { isMobile: false } };
});

vi.mock('../src/services/llmFacade', () => ({
    summarizeText: vi.fn(),
    pluginContext: () => ({ type: 'mock-context' }),
}));

vi.mock('@mozilla/readability', () => ({
    Readability: vi.fn(),
}));

vi.mock('../src/services/prompts/researchPrompts', () => ({
    buildQueryDecompositionPrompt: vi.fn(),
    buildContextualAnswerPrompt: vi.fn(),
    buildResultTriagePrompt: vi.fn(),
    buildSourceExtractionPrompt: vi.fn(),
    buildSynthesisPrompt: vi.fn(),
    PERSPECTIVE_PRESETS: { balanced: [] },
}));

vi.mock('../src/core/settings', () => ({
    resolvePluginPath: vi.fn().mockReturnValue('AI-Organiser/Config'),
    DEFAULT_SETTINGS: {},
}));

vi.mock('../src/utils/minutesUtils', () => ({
    ensureFolderExists: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../src/services/canvas/canvasUtils', () => ({
    generateId: vi.fn().mockReturnValue('abc123def456ghij'),
}));

import { ResearchOrchestrator } from '../src/services/research/researchOrchestrator';
import type { ClaudeWebSearchResponse } from '../src/services/research/researchTypes';

describe('Orchestrator shared helpers', () => {
    let orchestrator: ResearchOrchestrator;

    beforeEach(() => {
        vi.clearAllMocks();
        orchestrator = new ResearchOrchestrator({} as never, { settings: {}, app: {} } as never);
    });

    it('accumulateContinuation merges search results with dedup by URL', () => {
        const prev: ClaudeWebSearchResponse = {
            searchResults: [{ url: 'https://a.com', title: 'A', snippet: '', source: 'web', domain: 'a.com' }],
            synthesis: 'Part 1. ', citations: [], searchCount: 1,
            usage: { inputTokens: 100, outputTokens: 50 }, paused: true, rawContent: [],
        };
        const current: ClaudeWebSearchResponse = {
            searchResults: [
                { url: 'https://a.com', title: 'A Updated', snippet: '', source: 'web', domain: 'a.com' },
                { url: 'https://b.com', title: 'B', snippet: '', source: 'web', domain: 'b.com' },
            ],
            synthesis: 'Part 2.', citations: [], searchCount: 1,
            usage: { inputTokens: 100, outputTokens: 50 }, paused: false, rawContent: [],
        };

        (orchestrator as any).accumulateContinuation(prev, current);

        const urls = current.searchResults.map(r => r.url);
        expect(urls).toContain('https://a.com');
        expect(urls).toContain('https://b.com');
        expect(urls.filter(u => u === 'https://a.com')).toHaveLength(1);
    });

    it('accumulateContinuation prepends synthesis text', () => {
        const prev = { synthesis: 'First. ', citations: [], searchResults: [] } as any;
        const current = { synthesis: 'Second.', citations: [], searchResults: [] } as any;

        (orchestrator as any).accumulateContinuation(prev, current);

        expect(current.synthesis).toBe('First. Second.');
    });

    it('accumulateContinuation merges citations arrays', () => {
        const prev = {
            citations: [{ url: 'https://a.com', title: 'A', citedText: 'Cite 1' }],
            synthesis: '', searchResults: [],
        } as any;
        const current = {
            citations: [{ url: 'https://b.com', title: 'B', citedText: 'Cite 2' }],
            synthesis: '', searchResults: [],
        } as any;

        (orchestrator as any).accumulateContinuation(prev, current);

        expect(current.citations).toHaveLength(2);
        expect(current.citations[0].url).toBe('https://a.com');
        expect(current.citations[1].url).toBe('https://b.com');
    });

    it('buildSourceMetadataMap deduplicates by URL and combines cited text', () => {
        const citations = [
            { url: 'https://a.com', title: 'A', citedText: 'First cite.' },
            { url: 'https://a.com', title: 'A', citedText: 'Second cite.' },
            { url: 'https://b.com', title: 'B', citedText: 'B cite.' },
        ];

        const result = (orchestrator as any).buildSourceMetadataMap(citations);

        expect(result).toHaveLength(2);
        const aEntry = result.find((m: any) => m.url === 'https://a.com');
        expect(aEntry.findings).toContain('First cite.');
        expect(aEntry.findings).toContain('Second cite.');
    });

    it('buildSourceMetadataMap propagates doi/authors/year from searchResults', () => {
        const citations = [
            { url: 'https://arxiv.org/abs/123', title: 'Paper', citedText: 'Finding.' },
        ];
        const searchResults = [
            {
                url: 'https://arxiv.org/abs/123', title: 'Paper', snippet: '', source: 'academic' as const,
                domain: 'arxiv.org', doi: '10.1234/test', authors: ['Smith'], year: 2024,
            },
        ];

        const result = (orchestrator as any).buildSourceMetadataMap(citations, searchResults);

        expect(result).toHaveLength(1);
        expect(result[0].doi).toBe('10.1234/test');
        expect(result[0].authors).toEqual(['Smith']);
        expect(result[0].year).toBe(2024);
    });

    it('buildSourceMetadataMap works without searchResults (backward compatible)', () => {
        const citations = [
            { url: 'https://a.com', title: 'A', citedText: 'Cite.' },
        ];

        const result = (orchestrator as any).buildSourceMetadataMap(citations);

        expect(result).toHaveLength(1);
        expect(result[0].doi).toBeUndefined();
        expect(result[0].authors).toBeUndefined();
    });
});
