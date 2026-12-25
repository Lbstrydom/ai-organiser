/**
 * One question in place of several settings that belong together. The settings stay what they are and nothing new is stored: the answer is read
 * from them each time, so every stored combination keeps its result. An answer fits only when every setting it stands for has exactly its value
 * (a setting that has no effect beside the others is named in `idle` and not compared); when none fits, the page shows the settings themselves. Pure.
 */
import { isFeatureEnabled } from './featureService';
import type { AIOrganiserSettings } from '../core/settings';

type S = AIOrganiserSettings;

export interface Answer {
    readonly id: string;
    /** What is compared, and all that choosing it writes. */
    readonly sets: Partial<S>;
    /** The one of `sets` that changes nothing while the others have these values: written, not compared. */
    readonly idle?: keyof S;
}

const recordings = (s: S): boolean => isFeatureEnabled(s, 'plaud-import');

const speaking = (label: boolean, suggest: boolean, own: boolean, wait: boolean): Partial<S> =>
    ({ enableSpeakerLabelling: label, suggestSpeakerNamesFromConversation: suggest, meetingNameSpeakers: own, meetingNamesFirst: wait });
const page = (minutesStyle: S['minutesStyle'], short = false): Partial<S> =>
    ({ minutesStyle, meetingLevelsLayout: short, meetingExecLayout: false, meetingNoteFunctions: short });
const aloud = (code: S['audioNarrationCodeBlockMode'], table: S['audioNarrationTableMode'], image: S['audioNarrationImageMode']): Partial<S> =>
    ({ audioNarrationCodeBlockMode: code, audioNarrationTableMode: table, audioNarrationImageMode: image });
const context = (note: boolean, links: boolean, search: boolean): Partial<S> =>
    ({ mermaidChatIncludeNoteContext: note, mermaidChatIncludeBacklinks: links, mermaidChatIncludeRAG: search });

export const QUESTIONS = {
    speaking: (s: S): readonly Answer[] => recordings(s)
        ? [
            { id: 'none', sets: speaking(false, false, false, false) },
            { id: 'auto', sets: speaking(false, false, true, false) },
            { id: 'every', sets: speaking(true, true, true, false) },
            { id: 'wait', sets: speaking(false, false, true, true) },
        ]
        : [
            { id: 'none', sets: { enableSpeakerLabelling: false, suggestSpeakerNamesFromConversation: false } },
            { id: 'said', sets: { enableSpeakerLabelling: true, suggestSpeakerNamesFromConversation: true } },
        ],
    look: (s: S): readonly Answer[] => recordings(s)
        ? [
            // The short page does nothing without reading the whole meeting at once
            // With both layouts on, the one in levels is used (`wantedLayout`)
            { id: 'short', sets: { ...page('standard', true), meetingReadWhole: true }, idle: 'meetingExecLayout' },
            { id: 'quick', sets: page('smart-brevity') },
            { id: 'minutes', sets: page('standard') },
            { id: 'full', sets: page('detailed') },
        ]
        : [
            { id: 'quick', sets: { minutesStyle: 'smart-brevity' } },
            { id: 'minutes', sets: { minutesStyle: 'standard' } },
            { id: 'full', sets: { minutesStyle: 'detailed' } },
        ],
    sources: (): readonly Answer[] => [
        { id: 'numbers', sets: { researchIncludeCitations: true, researchCitationStyle: 'numeric' } },
        { id: 'authors', sets: { researchIncludeCitations: true, researchCitationStyle: 'author-year' } },
        { id: 'none', sets: { researchIncludeCitations: false, researchCitationStyle: 'numeric' } },
    ],
    aloud: (): readonly Answer[] => [
        { id: 'usual', sets: aloud('placeholder', 'row-prose', 'alt-text') },
        { id: 'say', sets: aloud('placeholder', 'header-summary', 'alt-text') },
        { id: 'read', sets: aloud('read-inline', 'row-prose', 'alt-text') },
        { id: 'skip', sets: aloud('omit', 'omit', 'omit') },
    ],
    diagram: (): readonly Answer[] => [
        { id: 'note', sets: context(true, false, false) },
        { id: 'links', sets: context(true, true, false) },
        { id: 'related', sets: context(true, true, true) },
        { id: 'nothing', sets: context(false, false, false) },
    ],
    outdated: (): readonly Answer[] => [
        { id: 'no', sets: { mermaidChatStalenessNotice: false, mermaidChatStalenessGutter: false } },
        { id: 'message', sets: { mermaidChatStalenessNotice: true, mermaidChatStalenessGutter: false } },
        { id: 'both', sets: { mermaidChatStalenessNotice: true, mermaidChatStalenessGutter: true } },
    ],
    themes: (): readonly Answer[] => [
        { id: 'add', sets: { enableTaxonomyGuardrail: true, autoAddNovelDisciplines: true } },
        { id: 'strict', sets: { enableTaxonomyGuardrail: true, autoAddNovelDisciplines: false } },
        // Adding new ones has no effect without the check, so it is left as it is
        { id: 'no', sets: { enableTaxonomyGuardrail: false } },
    ],
} satisfies Record<string, (s: S) => readonly Answer[]>;

export type QuestionId = keyof typeof QUESTIONS;

const fits = (s: S, { sets, idle }: Answer): boolean => (Object.keys(sets) as (keyof S)[]).every((key) => key === idle || s[key] === sets[key]);

/** The answer that the stored settings give; null when none fits exactly. */
export const answerOf = (id: QuestionId, s: S): string | null => QUESTIONS[id](s).find((answer) => fits(s, answer))?.id ?? null;
