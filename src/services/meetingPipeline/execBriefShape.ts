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

/**
 * The seam for meeting-type emphasis: one default and no detection yet. Only the order of the sections may differ by emphasis; the
 * capacities are the stored format's (`WORTH_KNOWING_MAX`), so every brief the builder makes is one the stored validator accepts.
 */
export interface BriefEmphasis { order: readonly SectionId[] }
export const DEFAULT_EMPHASIS: BriefEmphasis = { order: ['bottom', 'decided', 'open', 'next', 'agenda', 'worth', 'added', 'detail'] };
/** The most lines of Worth knowing besides the figures, for every emphasis */
export const WORTH_KNOWING_MAX = 5;

/** The ids a model bullet of the Bottom line may rest on: those shown in Decided, Still open or Worth knowing */
export function topIds(sections: { decided: readonly Line[]; open: readonly Line[]; worth: readonly Line[] }): Set<string> {
    return new Set([...sections.decided, ...sections.open, ...sections.worth].flatMap((l) => (l.id === undefined ? [] : [l.id])));
}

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

/** The line the write makes for the reader in the Bottom line */
export const YOUR_MOVE_PREFIX = '- Your move: ';
/** The most bullets of the Bottom line's own, besides "Your move" */
export const BOTTOM_OWN_MAX = 2;

/**
 * The bullets of a Bottom line, counted over its whole section (every line up to the next heading or block marker, blank lines
 * included): all of them, and those of its own (not "Your move"). The one count the self-check and the write use.
 */
export function bottomCounts(section: readonly string[]): { bullets: number; own: number } {
    const bullets = section.filter((l) => l.startsWith('- '));
    return { bullets: bullets.length, own: bullets.filter((l) => !l.startsWith(YOUR_MOVE_PREFIX)).length };
}
