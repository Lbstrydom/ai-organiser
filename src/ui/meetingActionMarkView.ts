/** The words at the end of an action line in a meeting note, one for Reading view and Live Preview. */
import type { Translations } from '../i18n/types';
import type { MarkState, NoteMarks } from '../services/meetingPipeline/actionMarks';

export interface MarkWords { states: Record<MarkState, string>; reviewed: string }

/** The review window's own words; only "In Google Tasks", "Dismissed" and "Reviewed" are the note's. */
export function markWords(t: Translations): MarkWords {
    const m = t.meetingPipeline;
    return {
        states: {
            elsewhere: m.stateElsewhere, sent: m.markInGoogle, waiting: m.waitingLabel, dismissed: m.markDismissed, 'not-mine': m.notMineSelected, queued: m.stateQueued,
            failed: m.stateFailed, unknown: m.stateUnknown, changed: m.stateChanged, quarantined: m.stateQuarantined,
        },
        reviewed: m.reviewedButton,
    };
}

/** The last block id in the text of a line, or of a whole note when only asked whether it has one. */
export const lineBlockId = (line: string): string | null => /\^(aio-[a-z0-9]{6})[ \t]*(?:\r?\n|$)/.exec(line)?.[1] ?? null;

const ATTENTION: ReadonlySet<MarkState> = new Set(['failed', 'unknown', 'changed', 'quarantined']);

/** The mark for this line, or null when the line has nothing to say or was edited since it was worked out. */
export function markSpan(doc: Document, line: string, marks: NoteMarks, words: MarkWords): HTMLElement | null {
    const id = lineBlockId(line);
    const mark = id === null ? undefined : marks.lines.get(id);
    if (!mark || !line.includes(mark.text)) return null;
    const span = doc.createElement('span');
    span.className = ATTENTION.has(mark.state) ? 'ai-organiser-action-mark is-attention' : 'ai-organiser-action-mark';
    span.textContent = words.states[mark.state];
    return span;
}
