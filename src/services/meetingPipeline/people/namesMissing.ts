/**
 * The one rule for "this meeting's speakers have no name yet", for every place that says so.
 * Pure. Unknown (answers that cannot be read just now) is never reported as missing.
 */
import { isGenericSpeaker } from '../speakerLabels';
import type { TranscriptLine } from '../transcriptFile';
import { answerState, missingAnswers, nameNow, type CombinedPeople } from './meetingPeople';
import { speakersToName } from './namesForMeeting';

/** The `Speaker N` labels still to be named. `speakersSha256`: of exactly these lines' speakers. */
export function speakersStillMissing(c: CombinedPeople, meetingId: string, lines: readonly TranscriptLine[], speakersSha256: string): string[] {
    const unnamed = speakersToName(lines);
    if (unnamed.length === 0 || missingAnswers(c, meetingId).length > 0) return [];
    const state = answerState(c, meetingId, speakersSha256);
    if (state.state !== 'one') return unnamed;
    // Confirm and Skip are the person's word, also for those left without a name; suggestions taken must cover everyone
    const { kind, labels } = state.answer;
    if (kind !== 'suggested') return [];
    const named = new Set(labels.filter((l) => !isGenericSpeaker(nameNow(c, l))).map((l) => l.label));
    return unnamed.filter((u) => !named.has(u));
}
