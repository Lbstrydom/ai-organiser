/**
 * What a stored brief is and the headings it is shown under. Types and constants only, so the note format can render a brief without
 * loading the reading (`execBrief.ts`).
 */
import { NEXT_STEPS_HEADING } from './meetingNoteFormat';

export type SectionId = 'bottom' | 'decided' | 'open' | 'next' | 'agenda' | 'worth' | 'added' | 'detail';

/**
 * The only headings a brief note has, in code. `next` is the brief layout's actions heading, the constant the seam names (`actionsHeadingFor('brief')`), read
 * when used: the note format and this module import each other, so nothing of it is read while the modules load.
 */
export const BRIEF_HEADING: Readonly<Record<SectionId, string>> = {
    bottom: '## Bottom line', decided: '## Decided', open: '## Still open', get next(): string { return NEXT_STEPS_HEADING; },
    agenda: '## Agenda', worth: '## Worth knowing', added: '## Added since the meeting', detail: '## Detailed minutes',
};

/** The seam for meeting-type emphasis: one default and no detection yet. */
export interface BriefEmphasis { order: readonly SectionId[]; worthKnowingMax: number }
export const DEFAULT_EMPHASIS: BriefEmphasis = { order: ['bottom', 'decided', 'open', 'next', 'agenda', 'worth', 'added', 'detail'], worthKnowingMax: 5 };

/** One line of a section. `under`: the later notes about this item (or the options weighed, under their line). */
export interface Line { id?: string; label?: string; text: string; at?: string; under?: Line[] }

/** Stored in the sidecar; renders with no transcript, no reading and no model. "Your move" is not stored: it is made at the write. */
export interface ExecBriefV1 {
    v: 1;
    bottom: Array<{ text: string; ids: string[]; by: 'model' | 'code' }>;
    sections: { decided: Line[]; open: Line[]; worth: Line[]; added: Line[] };
    /** Later notes about an action: never inside Next steps, which holds only tracked lines */
    aboutActions: Array<{ action: string; later: Line }>;
    /** Absent without an agenda */
    agenda?: { covered: number; total: number; none: string[] };
    detail: { header: string[]; byPoint: Line[]; alsoDiscussed: Line[]; dropped: Line[]; small: Line[]; checks: string; shape: string };
    emphasis: 'default';
}
