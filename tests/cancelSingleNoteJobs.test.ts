/** Cancel for the single-note jobs: the call returns at once, and the request is told to stop. */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { withStoppableProgress } from '../src/services/progress/withProgress';
import { translateSourceContent } from '../src/commands/translateCommands';

if (typeof (globalThis as { window?: unknown }).window === 'undefined') (globalThis as { window?: unknown }).window = globalThis;

(globalThis as { MutationObserver?: unknown }).MutationObserver ??= class { observe() {} disconnect() {} };

const plugin = {
    busyStatusBarEl: { setText: vi.fn(), addClass: vi.fn(), removeClass: vi.fn() },
    t: { messages: { aiProcessing: 'AI' }, progress: { cancelButton: 'Cancel', cancelled: 'Cancelled', unknownError: 'Unknown' } },
};

describe('a job that can be stopped', () => {
    it('returns at once on Cancel, although no answer has come', async () => {
        const abortController = new AbortController();
        const running = withStoppableProgress({ plugin, initialPhase: { key: 'a' }, resolvePhase: () => 'a', abortController } as never, () => new Promise<string>(() => {}));
        abortController.abort();
        expect(await running).toEqual({ ok: false, error: 'cancelled' });
    });

    it('a translation passes the stop on with the request, and asks for no further part', async () => {
        const stop = new AbortController();
        const summarizeText = vi.fn((_prompt: string, options?: { signal?: AbortSignal }) => {
            expect(options?.signal).toBe(stop.signal);
            stop.abort();
            return Promise.resolve({ success: true, content: 'done' });
        });
        const translating = { llmService: { summarizeText }, settings: { serviceType: 'cloud', cloudServiceType: 'claude' }, withForeground: <T>(run: () => T) => run(), t: plugin.t };
        const long = 'word '.repeat(200000);
        await expect(translateSourceContent(translating as never, long, 'French', 'claude', undefined, undefined, stop.signal)).rejects.toThrow();
        expect(summarizeText).toHaveBeenCalledTimes(1);
    });

    it.each(['translateCommands', 'generateCommands', 'smartNoteCommands', 'flashcardCommands', 'digitisationCommands', 'canvasCommands'])('%s offers Cancel on its AI jobs', (file) => {
        const source = readFileSync(`src/commands/${file}.ts`, 'utf8');
        expect(source).toContain('withStoppableProgress');
        expect(source).not.toMatch(/await withProgress[<(]/);
    });
});
