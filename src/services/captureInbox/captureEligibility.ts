/**
 * Would the capture inbox read this note? The one question the Plaud link asks before it creates anything, answered from the same pieces
 * the scanner uses (inbox folders, the keep-out guard, hand-backs, the journal, the setup cutoff, the sweep's own record), so a link can
 * never promise a Clarify step the scan would then skip. Pure apart from `isSwept`.
 */
import { Result, ok, err } from '../../core/result';
import { isInsideOrEqual, normalisePath } from '../../core/protectedPaths';
import { exclusionReason, type SweepPolicy } from '../inboxSweep/sweepGuard';
import { looksLikeHandback } from '../aiWorkspaces/handoffParser';
import { logger } from '../../utils/logger';
import { pathExclusion } from './capturePolicy';
import type { CaptureConfig, CaptureJournal } from './captureTypes';

export interface EligibilityDeps {
    config: CaptureConfig;
    /** The BASE sweep policy (the scanner's, never the held-paths one) */
    policy: SweepPolicy;
    journal: CaptureJournal;
    skipHandbacks?(): boolean;
    /** Creation time of the note (ms), or 0 when unknown */
    ctime(path: string): number;
}

/**
 * Everything but the sweep's record. `ok` = the scan would offer this note as a capture. Error codes are the Plaud link's own, so the
 * chooser can show the reason.
 */
export function captureLinkEligibilitySync(path: string, text: string, deps: EligibilityDeps): Result<void> {
    try {
        return judge(path, text, deps);
    } catch (e) {
        logger.warn('CaptureInbox', 'The link eligibility check failed', e);
        // A note that could not be judged is not offered.
        return err('plaud-note-unreadable');
    }
}

function judge(path: string, text: string, deps: EligibilityDeps): Result<void> {
    const p = normalisePath(path);
    const { config, policy, journal } = deps;
    if ((config.leftAlone ?? []).some((f) => isInsideOrEqual(p, normalisePath(f))) || !config.inboxFolders.map(normalisePath).some((f) => f !== '' && isInsideOrEqual(p, f))) return err('plaud-note-not-in-inbox');
    if (pathExclusion(p, policy) || exclusionReason(p, text, policy)) return err('plaud-note-kept-out');
    if (deps.skipHandbacks?.() === true && looksLikeHandback(text)) return err('plaud-note-handback');
    const entry = journal.entries[p];
    const tomb = journal.tombstones[p];
    if ((entry && (entry.state === 'accepted' || entry.state === 'organised')) || (tomb && (tomb.state === 'accepted' || tomb.state === 'organised'))) return err('plaud-note-already-clarified');
    // A note older than the setup is skipped by the scan unless the person asks for existing notes.
    if (!entry && config.since > 0) {
        const created = deps.ctime(p);
        if (created > 0 && created < config.since) return err('plaud-note-too-old');
    }
    return ok(undefined);
}

export async function captureLinkEligibility(path: string, text: string, deps: EligibilityDeps & { isSwept(path: string, text: string): Promise<boolean> }): Promise<Result<void>> {
    const base = captureLinkEligibilitySync(path, text, deps);
    if (!base.ok) return base;
    try {
        const entry = deps.journal.entries[normalisePath(path)];
        if (!entry && (await deps.isSwept(normalisePath(path), text))) return err('plaud-note-swept');
        return ok(undefined);
    } catch (e) {
        logger.warn('CaptureInbox', 'The link eligibility check failed', e);
        return err('plaud-note-unreadable');
    }
}
