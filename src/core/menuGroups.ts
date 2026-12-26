/**
 * The subject groups of the actions, and the facts about a clicked item that
 * decide which actions fit it. The rows of the menu are in `noteKind.ts`; the groups are not drawn there, they
 * order what the full window lists for a thing.
 *
 * Pure data, no imports. Which group an action belongs to is declared per action in
 * `actionRegistry.ts` (`menu`), never here.
 */

/** The order of the subjects. */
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
/** The most rows of a menu. */
export const MENU_TOP_MAX = 5;

/**
 * What one clicked thing is. Which rows follow from it is decided in `noteKind.ts`; an action says which facts it works on (`on`).
 * Several files and "nothing open" have no facts, a folder at most `inbox`. `menuFactsOf` (src/ui/menuPorts.ts)
 * computes them with the same tests the commands themselves use.
 */
export const MENU_FACTS = [
    'meeting', 'minutes', 'storyline', 'brief', 'episode', 'handback', 'project',
    'mp3', 'audio', 'picture', 'pdf', 'canvas', 'web-links', 'sources', 'adoptable', 'note',
    // Marks: what waits on a meeting note, what the note is for, where it stands, what is in it
    'names-waiting', 'actions-pending', 'coming-meeting', 'person', 'inbox', 'empty', 'mostly-link', 'video',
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
    /**
     * The action works on a clicked file with ANY of these facts. Required for `item`. On an `aware` action: files it has a handler
     * of its own for (`ACTION_TARGET_HANDLERS`), which takes that file and leaves the open note alone.
     */
    readonly on?: readonly MenuFact[];
    /**
     * Offered only where the feature's own provider bound it to the clicked thing. For a command
     * that, run by itself, may open something else than the note that is open.
     */
    readonly boundOnly?: true;
    /**
     * On a clicked note that is not open: show that note first, then run. For an action that writes in the text, stands beside the note
     * or takes its context from it. Such a command takes its note before its first wait, or in the window it opens at once.
     */
    readonly opens?: true;
}

/** An action that is only in "Search all actions…", said explicitly. */
export type MenuChoice = ActionMenu | 'search-only';
