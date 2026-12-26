/** Every way an AI job reaches a model gives back words a person can act on, for every way it can fail. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeService, stubFetch } from './helpers/streamHarness';
import { summarizeTextStream } from '../src/services/llmFacade';

// One stubbed answer for both doors: Obsidian's requestUrl and the streaming fetch.
const net = vi.hoisted(() => ({ answer: (): Response => new Response('') }));
vi.mock('obsidian', async importOriginal => ({
    ...await importOriginal<Record<string, unknown>>(),
    requestUrl: async () => {
        const r = net.answer();
        const text = await r.text();
        return { status: r.status, text, headers: {}, json: (() => { try { return JSON.parse(text); } catch { return {}; } })() };
    },
}));

const CAUSES: Array<[string, () => Response]> = [
    ['a wrong key', () => new Response('{"error":{"message":"invalid x-api-key"}}', { status: 401 })],
    ['a limit', () => new Response('rate_limit_error', { status: 429 })],
    ['no network', () => { throw new TypeError('Failed to fetch'); }],
    ['too slow', () => { throw new Error('Request timed out'); }],
];

const JOBS = {
    stream: (s: ReturnType<typeof makeService>) => summarizeTextStream({ llmService: s, settings: {} } as never, 'p', () => undefined),
    text: (s: ReturnType<typeof makeService>) => s.summarizeText('p'),
    tags: (s: ReturnType<typeof makeService>) => s.analyzeTags('p', [], 'generate-new' as never, 3),
    files: (s: ReturnType<typeof makeService>) => s.sendMultimodal([{ type: 'text', text: 'p' }]),
};

describe('a failed AI job', () => {
    afterEach(() => { vi.unstubAllGlobals(); });

    it.each(CAUSES)('%s: no job shows a code or a provider\'s words', async (_cause, answer) => {
        for (const [job, run] of Object.entries(JOBS)) {
            net.answer = answer;
            stubFetch(answer);
            // Tagging throws; the other jobs answer. Both reach the person.
            const result = await (run(makeService('claude', 'claude-x')) as Promise<{ success: boolean; error?: string }>)
                .catch((e: Error) => ({ success: false, error: e.message }));
            expect(result.success, job).toBe(false);
            expect(result.error, job).not.toMatch(/unknown error|HTTP|Failed to fetch|x-api-key|rate_limit/i);
            expect((result.error ?? '').split('. ').length, `${job}: ${result.error}`).toBeGreaterThan(1);
        }
    }, 60_000);
});
