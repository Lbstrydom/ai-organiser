/**
 * The one plugin-scoped owner of "what is waiting": it runs the readers, keeps one immutable snapshot and tells every subscriber
 * (the page, the status item). Nothing else counts, so the number and the page cannot differ.
 *
 * A request while a read runs makes exactly one more read; a result older than the newest published revision is dropped; a read
 * that fails keeps the last numbers and marks the snapshot incomplete. Requests are coalesced (trailing) unless `immediate`.
 */
import { logger } from '../../utils/logger';
import { buildSnapshot, type SnapshotExtras, type WaitingSnapshot } from './waitingModel';
import type { ProcessGroupResult } from './processProjection';

export interface WaitingRead extends SnapshotExtras { groups: ProcessGroupResult[] }

export interface WaitingTimers { set(fn: () => void, ms: number): number; clear(id: number): void }

export interface WaitingStoreDeps {
    read(): Promise<WaitingRead>;
    timers: WaitingTimers;
    /** Trailing delay for coalesced requests */
    delayMs?: number;
    /** The clock the day timer measures from */
    now?: () => number;
}

export const WAITING_COALESCE_MS = 1500;

export class WaitingStore {
    private current: WaitingSnapshot | null = null;
    private readonly listeners = new Set<(s: WaitingSnapshot) => void>();
    private readonly releases: Array<() => void> = [];
    private timer: number | null = null;
    /** Wakes the store at the start of the next day a set-aside note comes back */
    private dayTimer: number | null = null;
    private running = false;
    private again = false;
    private counter = 0;
    private disposed = false;

    constructor(private readonly deps: WaitingStoreDeps) {}

    snapshot(): WaitingSnapshot | null { return this.current; }

    /** Called with the current snapshot at once (when there is one) and with every later one. */
    subscribe(fn: (s: WaitingSnapshot) => void): () => void {
        this.listeners.add(fn);
        if (this.current) this.call(fn, this.current);
        return () => { this.listeners.delete(fn); };
    }

    /** Read again when `subscribe` calls back (an owner's change notice); released on dispose. */
    follow(subscribe: (cb: () => void) => () => void): void {
        if (this.disposed) return;
        this.releases.push(subscribe(() => this.request()));
    }

    request(opts: { immediate?: boolean } = {}): void {
        if (this.disposed) return;
        if (opts.immediate) {
            this.clearTimer();
            this.start();
            return;
        }
        if (this.timer !== null) return;
        this.timer = this.deps.timers.set(() => { this.timer = null; this.start(); }, this.deps.delayMs ?? WAITING_COALESCE_MS);
    }

    dispose(): void {
        this.disposed = true;
        this.clearTimer();
        this.clearDayTimer();
        for (const r of this.releases.splice(0)) r();
        this.listeners.clear();
    }

    /** Test seam: publish as a late result would. */
    publishForTest(s: WaitingSnapshot): void { this.publish(s); }

    private clearTimer(): void {
        if (this.timer !== null) this.deps.timers.clear(this.timer);
        this.timer = null;
    }

    private clearDayTimer(): void {
        if (this.dayTimer !== null) this.deps.timers.clear(this.dayTimer);
        this.dayTimer = null;
    }

    /** One timer for the next due day, set again after every snapshot; never more than a timer's longest delay. */
    private armDayTimer(dueAt: number | null): void {
        this.clearDayTimer();
        if (dueAt === null || this.disposed) return;
        const ms = Math.min(Math.max(1, dueAt - (this.deps.now ?? Date.now)()), 2_147_000_000);
        this.dayTimer = this.deps.timers.set(() => { this.dayTimer = null; this.request({ immediate: true }); }, ms);
    }

    private start(): void {
        if (this.running) { this.again = true; return; }
        void this.run();
    }

    private async run(): Promise<void> {
        this.running = true;
        try {
            do {
                this.again = false;
                const revision = ++this.counter;
                try {
                    const r = await this.deps.read();
                    this.publish(buildSnapshot(revision, r.groups, r));
                } catch (e) {
                    logger.warn('Process', 'The waiting list could not be read', e);
                    const prev = this.current;
                    // The old day is not kept: its timer would fire at once again and again while reads fail.
                    this.publish({ ...(prev ?? buildSnapshot(revision, [], { newRecordings: 0, processing: 0, reading: 0, signedOut: false })), revision, complete: false, dueAt: null });
                }
            } while (this.again && !this.disposed);
        } finally {
            this.running = false;
        }
    }

    private publish(s: WaitingSnapshot): void {
        if (this.disposed || (this.current && s.revision < this.current.revision)) return;
        this.current = s;
        this.armDayTimer(s.dueAt);
        for (const fn of [...this.listeners]) this.call(fn, s);
    }

    private call(fn: (s: WaitingSnapshot) => void, s: WaitingSnapshot): void {
        try { fn(s); } catch (e) { logger.warn('Process', 'A waiting-list listener failed', e); }
    }
}
