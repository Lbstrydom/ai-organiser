/**
 * What a stored brief is and the headings it is shown under. Types and constants only, so the note format can render a brief without
 * loading the reading (`execBrief.ts`).
 */
import { NEXT_STEPS_HEADING } from './noteHeadings';

/** The layouts drawn from a stored brief. `levels`: a working meeting in levels; `info`: an information meeting. */
export type StoredLayout = 'brief' | 'levels' | 'info';

/** The headings of the two layouts in levels, besides their actions heading (`actionsHeadingFor`). Decided and Still open are the brief's. */
export const LEVELS_HEADING = {
    inShort: '## In short', decided: '## Decided', open: '## Still open', changes: '## What is new or changing',
    meaning: '## What it means for us', terms: '## Terms explained',
    topics: '## Topics', questions: '## Questions and answers', added: '## Added since the meeting',
} as const;

/** What a stored brief holds more for the layouts in levels; its Decided, Still open and later notes stand where the brief's do. */
export interface LevelsV1 {
    kind: 'levels' | 'info';
    /** The day of the meeting, or '' when unknown. Absent in a brief made before the page carried it: that one renders as it always did */
    day?: string;
    topics: Topic[];
    /** The reasons taken off action lines because a topic tells them: a remake that keeps the note's topics must hold each one */
    moved?: string[];
    /** "Also said": every row nothing else shows */
    also: Line[];
    /** The day of the next meeting (YYYY-MM-DD), for the code's line in In short */
    next?: string;
    /** Information meetings only; `id`: C1…, or the decision the change tells */
    changes?: Change[];
    /** What it means for the listeners' own work, only as someone there said it */
    meaning?: Array<{ text: string; at?: string }>;
    questions?: QA[];
    /** Words the meeting itself explained */
    terms?: Term[];
}
export interface Term { term: string; text: string; at?: string }
/** How a topic ended; `none`: no outcome was stated */
export interface TopicEnd { state: 'decided' | 'open' | 'info' | 'none'; text?: string }
export interface Topic { title: string; at?: string; end?: TopicEnd; bullets: Array<{ lead?: string; text: string; at?: string }> }
export interface Change { id: string; text: string; from?: string; who?: string; at?: string }
/** `id`: the open question of the reading it answers, which then has no line of its own */
export interface QA { id?: string; q: string; a?: string; at?: string }
/** Safety bounds against a runaway reply, far above what a meeting gives: no length is a target or a limit on what the page says */
export const LEVELS_BOUNDS = { topics: 60, bullets: 40, changes: 60, meaning: 60, questions: 80, terms: 80, asks: 60, title: 160, lead: 80, text: 2000, short: 20, ids: 40 } as const;

export type SectionId = 'bottom' | 'decided' | 'open' | 'next' | 'agenda' | 'worth' | 'added' | 'detail';

/** The only headings a brief note has, in code. `next` is the brief layout's actions heading, the one the seam names (`actionsHeadingFor('brief')`). */
export const BRIEF_HEADING: Readonly<Record<SectionId, string>> = {
    bottom: '## Bottom line', decided: '## Decided', open: '## Still open', next: NEXT_STEPS_HEADING,
    agenda: '## Agenda', worth: '## Worth knowing', added: '## Added since the meeting', detail: '## Detailed minutes',
};

/**
 * The seam for meeting-type emphasis: one default and no detection yet. Only the order of the sections may differ by emphasis; the
 * capacities are the stored format's (`WORTH_KNOWING_MAX`), so every brief the builder makes is one the stored validator accepts.
 */
export interface BriefEmphasis { order: readonly SectionId[] }
export const DEFAULT_EMPHASIS: BriefEmphasis = { order: ['bottom', 'decided', 'open', 'next', 'agenda', 'worth', 'added', 'detail'] };
/** The most lines of Worth knowing, figures included, for every emphasis */
export const WORTH_KNOWING_MAX = 5;

/** The ids a model bullet of the Bottom line may rest on: those shown in Decided, Still open or Worth knowing */
export function topIds(sections: { decided: readonly Line[]; open: readonly Line[]; worth: readonly Line[] }): Set<string> {
    return new Set([...sections.decided, ...sections.open, ...sections.worth].flatMap((l) => (l.id === undefined ? [] : [l.id])));
}

/** One line of a section. `under`: the later notes about this item (or the options weighed, under their line). */
/** The label of the Still open line the options weighed stand under, one under it each (each matter not agreed, for a remake) */
export const OPTIONS_LABEL = 'Options weighed';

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
    /** Only for the layouts in levels; the worth, also discussed, smaller and dropped lists are then empty (`LevelsV1.also` holds them) */
    levels?: LevelsV1;
    /**
     * What the talk the brief was made from was: a hash of every line's time and words, the added call transcript and the spelling
     * corrections included, speaker names not. A remake whose talk hashes the same need not check the earlier lines against it again
     * (`carryForward`). Absent in a brief made before it was kept.
     */
    heard?: string;
}

/** The line the write makes for the reader in the Bottom line */
export const YOUR_MOVE_PREFIX = '- Your move: ';
/** The most bullets of the Bottom line's own, besides "Your move" */
export const BOTTOM_OWN_MAX = 2;

