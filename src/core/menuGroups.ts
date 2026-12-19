/**
 * The subject groups of the cascading "AI Organiser" menu, the facts about a clicked item that
 * decide which actions fit it, and the fixed orders of the items above the groups.
 *
 * Pure data, no imports. Which group an action belongs to is declared per action in
 * `actionRegistry.ts` (`menu`), never here.
 */

/** Always shown in this order; an empty group is left out. */
export const MENU_GROUPS = [
    { id: 'meetings', icon: 'mic' },
    { id: 'tasks', icon: 'inbox' },
    { id: 'write', icon: 'pencil' },
    { id: 'slides', icon: 'presentation' },
    { id: 'find', icon: 'search' },
    { id: 'web', icon: 'newspaper' },
    { id: 'export', icon: 'share-2' },
] as const;
export type MenuGroupId = typeof MENU_GROUPS[number]['id'];

/** The most actions each group may declare. An action has one home: the group of its subject. Raising a limit is the owner's decision. */
export const MENU_GROUP_MAX: Readonly<Record<MenuGroupId, number>> = { meetings: 11, tasks: 9, write: 10, slides: 10, find: 10, web: 10, export: 10 };
/** The most items above the groups, cursor items included. */
export const MENU_TOP_MAX = 4;

/**
 * What one clicked file is, most specific first (the order in which the top items are chosen).
 * A folder, several files and "nothing open" have no facts. `menuFactsOf` (src/ui/menuPorts.ts)
 * computes them with the same tests the commands themselves use.
 */
export const MENU_FACTS = [
    'meeting', 'minutes', 'storyline', 'brief', 'episode', 'handback', 'project',
    'mp3', 'audio', 'web-links', 'adoptable', 'note',
] as const;
export type MenuFact = typeof MENU_FACTS[number];

/** How an action relates to the note that is open. This is the menu's safety contract. */
export type MenuScope =
    /** Works only on the clicked thing. */
    | 'item'
    /** Never reads the open note, so it may be offered wherever the person clicked. */
    | 'global'
    /** Uses the open note when there is one: offered only for the open note, or in the ribbon with nothing open. */
    | 'aware';

export interface ActionMenu {
    readonly group: MenuGroupId;
    readonly scope: MenuScope;
    /** The action works on a clicked file with ANY of these facts. Required for `item`. */
    readonly on?: readonly MenuFact[];
    /**
     * Offered only where the feature's own provider bound it to the clicked thing. For a command
     * that, run by itself, may open something else than the note that is open.
     */
    readonly boundOnly?: true;
}

/** An action that is only in "Search all actions…", said explicitly. */
export type MenuChoice = ActionMenu | 'search-only';

/** The items above the groups, per fact, in order. Only actions that run on the clicked item are ever taken. */
export const TOP_ACTIONS: Readonly<Partial<Record<MenuFact, readonly string[]>>> = Object.freeze({
    // "Update this meeting note" is offered only while it is on, and then the remake is in it: the remake is offered only while it is off.
    meeting: ['update-meeting-note', 'review-meeting-actions', 'copy-meeting-actions', 'export-meeting-docx', 'regenerate-meeting-summary'],
    minutes: ['export-minutes-docx', 'make-google-task'],
    storyline: ['build-presentation-from-storyline'],
    brief: ['newsletter-mark-brief-read'],
    episode: ['newsletter-mark-catchup-listened'],
    handback: ['review-ai-handback'],
    project: ['create-ai-context-pack', 'copy-ai-instructions'],
    mp3: ['play-narration'],
    audio: ['transcribe-audio'],
    note: ['smart-summarize', 'enhance-note', 'find-related', 'export-note', 'make-google-task', 'smart-tag', 'narrate-note'],
});

/** A meeting note's top items while filing is on: the actions come first, then File this note. With filing off `TOP_ACTIONS.meeting` stands as it was. */
export const TOP_MEETING_WITH_FILING: readonly string[] = Object.freeze(['review-meeting-actions', 'file-note', 'update-meeting-note', 'copy-meeting-actions', 'export-meeting-docx', 'regenerate-meeting-summary']);

/**
 * Cursor items in the order they win a place above the groups: what is under the cursor, then
 * what can be done with the selected text. Any other cursor item (a meeting note's, a
 * multi-selection's) follows in arrival order.
 */
export const CURSOR_ORDER: readonly string[] = Object.freeze([
    'digitise-image', 'edit-mermaid-diagram', 'remove-highlight', 'highlight-selection',
    'ask-ai-selection', 'translate-selection', 'quick-peek', 'drop-selection-pending',
]);
