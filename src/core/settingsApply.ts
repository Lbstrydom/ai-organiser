import { logger } from '../utils/logger';

/**
 * Applying saved settings is a list of independent parts. Persistence has already succeeded by then, so a part that
 * fails is never a failed save and is never rolled back; it is recorded here so the person is told once, instead of
 * a logged boolean that every caller discards.
 */
export interface ApplyOutcome {
    /** Labels of the parts that did not start with the new settings, in the order they ran. */
    readonly failed: readonly string[];
}

export interface ApplyRunner {
    /** Run one part; a throw is logged and recorded, never propagated. Resolves true when the part applied. */
    part(what: string, apply: () => void | Promise<void>): Promise<boolean>;
    outcome(): ApplyOutcome;
}

export function createApplyRunner(): ApplyRunner {
    const failed: string[] = [];
    return {
        async part(what, apply) {
            try {
                await apply();
                return true;
            } catch (e) {
                logger.error('Core', `Settings saved, but applying them failed: ${what}`, e);
                failed.push(what);
                return false;
            }
        },
        outcome: () => ({ failed: [...failed] }),
    };
}

/** The labels for the notice: a short list the person can match to a settings section. */
export function describeFailedParts(outcome: ApplyOutcome): string {
    return [...new Set(outcome.failed)].join(', ');
}
