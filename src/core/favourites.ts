/**
 * The person's own favourites: action ids in their order, stored in `pickerPinnedCommandIds` (the old name stays, so nothing has to be carried
 * over). A star belongs to an action, never to an entry of the full window. Pure; the caller reads the setting at the moment of saving.
 */
import { REPLACED_IDS } from './actionRegistry';
import type { AIOrganiserSettings } from './settings';

/** Shown under "To start with" while a person has none of their own. Stored nowhere, so they are no stars in the short menu. */
export const TO_START_WITH: readonly string[] = Object.freeze(['new-meeting-note', 'record-audio', 'ask-all-notes']);
export const TO_START_ELSE = 'smart-summarize';

export function favouriteIds(settings: Partial<Pick<AIOrganiserSettings, 'pickerPinnedCommandIds'>>): readonly string[] {
    const stored: unknown = settings.pickerPinnedCommandIds;
    return Array.isArray(stored) ? [...new Set(stored.filter((id): id is string => typeof id === 'string').map((id) => REPLACED_IDS[id] ?? id))] : [];
}

export const withFavourite = (ids: readonly string[], id: string): string[] => (ids.includes(id) ? [...ids] : [...ids, id]);

export const withoutFavourite = (ids: readonly string[], id: string): string[] => ids.filter((x) => x !== id);
