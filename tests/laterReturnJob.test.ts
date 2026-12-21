/** The return job's timers and notices, with fake timers and `returnDue` replaced: startup, 30 minutes, page open, overlap, owner change, unload. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';

vi.stubGlobal('window', globalThis);
const notices: string[] = [];
vi.mock('obsidian', async () => {
    const m = await import('./mocks/obsidian');
    class Notice { constructor(text: unknown) { notices.push(String(text)); } hide(): void { /* no-op */ } }
    return { ...m, Notice };
});
const returnDueMock = vi.fn();
vi.mock('../src/services/filing/laterFolder', () => ({ RETURN_FAILED: 'later-return-failed', returnDue: (...a: unknown[]) => returnDueMock(...a) }));

import { LaterReturnJob, RETURN_EVERY_MS, RETURN_START_DELAY_MS } from '../src/services/filing/laterReturn';
import { getTranslations } from '../src/i18n';

const empty = () => ({ items: [] as string[], errors: [] as Array<{ source: string; error: string }>, warnings: [], isPartial: false });
let intervals: number[];
const plugin = () => ({ t: getTranslations('en'), registerInterval: (id: number) => { intervals.push(id); return id; } }) as never;
let clock = new Date('2026-12-21T09:00:00').getTime();

beforeEach(() => { vi.useFakeTimers(); returnDueMock.mockReset(); returnDueMock.mockResolvedValue(empty()); notices.length = 0; intervals = []; clock = new Date('2026-12-21T09:00:00').getTime(); });
afterEach(() => { vi.useRealTimers(); });

describe('the return job', () => {
    it('runs once at start-up plus 10 seconds, then every 30 minutes', async () => {
        const job = new LaterReturnJob(plugin(), () => clock);
        job.start();
        expect(returnDueMock).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(RETURN_START_DELAY_MS - 1);
        expect(returnDueMock).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(returnDueMock).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(RETURN_EVERY_MS - RETURN_START_DELAY_MS);
        expect(returnDueMock).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(RETURN_EVERY_MS);
        expect(returnDueMock).toHaveBeenCalledTimes(3);
        expect(intervals).toHaveLength(1);
        job.stop();
    });

    it('opening the waiting page runs it now (run), and an overlapping trigger does nothing', async () => {
        let finish!: (v: unknown) => void;
        returnDueMock.mockReturnValueOnce(new Promise((r) => { finish = r; }));
        const job = new LaterReturnJob(plugin(), () => clock);
        const first = job.run();
        expect(job.isRunning()).toBe(true);
        await job.run();
        expect(returnDueMock).toHaveBeenCalledTimes(1);
        finish(empty());
        await first;
        expect(job.isRunning()).toBe(false);
        await job.run();
        expect(returnDueMock).toHaveBeenCalledTimes(2);
    });

    it('unload cancels the start-up timer and the interval, and stops a run in progress before its next note', async () => {
        const job = new LaterReturnJob(plugin(), () => clock);
        job.start();
        job.stop();
        await vi.advanceTimersByTimeAsync(RETURN_EVERY_MS * 3);
        expect(returnDueMock).not.toHaveBeenCalled();
        await job.run();
        expect(returnDueMock).not.toHaveBeenCalled();

        const live = new LaterReturnJob(plugin(), () => clock);
        let ctl!: { stopped(): boolean };
        returnDueMock.mockImplementationOnce(async (_p: unknown, _n: unknown, c: { stopped(): boolean }) => { ctl = c; return empty(); });
        await live.run();
        expect(ctl.stopped()).toBe(false);
        live.stop();
        expect(ctl.stopped()).toBe(true);
    });

    it('says how many came back, once; nothing for zero', async () => {
        const job = new LaterReturnJob(plugin(), () => clock);
        await job.run();
        expect(notices).toEqual([]);
        returnDueMock.mockResolvedValue({ ...empty(), items: ['0 Inbox/a.md', '0 Inbox/b.md'] });
        await job.run();
        expect(notices).toEqual(['2 notes came back to the inbox.']);
        returnDueMock.mockResolvedValue({ ...empty(), items: ['0 Inbox/c.md'] });
        await job.run();
        expect(notices[1]).toBe('1 note came back to the inbox.');
    });

    it('announces a note that could not come back once a day, not at every run; the next day again', async () => {
        const job = new LaterReturnJob(plugin(), () => clock);
        returnDueMock.mockResolvedValue({ ...empty(), errors: [{ source: 'Later/a.md', error: 'later-return-taken' }] });
        await job.run();
        expect(notices).toHaveLength(1);
        expect(notices[0]).toContain('1 note could not come back');
        expect(notices[0]).toContain('another note there has the same name');
        await job.run();
        await job.run();
        expect(notices).toHaveLength(1);
        // a second note is new; the first stays quiet
        returnDueMock.mockResolvedValue({ ...empty(), errors: [{ source: 'Later/a.md', error: 'later-return-taken' }, { source: 'Later/b.md', error: 'filing-protected' }] });
        await job.run();
        expect(notices).toHaveLength(2);
        expect(notices[1]).toContain('1 note could not');
        clock += 24 * 3600_000;
        await job.run();
        expect(notices).toHaveLength(3);
        expect(notices[2]).toContain('2 notes could not');
    });

    it('a failing run is logged, never thrown, said once a day, and the next run still happens', async () => {
        const job = new LaterReturnJob(plugin(), () => clock);
        returnDueMock.mockRejectedValueOnce(new Error('boom'));
        await expect(job.run()).resolves.toBeUndefined();
        expect(notices).toHaveLength(1);
        expect(notices[0]).toContain('Bringing due notes back from the Later folder failed');
        returnDueMock.mockRejectedValueOnce(new Error('boom again'));
        returnDueMock.mockResolvedValueOnce({ ...empty(), errors: [{ source: '', error: 'later-return-failed' }] });
        await job.run();
        await job.run();
        expect(notices).toHaveLength(1);
        expect(job.isRunning()).toBe(false);
        await job.run();
        expect(returnDueMock).toHaveBeenCalledTimes(4);
    });

    it('only the page opening starts a run from the page: onOpen calls it, the event refresh does not', () => {
        const src = readFileSync('src/ui/views/ProcessView.ts', 'utf8');
        expect(src.match(/laterReturn\?\.run\(\)/g)).toHaveLength(1);
        const open = src.slice(src.indexOf('onOpen()'), src.indexOf('onClose()'));
        expect(open).toContain('laterReturn?.run()');
        const refresh = src.slice(src.indexOf('refresh(): void'), src.indexOf('private draw('));
        expect(refresh).not.toContain('laterReturn');
    });
});

describe('a stopped job', () => {
    it('says nothing when its run rejects after unload', async () => {
        const job = new LaterReturnJob(plugin(), () => clock);
        returnDueMock.mockImplementationOnce(async () => { job.stop(); throw new Error('late'); });
        await job.run();
        expect(notices).toEqual([]);
    });
});

describe('an unsure sync', () => {
    it('no run while the synced settings cannot be read, and runs again once they can', async () => {
        const job = new LaterReturnJob(plugin(), () => clock);
        job.setSyncUnsure(true);
        await job.run();
        expect(returnDueMock).not.toHaveBeenCalled();
        job.setSyncUnsure(false);
        await job.run();
        expect(returnDueMock).toHaveBeenCalledTimes(1);
    });
    it('a sync failure in the middle of a run stops the remaining notes', async () => {
        const job = new LaterReturnJob(plugin(), () => clock);
        let ctl!: { stopped(): boolean };
        returnDueMock.mockImplementationOnce(async (_p: unknown, _n: unknown, c: { stopped(): boolean }) => { ctl = c; return empty(); });
        await job.run();
        expect(ctl.stopped()).toBe(false);
        job.setSyncUnsure(true);
        expect(ctl.stopped()).toBe(true);
    });
    it('a paused job reads the synced settings again before deciding: a good read resumes, a bad one keeps it paused', async () => {
        const job = new LaterReturnJob(plugin(), () => clock);
        job.setSyncUnsure(true);
        const resync = vi.fn(async () => { job.setSyncUnsure(false); });
        job.setResync(resync);
        await job.run();
        expect(resync).toHaveBeenCalledTimes(1);
        expect(returnDueMock).toHaveBeenCalledTimes(1);
        job.setSyncUnsure(true);
        job.setResync(async () => { /* still unreadable */ });
        await job.run();
        expect(returnDueMock).toHaveBeenCalledTimes(1);
        expect(job.isSyncUnsure()).toBe(true);
    });
});

