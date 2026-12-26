/**
 * What an action is called in the menu of one clicked thing: short, and about that thing ("Ask about this PDF"). Everywhere else it keeps
 * its registry name, and the search of the full window finds both. An action without a name here is called the same on every surface.
 */
import type { Translations } from '../i18n/types';
import type { MenuFact } from './menuGroups';

export type RowNameKey = keyof Translations['pluginMenu']['rows'];

const NAMES: Readonly<Record<string, RowNameKey>> = {
    'chat-with-ai': 'askNote', 'digitise-image': 'readPicture', 'ask-ai-selection': 'askText', 'translate-selection': 'translateText',
};
/** The first fact that is true decides. */
const BY_FACT: Readonly<Record<string, readonly (readonly [MenuFact, RowNameKey | null])[]>> = {
    'smart-summarize': [['pdf', 'summarizePdf'], ['video', 'summarizeVideo']],
    // On an empty note there is nothing to ask about, and the window itself chooses what the talk is about
    'chat-with-ai': [['pdf', 'askPdf'], ['meeting', 'askMeeting'], ['empty', null]],
    'quick-peek': [['video', 'peekOne']],
    'transcribe-audio': [['audio', 'textFromSound']],
};

export function rowNameKey(id: string, facts: ReadonlySet<MenuFact>, on: { readonly marked: boolean; readonly several: boolean }): RowNameKey | null {
    if (id === 'make-google-task' && on.marked) return 'taskOfText';
    if (id === 'add-to-pending-integration') return on.marked ? 'keepText' : null;
    if (id === 'smart-tag') return on.several ? 'tagFiles' : null;
    const found = BY_FACT[id]?.find(([fact]) => facts.has(fact));
    return found ? found[1] : NAMES[id] ?? null;
}
/** All names an action has in the menus, for the search. */
export function menuNamesOf(t: Translations, id: string): string[] {
    const keys = [NAMES[id], ...(BY_FACT[id] ?? []).map(([, key]) => key), ...(id === 'make-google-task' ? ['taskOfText' as const] : []), ...(id === 'smart-tag' ? ['tagFiles' as const] : []), ...(id === 'add-to-pending-integration' ? ['keepText' as const] : [])];
    return [...new Set(keys.filter((k): k is RowNameKey => !!k))].map((k) => t.pluginMenu.rows[k]);
}
/** Every action with a name of its own in a menu, for the tests. */
export const NAMED_IDS: readonly string[] = [...new Set([...Object.keys(NAMES), ...Object.keys(BY_FACT), 'smart-tag', 'make-google-task', 'add-to-pending-integration'])];
