/**
 * Single owner of the visual-search lane's start/stop ordering.
 *
 * An init is a *flight* tagged with the epoch it started in. `teardown()` bumps the epoch, so
 * a flight that was awaiting a backend probe or an index load finds itself obsolete, disposes
 * every resource it created (in reverse order, awaiting each) and publishes nothing. A flight
 * is never reused across epochs: on, off, on ends with exactly one published lane.
 */
import { logger } from '../../utils/logger';

export interface LaneFlight {
    /** True while no teardown has happened since this flight started. */
    isCurrent(): boolean;
    /** Register a resource this flight created, to be disposed if the flight does not publish. */
    own(dispose: () => void | Promise<void>): void;
    /** The flight published its lane: its resources now belong to the plugin. */
    markPublished(): void;
}

export interface VisualLaneGuardOptions {
    /** Build and publish the lane. Must check `flight.isCurrent()` after each await and bail. */
    start(flight: LaneFlight): Promise<void>;
    /** The feature is on, so an obsolete flight should be replaced. */
    shouldRun(): boolean;
    /** A lane is already published. */
    isPublished(): boolean;
}

interface Slot { epoch: number; promise: Promise<void> }

export class VisualLaneGuard {
    private epoch = 0;
    private slot: Slot | null = null;
    private stopped = false;

    constructor(private readonly opts: VisualLaneGuardOptions) {}

    /** Mark every running flight obsolete. Cheap and synchronous. */
    teardown(): void {
        this.epoch++;
    }

    /** Terminal: no flight starts or reconciles after this (plugin unload). */
    stop(): void {
        this.stopped = true;
        this.epoch++;
    }

    async init(): Promise<void> {
        for (;;) {
            if (this.stopped) return;
            const slot = this.slot;
            if (slot && slot.epoch === this.epoch) return slot.promise;
            if (slot) {
                await slot.promise; // obsolete: wait until its cleanup finished
                if (this.slot === slot) this.slot = null;
                // Eligibility may have changed while waiting: a later teardown must win.
                if (this.stopped || !this.opts.shouldRun()) return;
                continue;
            }
            if (this.opts.isPublished()) return;
            return this.begin();
        }
    }

    private begin(): Promise<void> {
        const epoch = this.epoch;
        const resources: Array<() => void | Promise<void>> = [];
        let published = false;
        const flight: LaneFlight = {
            isCurrent: () => this.epoch === epoch,
            own: (dispose) => { resources.push(dispose); },
            markPublished: () => { published = true; },
        };
        const disposeAll = async (): Promise<void> => {
            for (const dispose of resources.splice(0).reverse()) {
                try { await dispose(); } catch (e) { logger.warn('Search', 'Visual lane cleanup failed', e); }
            }
        };
        const promise = (async () => {
            try {
                await this.opts.start(flight);
            } catch (e) {
                logger.warn('Search', 'Visual lane flight failed', e);
                published = false;
            }
            // A published lane belongs to the plugin; teardownVisualLane releases it.
            if (!published) await disposeAll();
        })().finally(() => {
            if (this.slot?.promise === promise) this.slot = null;
            if (!this.stopped && this.epoch !== epoch && !this.slot && this.opts.shouldRun() && !this.opts.isPublished()) {
                void this.init();
            }
        });
        this.slot = { epoch, promise };
        return promise;
    }
}
