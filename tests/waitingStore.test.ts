import { describe, it, expect, vi } from 'vitest';
import { WaitingStore, type WaitingRead } from '../src/services/process/waitingStore';
import type { ProcessGroupResult } from '../src/services/process/processProjection';

const read = (n: number, over: Partial<WaitingRead> = {}): WaitingRead => ({
    groups: [{ group: 'captures', items: Array.from({ length: n }, (_, i) => ({ sourceId: `c${i}`, group: 'captures' as const, title: 't', actions: ['review' as const], route: { type: 'command' as const, id: 'x' } })) }] as ProcessGroupResult[],
    newRecordings: 0, processing: 0, reading: 0, signedOut: false, ...over,
});

function fakeTimers() {
    let next = 1;
    const pending = new Map<number, () => void>();
    return {
        set: (fn: () => void) => { const id = next++; pending.set(id, fn); return id; },
        clear: (id: number) => { pending.delete(id); },
        fire: () => { const all = [...pending.values()]; pending.clear(); for (const f of all) f(); },
        size: () => pending.size,
    };
}
const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('waitingStore', () => {
    it('publishes one snapshot to every subscriber, so page and status item cannot disagree', async () => {
        const timers = fakeTimers();
        const store = new WaitingStore({ read: () => Promise.resolve(read(2)), timers });
        const a = vi.fn(); const b = vi.fn();
        store.subscribe(a); store.subscribe(b);
        store.request({ immediate: true });
        await flush();
        expect(a).toHaveBeenCalledTimes(1);
        expect(a.mock.calls[0][0]).toBe(b.mock.calls[0][0]);
        expect(store.snapshot()?.count).toBe(2);
    });

    it('coalesces requests into one trailing read', async () => {
        const timers = fakeTimers();
        const reader = vi.fn(() => Promise.resolve(read(1)));
        const store = new WaitingStore({ read: reader, timers });
        store.request(); store.request(); store.request();
        expect(reader).not.toHaveBeenCalled();
        expect(timers.size()).toBe(1);
        timers.fire();
        await flush();
        expect(reader).toHaveBeenCalledTimes(1);
    });

    it('a request while a read runs makes exactly one more read, and the newest result wins', async () => {
        const timers = fakeTimers();
        const gates: Array<(r: WaitingRead) => void> = [];
        const reader = vi.fn(() => new Promise<WaitingRead>((res) => { gates.push(res); }));
        const store = new WaitingStore({ read: reader, timers });
        store.request({ immediate: true });
        store.request({ immediate: true });
        store.request({ immediate: true });
        expect(reader).toHaveBeenCalledTimes(1);
        gates[0](read(1));
        await flush();
        expect(reader).toHaveBeenCalledTimes(2);
        gates[1](read(5));
        await flush();
        expect(reader).toHaveBeenCalledTimes(2);
        expect(store.snapshot()?.count).toBe(5);
        expect(store.snapshot()?.revision).toBe(2);
    });

    it('an older result never replaces a newer one', async () => {
        const timers = fakeTimers();
        const store = new WaitingStore({ read: () => Promise.resolve(read(1)), timers });
        store.request({ immediate: true });
        await flush();
        const newer = store.snapshot()!;
        store.publishForTest({ ...newer, revision: newer.revision - 1, count: 99 });
        expect(store.snapshot()?.count).toBe(newer.count);
    });

    it('a read that throws keeps the last numbers and says the list is incomplete', async () => {
        const timers = fakeTimers();
        let fail = false;
        const store = new WaitingStore({ read: () => (fail ? Promise.reject(new Error('boom')) : Promise.resolve(read(3))), timers });
        store.request({ immediate: true });
        await flush();
        fail = true;
        store.request({ immediate: true });
        await flush();
        expect(store.snapshot()?.count).toBe(3);
        expect(store.snapshot()?.complete).toBe(false);
    });

    it('a source that was followed asks for a read, and is released on dispose', async () => {
        const timers = fakeTimers();
        let emit = (): void => undefined;
        let released = 0;
        const store = new WaitingStore({ read: () => Promise.resolve(read(0)), timers });
        store.follow((cb) => { emit = cb; return () => { released++; }; });
        emit();
        expect(timers.size()).toBe(1);
        store.dispose();
        expect(released).toBe(1);
        expect(timers.size()).toBe(0);
        const fn = vi.fn(); store.subscribe(fn);
        store.request({ immediate: true });
        await flush();
        expect(fn).not.toHaveBeenCalled();
    });

    it('a subscriber added late gets the current snapshot at once', async () => {
        const timers = fakeTimers();
        const store = new WaitingStore({ read: () => Promise.resolve(read(4)), timers });
        store.request({ immediate: true });
        await flush();
        const late = vi.fn();
        store.subscribe(late);
        expect(late).toHaveBeenCalledTimes(1);
    });
});
