/**
 * The person's own favourites: action ids in their order, stored in `pickerPinnedCommandIds` (the old name stays, so nothing has to be carried
 * over). A star belongs to an action, never to an entry of the full window. Pure; the caller reads the setting at the moment of saving.
 */
import type { AIOrganiserSettings } from './settings';

/** Shown under "To start with" while a person has none of their own. Stored nowhere, so they are no stars in the short menu. */
export const TO_START_WITH: readonly string[] = Object.freeze(['new-meeting-note', 'record-audio', 'ask-all-notes']);
export const TO_START_ELSE = 'smart-summarize';

export function favouriteIds(settings: Partial<Pick<AIOrganiserSettings, 'pickerPinnedCommandIds'>>): readonly string[] {
    const stored: unknown = settings.pickerPinnedCommandIds;
    return Array.isArray(stored) ? [...new Set(stored.filter((id): id is string => typeof id === 'string'))] : [];
}

/** `at`: the place it had, when a failed save is taken back. */
export function withFavourite(ids: readonly string[], id: string, at = ids.length): string[] {
    return ids.includes(id) ? [...ids] : [...ids.slice(0, at), id, ...ids.slice(at)];
}

export const withoutFavourite = (ids: readonly string[], id: string): string[] => ids.filter((x) => x !== id);
