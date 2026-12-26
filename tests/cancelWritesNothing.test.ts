/** After Cancel nothing is written and nothing more is sent. */
import { describe, it, expect, vi } from 'vitest';
const wrote = vi.hoisted(() => vi.fn(() => Promise.resolve({ success: true })));
vi.mock('../src/services/canvas/canvasUtils', async (real) => ({ ...(await real<object>()), writeCanvasFile: wrote, openCanvasFile: vi.fn() }));
import { buildClusterBoard } from '../src/services/canvas/clusterBoard';
import { withStoppableProgress } from '../src/services/progress/withProgress';

if (typeof (globalThis as { window?: unknown }).window === 'undefined') (globalThis as { window?: unknown }).window = globalThis;
(globalThis as { MutationObserver?: unknown }).MutationObserver ??= class { observe() {} disconnect() {} };

describe('a stopped job', () => {
    it('writes no cluster board', async () => {
        const stop = new AbortController();
        stop.abort();
        const app = { metadataCache: { getFileCache: () => null } };
        const result = await buildClusterBoard(app as never, {} as never, { tag: 't', files: [{ basename: 'a', path: 'a.md', parent: { name: 'x' } }] as never, canvasFolder: 'C', openAfterCreate: false, useLLMClustering: false, language: '', signal: stop.signal });
        expect(result.success).toBe(false);
        expect(wrote).not.toHaveBeenCalled();
    });

    it('is not started when Cancel came first', async () => {
        const abortController = new AbortController();
        abortController.abort();
        const work = vi.fn(() => Promise.resolve('done'));
        const plugin = { busyStatusBarEl: { setText: vi.fn(), addClass: vi.fn(), removeClass: vi.fn() }, t: { messages: { aiProcessing: 'AI' }, progress: { cancelled: 'Cancelled' } } };
        const r = await withStoppableProgress({ plugin, initialPhase: { key: 'a' }, resolvePhase: () => 'a', abortController } as never, work);
        expect(r).toEqual({ ok: false, error: 'cancelled' });
        expect(work).not.toHaveBeenCalled();
    });
});
