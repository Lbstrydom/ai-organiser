/**
 * What a clicked thing is, and the rows it gets: the one table every way in uses (right-click, three dots, long-press, "For this
 * context" of the full window, the star icon). Pure data and pure functions: what is true of the thing comes in as facts
 * (`menuFactsOf`, src/ui/menuPorts.ts), and whether a row can really run on it is decided afterwards (`planMenu`, src/ui/menuPlan.ts).
 *
 * The kind of note chooses the list; the inbox only adds "File this note". The order is fixed per kind: nothing is ranked by use.
 */
import type { MenuFact } from './menuGroups';

/** 'none' is the star icon with no file open. */
export type PlanTargetKind = 'file' | 'files' | 'folder' | 'editor' | 'none';

export type NoteKind =
    | 'marked' | 'files' | 'folder' | 'picture' | 'pdf' | 'sound' | 'canvas' | 'other' | 'none'
    | 'meeting' | 'coming-meeting' | 'handback' | 'empty' | 'person' | 'project' | 'link' | 'inbox-note' | 'note';

export interface KindInput {
    readonly target: PlanTargetKind;
    readonly facts: ReadonlySet<MenuFact>;
    /** Text is marked in the clicked note. */
    readonly marked: boolean;
    /** A phone or tablet. */
    readonly touch: boolean;
}

/** One row: an action, or the first of these that can run. */
export type RowSlot = string | readonly string[];

/** The first that is true. Obsidian's file types come before the kinds of note, and a stronger mark before a weaker one. */
const NOTE_ORDER: readonly (readonly [NoteKind, readonly MenuFact[]])[] = [
    ['meeting', ['meeting']],
    ['coming-meeting', ['coming-meeting']],
    ['handback', ['handback']],
    ['empty', ['empty']],
    // Before person and project: a note that is mostly a link is about that link, wherever it stands
    ['link', ['mostly-link']],
    ['person', ['person']],
    ['project', ['project']],
    ['inbox-note', ['inbox']],
    ['note', ['note']],
];

export function noteKind({ target, facts, marked }: KindInput): NoteKind {
    if (target === 'none' || target === 'files' || target === 'folder') return target;
    if (target === 'editor' && marked) return 'marked';
    if (facts.has('note')) return NOTE_ORDER.find(([, any]) => any.some((f) => facts.has(f)))![0];
    if (facts.has('picture')) return 'picture';
    if (facts.has('pdf')) return 'pdf';
    if (facts.has('audio') || facts.has('mp3')) return 'sound';
    return facts.has('canvas') ? 'canvas' : 'other';
}

/** What a right-click in the text hit: first, and only where that click bound it. */
export const UNDER_POINTER: readonly string[] = Object.freeze(['digitise-image', 'edit-mermaid-diagram', 'quick-peek']);

/** Notes with one action of their own: it leads, and the list of the note's kind follows. */
const OWN_FIRST: readonly (readonly [MenuFact, string])[] = [
    ['brief', 'newsletter-mark-brief-read'], ['episode', 'newsletter-mark-catchup-listened'], ['minutes', 'export-minutes-docx'],
];

export const FILE_NOTE = 'file-note';

/** The one thing a file of this kind is for: while it cannot run, its row says how to get it. */
export const MAIN_ACTION: Partial<Record<NoteKind, string>> = Object.freeze({ picture: 'digitise-image', pdf: 'smart-summarize' });

/** What waits on a note, in the order it is done. */
const STEPS: readonly (readonly [NoteKind, MenuFact, string])[] = [
    ['meeting', 'names-waiting', 'name-meeting-speakers'], ['meeting', 'actions-pending', 'review-meeting-actions'], ['handback', 'handback', 'review-ai-handback'],
];
export const stepsOf = (kind: NoteKind, facts: ReadonlySet<MenuFact>): string[] => STEPS.filter(([k, fact]) => k === kind && facts.has(fact)).map(([, , id]) => id);

const LISTS: Readonly<Record<NoteKind, readonly RowSlot[]>> = Object.freeze({
    marked: ['ask-ai-selection', 'translate-selection', 'make-google-task', 'highlight-selection', 'remove-highlight', 'drop-selection-pending'],
    files: ['smart-tag'],
    folder: ['change-protection', 'protect-folder', 'create-bases-dashboard'],
    picture: ['digitise-image', 'open-sketch-page'],
    pdf: ['smart-summarize', 'chat-with-ai'],
    sound: ['create-meeting-minutes', 'transcribe-audio', 'play-narration'],
    canvas: [],
    other: [],
    none: [],
    // The remake is part of "Update this meeting note"; it stands alone only while that is off
    meeting: [['update-meeting-note', 'regenerate-meeting-summary'], 'add-to-meeting', 'share-meeting', FILE_NOTE],
    'coming-meeting': ['new-sketch', 'note-for-meeting'],
    handback: ['review-ai-handback'],
    empty: ['new-meeting-note', 'new-sketch', 'record-audio', 'chat-with-ai'],
    person: ['chat-with-ai', 'find-related', 'make-google-task'],
    project: ['smart-summarize', 'chat-with-ai', 'make-google-task', 'create-ai-context-pack'],
    link: ['smart-summarize', 'quick-peek', 'chat-with-ai', 'find-related', 'make-google-task'],
    'inbox-note': ['make-google-task', 'bring-back-on', FILE_NOTE, 'smart-summarize'],
    note: ['smart-summarize', 'enhance-note', 'chat-with-ai', 'find-related', 'make-google-task'],
});

/** The kinds whose rows may be an action that needs no note: they are about starting something, or about a folder. */
export const takesGlobal = (kind: NoteKind): boolean => kind === 'empty' || kind === 'folder';
/** The kinds that also show whatever else a feature bound to them, after their list. A note has the groups and the full window for that. */
export const takesRest = (kind: NoteKind): boolean => kind === 'folder' || kind === 'canvas' || kind === 'other' || kind === 'picture' || kind === 'sound';

function meetingRows({ facts, touch }: KindInput): RowSlot[] {
    const waits = facts.has('names-waiting') || facts.has('actions-pending');
    return [
        ...stepsOf('meeting', facts),
        ...LISTS.meeting,
        ...(touch ? [...(waits ? ['make-google-task'] : []), 'chat-with-ai'] : []),
    ];
}

/** The rows of one kind, in order. More than fit may be listed: the first that can run are shown. */
export function rowsOf(kind: NoteKind, input: KindInput): readonly RowSlot[] {
    const { facts } = input;
    let rows: readonly RowSlot[] = LISTS[kind];
    if (kind === 'meeting') rows = meetingRows(input);
    if (kind === 'link' && facts.has('inbox')) rows = ['smart-summarize', 'make-google-task', 'bring-back-on'];
    if (kind === 'folder' && facts.has('inbox')) rows = ['process-inbox', ...rows];
    if (!facts.has('note') || kind === 'marked') return rows;
    const own = OWN_FIRST.filter(([fact]) => facts.has(fact)).map(([, id]) => id);
    const all = [...own, ...rows];
    // A note that waits for its meeting is taken along by that meeting, so it is not filed
    return facts.has('inbox') && kind !== 'coming-meeting' && !all.includes(FILE_NOTE) ? [...all, FILE_NOTE] : all;
}

/** Every action the table can show, for the tests that hold it against the registry. */
export const TABLE_IDS: readonly string[] = [...new Set([
    ...Object.values(LISTS).flat(2), ...UNDER_POINTER, ...OWN_FIRST.map(([, id]) => id), 'name-meeting-speakers', 'review-meeting-actions', 'process-inbox', 'bring-back-on',
])];
