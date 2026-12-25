/** One change of the person's favourites, from the star in the full window or from the settings: shown at once, saved in turn, taken back when it cannot be saved. */
import { Notice } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { saveSettingsData } from '../core/pluginDataStore';
import { favouriteIds, withFavourite, withoutFavourite } from '../core/favourites';
import { logger } from '../utils/logger';
import { inTurn } from './settings/saveSetting';

type Ids = readonly string[];
/** Doing one twice changes nothing more, so the changes that wait can be done again on what is saved. */
type Change = (ids: Ids) => string[];
interface Line { saved: Ids; readonly waiting: Set<Change> }

const lines = new WeakMap<object, Line>();

export function changeFavourites(plugin: AIOrganiserPlugin, change: Change, draw: () => void): Promise<void> {
    const line = lines.get(plugin) ?? { saved: [], waiting: new Set<Change>() };
    lines.set(plugin, line);
    if (line.waiting.size === 0) line.saved = favouriteIds(plugin.settings);
    line.waiting.add(change);
    plugin.settings.pickerPinnedCommandIds = change(favouriteIds(plugin.settings));
    draw();
    return inTurn(plugin, 'pickerPinnedCommandIds', async () => {
        // An earlier save took this one along
        if (!line.waiting.has(change)) return;
        const written = favouriteIds(plugin.settings);
        const along = [...line.waiting];
        try {
            await saveSettingsData(plugin, plugin.settings);
            line.saved = written;
            along.forEach((c) => line.waiting.delete(c));
        } catch (e) {
            logger.warn('UI', 'A favourite could not be saved', e);
            line.waiting.delete(change);
            // What is saved, with the changes that still wait: only this one is taken back
            plugin.settings.pickerPinnedCommandIds = [...line.waiting].reduce<Ids>((ids, next) => next(ids), line.saved).slice();
            draw();
            new Notice(plugin.t.pluginMenu.window.starFailed, 10000);
        }
    });
}

export function toggleFavourite(plugin: AIOrganiserPlugin, id: string, draw: () => void): Promise<void> {
    const has = favouriteIds(plugin.settings).includes(id);
    return changeFavourites(plugin, (ids) => (has ? withoutFavourite(ids, id) : withFavourite(ids, id)), draw);
}
