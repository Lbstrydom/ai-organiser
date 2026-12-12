import { describe, it, expect, vi } from 'vitest';
import { VisualLaneGuard, type LaneFlight } from '../src/services/visualEmbedding/visualLaneGuard';

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((res) => { resolve = res; });
    return { promise, resolve };
}

/** A lane whose start awaits a gate, owns one resource, then publishes if still current. */
function harness() {
    const state = { enabled: true, published: 0, disposed: [] as string[], starts: 0 };
    const gates: Array<ReturnType<typeof deferred>> = [];
    let current = 0;
    const guard = new VisualLaneGuard({
        shouldRun: () => state.enabled,
        isPublished: () => state.published > 0,
        start: async (flight: LaneFlight) => {
            const n = ++state.starts;
            flight.own(() => { state.disposed.push(`flight${n}`); });
            const gate = deferred();
            gates.push(gate);
            current = gates.length - 1;
            await gate.promise;
            if (!flight.isCurrent() || !state.enabled) return;
            state.published++;
            flight.markPublished();
        },
    });
    return { guard, state, gates, release: (i = current) => gates[i].resolve() };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('VisualLaneGuard', () => {
    it('on then off before load resolves: nothing published, resources disposed', async () => {
        const h = harness();
        const init = h.guard.init();
        h.guard.teardown();
        h.state.enabled = false;
        h.release();
        await init;
        expect(h.state.published).toBe(0);
        expect(h.state.disposed).toEqual(['flight1']);
    });

    it('on, off, on: exactly one lane, from the last flight; the first flight is disposed', async () => {
        const h = harness();
        const first = h.guard.init();
        h.guard.teardown();
        const second = h.guard.init(); // waits for flight 1 to settle
        await tick();
        expect(h.state.starts).toBe(1); // not reused across epochs, not started yet
        h.release(0);
        await first;
        await tick();
        expect(h.state.starts).toBe(2);
        h.release(1);
        await second;
        expect(h.state.published).toBe(1);
        expect(h.state.disposed).toEqual(['flight1']);
    });

    it('two inits in the same epoch share one flight', async () => {
        const h = harness();
        const a = h.guard.init();
        const b = h.guard.init();
        h.release();
        await Promise.all([a, b]);
        expect(h.state.starts).toBe(1);
        expect(h.state.published).toBe(1);
    });

    it('teardown with nothing running is a no-op', () => {
        const h = harness();
        expect(() => h.guard.teardown()).not.toThrow();
        expect(h.state.starts).toBe(0);
    });

    it('a failing flight disposes its resources, publishes nothing and the next init succeeds', async () => {
        const state = { disposed: 0, published: 0, fail: true };
        const guard = new VisualLaneGuard({
            shouldRun: () => true,
            isPublished: () => state.published > 0,
            start: async (flight) => {
                flight.own(() => { state.disposed++; });
                if (state.fail) throw new Error('load rejected');
                state.published++;
                flight.markPublished();
            },
        });
        await guard.init();
        expect(state).toMatchObject({ disposed: 1, published: 0 });
        state.fail = false;
        await guard.init();
        expect(state.published).toBe(1);
    });

    it('an obsolete flight reconciles: the feature is still on, so a fresh lane is started', async () => {
        const h = harness();
        const first = h.guard.init();
        h.guard.teardown(); // epoch moved, but the feature stays enabled and nobody calls init again
        h.release(0);
        await first;
        await tick();
        expect(h.state.starts).toBe(2);
        h.release(1);
        await tick();
        expect(h.state.published).toBe(1);
    });

    it('disposes in reverse order and survives a throwing disposer', async () => {
        const order: string[] = [];
        const gate = deferred();
        const guard = new VisualLaneGuard({
            shouldRun: () => false,
            isPublished: () => false,
            start: async (flight) => {
                flight.own(() => { order.push('a'); });
                flight.own(() => { throw new Error('x'); });
                flight.own(() => { order.push('c'); });
                await gate.promise;
            },
        });
        const run = guard.init();
        guard.teardown();
        gate.resolve();
        await run;
        expect(order).toEqual(['c', 'a']);
    });

    it('an init waiting behind an obsolete flight does not start once the feature is off again', async () => {
        const h = harness();
        const first = h.guard.init();
        h.guard.teardown();
        const waiting = h.guard.init();
        h.guard.teardown();
        h.state.enabled = false;
        h.release(0);
        await Promise.all([first, waiting]);
        await tick();
        expect(h.state.starts).toBe(1);
        expect(h.state.published).toBe(0);
    });

    it('stop() is terminal: no flight starts or reconciles afterwards', async () => {
        const h = harness();
        const first = h.guard.init();
        h.guard.stop(); // unload while the feature setting is still on
        h.release(0);
        await first;
        await tick();
        await h.guard.init();
        expect(h.state.starts).toBe(1);
        expect(h.state.published).toBe(0);
        expect(h.state.disposed).toEqual(['flight1']);
    });

    it('an already published lane starts no flight', async () => {
        const start = vi.fn(async () => {});
        const guard = new VisualLaneGuard({ shouldRun: () => true, isPublished: () => true, start });
        await guard.init();
        expect(start).not.toHaveBeenCalled();
    });
});
