/**
 * The scheduled "check for new recordings". It only LISTS: a check never imports, hides or links anything, and a scheduled check is silent
 * (its outcome is a status the picker, the settings and the badge show, never a notice). It reuses the vault-upkeep `IntervalJob`, so the
 * schedule, the single-flight mutex and the bounded backoff are the ones already tested.
 *
 * Pure of Obsidian: the clock, the checks and the environment are injected.
 */
import { Result, err, ok } from '../../core/result';
import { IntervalJob, type JobClock, type TickOutcome } from '../upkeep/intervalJob';

export interface PlaudCheckStatus {
    /** When the last check ended, or null if none ran yet */
    at: number | null;
    /** How many recordings were new at the last successful check */
    newCount: number | null;
    /** The guidance code of the last failed check, or null */
    code: string | null;
    /** `offline` while scheduled checks wait for the network */
    state: 'idle' | 'checking' | 'offline';
}

export interface PlaudCheckHost {
    clock: JobClock;
    /** The scheduled check is on */
    enabled(): boolean;
    intervalMins(): number;
    /** Page visible, online, no interactive model work, this computer imports. False skips the tick without counting a failure. */
    canRun(): boolean;
    /** Whether the network is reachable (`navigator.onLine`); used only to say "offline" in the status */
    online(): boolean;
    /** One check: how many recordings are new */
    check(): Promise<Result<number>>;
    onTimer?(id: number): void;
    onStatus?(status: PlaudCheckStatus): void;
}

export class PlaudCheckScheduler {
    private readonly job: IntervalJob;
    private failures = 0;
    private lastEnd: number | null = null;
    private current: PlaudCheckStatus = { at: null, newCount: null, code: null, state: 'idle' };

    constructor(private readonly host: PlaudCheckHost) {
        this.job = new IntervalJob({
            clock: host.clock,
            config: () => ({ intervalMs: host.enabled() ? host.intervalMins() * 60_000 : null, lastAttemptEnd: this.lastEnd, failures: this.failures }),
            canRun: () => {
                const online = host.online();
                if (!online) this.set({ state: 'offline' });
                else if (this.current.state === 'offline') this.set({ state: 'idle' });
                return online && host.canRun();
            },
            run: async () => { await this.runOnce(); },
            onFailure: () => { this.failures = Math.min(20, this.failures + 1); this.lastEnd = host.clock.now(); },
            onTimer: (id) => host.onTimer?.(id),
        });
    }

    get status(): PlaudCheckStatus { return this.current; }
    get running(): boolean { return this.job.running; }

    /** Start (or restart) the schedule. The first tick is immediate, so an overdue check happens at start-up. */
    start(): void { this.job.start(); }
    stop(): void { this.job.stop(); }

    /** A page that became visible again (after sleep): one look at the clock, which runs a check only if one is due. */
    wake(): Promise<TickOutcome> { return this.job.tick(); }

    /** A manual check ("Check now"): runs whatever the schedule says, and reports the result to the caller. */
    async checkNow(): Promise<Result<number>> {
        const release = this.job.claim();
        if (!release) return err('plaud-busy');
        try {
            return await this.runOnce();
        } finally {
            release();
        }
    }

    private async runOnce(): Promise<Result<number>> {
        this.set({ state: 'checking' });
        let result: Result<number>;
        try {
            result = await this.host.check();
        } catch {
            // A check that throws still ends: the status never stays on "checking", and the job backs off.
            this.lastEnd = this.host.clock.now();
            this.failures = Math.min(20, this.failures + 1);
            this.set({ at: this.lastEnd, code: 'plaud-check-failed', state: 'idle' });
            return err('plaud-check-failed');
        }
        this.lastEnd = this.host.clock.now();
        if (result.ok) {
            this.failures = 0;
            this.set({ at: this.lastEnd, newCount: result.value, code: null, state: 'idle' });
            return ok(result.value);
        }
        this.failures = Math.min(20, this.failures + 1);
        this.set({ at: this.lastEnd, code: result.error, state: 'idle' });
        // A scheduled run that fails must back off (the job counts a throw as a failed attempt; a plain error result is already counted above).
        return err(result.error);
    }

    /** The picker listed the recordings itself: keep the badge and the status line in step with what it showed. */
    record(newCount: number): void {
        this.set({ at: this.host.clock.now(), newCount, code: null });
    }

    private set(patch: Partial<PlaudCheckStatus>): void {
        this.current = { ...this.current, ...patch };
        this.host.onStatus?.(this.current);
    }
}
