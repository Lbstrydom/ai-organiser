/**
 * The keep-out policy as the meeting pipeline applies it: the person's folders, tags, properties and terms, exactly as for the sweep, but
 * WITHOUT the sweep's size cap. That cap bounds one inbox note's model prompt; a meeting's transcript is far longer (an hour of talk is
 * 50 000 characters or more) and the pipeline bounds its own prompts by chunking, so the cap would only ever refuse the long meetings.
 */
import type AIOrganiserPlugin from '../../main';
import { sweepPolicy } from '../inboxSweep/sweepCommit';
import type { SweepPolicy } from '../inboxSweep/sweepGuard';

export function meetingGuardPolicy(plugin: AIOrganiserPlugin): SweepPolicy {
    return { ...sweepPolicy(plugin), maxNoteChars: Number.MAX_SAFE_INTEGER };
}
