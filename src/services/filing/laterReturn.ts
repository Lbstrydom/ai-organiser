/**
 * The repeated return from the Later folder: once shortly after start-up, every 30 minutes, and when the waiting page is opened (not on its
 * event-driven refreshes, so the job's own moves never start another run). One run at a time; a trigger that finds one running does nothing.
 * The work is `returnDue` (owner, rhythm and folder checks, one note at a time); this file owns the timers and the notices. There is no stored
 * state: a run is idempotent, only due notes still in the folder move, and the next run tries again what could not come back.
 */
import { Notice } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { logger } from '../../utils/logger';
import { plural } from '../../utils/plural';
import { dayString } from './laterDate';
import { RETURN_FAILED, returnDue } from './laterFolder';

export const RETURN_START_DELAY_MS = 10_000;
export const RETURN_EVERY_MS = 30 * 60_000;

export class LaterReturnJob {
    private running = false;
    private stopped = false;
    private startTimer: number | null = null;
    private interval: number | null = null;
    /** Notes whose failure was said today (in memory: gone on reload), so the same note is not announced at every run */
    private said = new Set<string>();
    private saidDay = '';
    /** The synced settings could not be read, so who owns the return is not known: no run until they can be */
    private syncUnsure = false;
    private resync: (() => Promise<void>) | null = null;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly clock: () => number = Date.now) {}

    /** Arm the start-up run and the 30-minute run. Called once the workspace is ready. */
    start(): void {
        if (this.stopped || this.startTimer !== null || this.interval !== null) return;
        this.startTimer = window.setTimeout(() => { this.startTimer = null; void this.run(); }, RETURN_START_DELAY_MS);
        this.interval = window.setInterval(() => { void this.run(); }, RETURN_EVERY_MS);
        this.plugin.registerInterval(this.interval);
    }

    /** Unload: no timer fires again and a run in progress stops before its next note. */
    stop(): void {
        this.stopped = true;
        if (this.startTimer !== null) window.clearTimeout(this.startTimer);
        if (this.interval !== null) window.clearInterval(this.interval);
        this.startTimer = null;
        this.interval = null;
    }

    isRunning(): boolean { return this.running; }

    setSyncUnsure(unsure: boolean): void { this.syncUnsure = unsure; }

    isSyncUnsure(): boolean { return this.syncUnsure; }

    /** How to read the synced settings again (the reader's `apply`): a paused job tries once before it decides to stay paused. */
    setResync(read: (() => Promise<void>) | null): void { this.resync = read; }

    /** A run that failed as a whole: one notice a day, whatever the number of runs. */
    private sayFailed(): void {
        const key = '\u0000run';
        if (this.said.has(key)) return;
        this.said.add(key);
        new Notice(formatGuidance(describeError(this.plugin.t, RETURN_FAILED)), 10000);
    }

    /** One run now. A run already in progress means this one does nothing. Never rejects. */
    async run(): Promise<void> {
        if (this.stopped || this.running) return;
        this.running = true;
        try {
            if (this.syncUnsure && this.resync) await this.resync();
            if (this.syncUnsure) return;
            const now = this.clock();
            const today = dayString(new Date(now));
            if (this.saidDay !== today) { this.said.clear(); this.saidDay = today; }
            const out = await returnDue(this.plugin, now, { stopped: () => this.stopped || this.syncUnsure });
            if (this.stopped) return;
            const t = this.plugin.t.filing;
            if (out.items.length > 0) new Notice(plural(t.laterReturned, out.items.length), 6000);
            if (out.errors.some((e) => e.error === RETURN_FAILED)) this.sayFailed();
            const fresh = out.errors.filter((e) => e.error !== RETURN_FAILED && !this.said.has(e.source));
            if (fresh.length > 0) {
                for (const e of fresh) this.said.add(e.source);
                const reason = formatGuidance(describeError(this.plugin.t, fresh[0].error));
                new Notice(`${plural(t.laterNotReturned, fresh.length)} ${reason}`, 10000);
            }
        } catch (e) {
            logger.error('Filing', 'The return from the Later folder failed', e);
            if (!this.stopped) this.sayFailed();
        } finally {
            this.running = false;
        }
    }
}
