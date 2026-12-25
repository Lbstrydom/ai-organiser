/**
 * What the AI of this person can do, as it was last looked up. A menu opens at once, so it takes the last answer and never waits for a
 * new one. Null is "not known": then nothing may be said to be missing.
 */
import type { Result } from '../core/result';
import type { AiFacts } from './aiJobs';
import { logger } from '../utils/logger';

/** A key can be stored without a save of the settings: a menu that finds an older answer asks again for the next time. */
export const FACTS_MAX_AGE_MS = 10_000;

export class AiFactsSnapshot {
    private known: AiFacts | null = null;
    private readAt = Number.NEGATIVE_INFINITY;
    private turn = 0;
    private reading: Promise<void> | null = null;
    private again = false;

    constructor(private readonly read: () => Promise<Result<AiFacts>>, private readonly now: () => number = Date.now) {}

    /** The last answer; asks for a new one when it is old. */
    current(): AiFacts | null {
        if (!this.reading && this.now() - this.readAt > FACTS_MAX_AGE_MS) void this.refresh();
        return this.known;
    }

    /** The settings changed: what is known may be wrong from now on. */
    changed(): Promise<void> {
        this.turn++;
        this.known = null;
        return this.refresh();
    }

    /** One look-up at a time; whoever asks meanwhile shares one more after it. */
    refresh(): Promise<void> {
        if (this.reading) { this.again = true; return this.reading; }
        this.reading = this.look();
        return this.reading;
    }

    private async look(): Promise<void> {
        do {
            this.again = false;
            const turn = this.turn;
            const found = await this.read().catch((e: unknown) => { logger.debug('Menu', 'What the AI can do could not be looked up', e); return null; });
            if (turn !== this.turn) { this.again = true; continue; }
            if (found && !found.ok) logger.debug('Menu', `What the AI can do is not known: ${found.error}`);
            this.known = found?.ok ? found.value : null;
            this.readAt = this.now();
        } while (this.again);
        // In the same step as the last check: a change after this starts a look-up of its own
        this.reading = null;
    }
}
