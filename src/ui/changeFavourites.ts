/** One change of the person's favourites, from the star in the full window or from the settings: shown at once, saved in turn, taken back when it cannot be saved. */
import { Notice } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { saveSettingsData } from '../core/pluginDataStore';
import { favouriteIds, withFavourite, withoutFavourite } from '../core/favourites';
import { logger } from '../utils/logger';
import { inTurn } from './settings/saveSetting';

type Ids = readonly string[];

function changeFavourites(plugin: AIOrganiserPlugin, next: (ids: Ids) => string[], back: (ids: Ids) => string[], draw: () => void): Promise<void> {
    const set = (change: (ids: Ids) => string[]): void => { plugin.settings.pickerPinnedCommandIds = change(favouriteIds(plugin.settings)); draw(); };
    set(next);
    return inTurn(plugin, 'pickerPinnedCommandIds', async () => {
        try { await saveSettingsData(plugin, plugin.settings); } catch (e) {
            logger.warn('UI', 'A favourite could not be saved', e);
            // Only this change is taken back, so one made after it stays
            set(back);
            new Notice(plugin.t.pluginMenu.window.starFailed, 10000);
        }
    });
}

export function toggleFavourite(plugin: AIOrganiserPlugin, id: string, draw: () => void): Promise<void> {
    const at = favouriteIds(plugin.settings).indexOf(id);
    const add = (ids: Ids): string[] => withFavourite(ids, id, at < 0 ? undefined : at);
    const remove = (ids: Ids): string[] => withoutFavourite(ids, id);
    return at < 0 ? changeFavourites(plugin, add, remove, draw) : changeFavourites(plugin, remove, add, draw);
}

export function removeAllFavourites(plugin: AIOrganiserPlugin, draw: () => void): Promise<void> {
    const had = favouriteIds(plugin.settings);
    return changeFavourites(plugin, () => [], (now) => [...had, ...now.filter((id) => !had.includes(id))], draw);
}
