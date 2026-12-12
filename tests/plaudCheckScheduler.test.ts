/**
 * The scheduled Plaud check: it lists only, backs off after failures, waits offline and while the page is hidden, and is single-flight.
 */
import { describe, it, expect } from 'vitest';
import { PlaudCheckScheduler, type PlaudCheckHost } from '../src/services/plaudImport/plaudCheckScheduler';
import { err, ok } from '../src/core/result';
import { AUTO_FETCH_INTERVAL_MINS, normaliseAutoFetchMins } from '../src/core/intervalOptions';

function rig(overrides: Partial<PlaudCheckHost> = {}) {
    let now = 1_000_000;
    const timers: Array<() => void> = [];
    const calls = { check: 0 };
    const host: PlaudCheckHost = {
        clock: { now: () => now, setInterval: (fn) => { timers.push(fn); return timers.length; }, clearInterval: () => undefined },
        enabled: () => true,
        intervalMins: () => 60,
        canRun: () => true,
        online: () => true,
        check: async () => { calls.check++; return ok(3); },
        ...overrides,
    };
    return { host, calls, timers, advance: (ms: number) => { now += ms; }, scheduler: new PlaudCheckScheduler(host) };
}

describe('PlaudCheckScheduler', () => {
    it('a manual check records the count and no failure', async () => {
        const r = rig();
        const res = await r.scheduler.checkNow();
        expect(res).toEqual(ok(3));
        expect(r.scheduler.status).toMatchObject({ newCount: 3, code: null, state: 'idle' });
    });

    it('a failed check keeps its code sticky and a later success clears it', async () => {
        let fail = true;
        const r = rig({ check: async () => (fail ? err('plaud-check-failed') : ok(0)) });
        expect((await r.scheduler.checkNow()).ok).toBe(false);
        expect(r.scheduler.status.code).toBe('plaud-check-failed');
        fail = false;
        await r.scheduler.checkNow();
        expect(r.scheduler.status.code).toBeNull();
    });

    it('is single-flight: a second manual check while one runs is refused', async () => {
        let release: () => void = () => undefined;
        const r = rig({ check: () => new Promise((res) => { release = () => res(ok(1)); }) });
        const first = r.scheduler.checkNow();
        const second = await r.scheduler.checkNow();
        expect(second).toEqual(err('plaud-busy'));
        release();
        await first;
    });

    it('does not run while offline and says so', async () => {
        const r = rig({ online: () => false });
        r.scheduler.start();
        await Promise.resolve();
        expect(r.calls.check).toBe(0);
        expect(r.scheduler.status.state).toBe('offline');
    });

    it('does not run when the host says no (hidden page, busy, other device)', async () => {
        const r = rig({ canRun: () => false });
        r.scheduler.start();
        await Promise.resolve();
        expect(r.calls.check).toBe(0);
    });

    it('does not run when the setting is off', async () => {
        const r = rig({ enabled: () => false });
        r.scheduler.start();
        await r.scheduler.wake();
        expect(r.calls.check).toBe(0);
    });
});

describe('interval options', () => {
    it('offers the six values and falls back to an hour for anything else', () => {
        expect([...AUTO_FETCH_INTERVAL_MINS]).toEqual([30, 60, 120, 360, 720, 1440]);
        expect(normaliseAutoFetchMins(120)).toBe(120);
        expect(normaliseAutoFetchMins(45)).toBe(60);
        expect(normaliseAutoFetchMins('60')).toBe(60);
        expect(normaliseAutoFetchMins(undefined)).toBe(60);
    });
});
