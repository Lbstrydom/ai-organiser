/**
 * One setting changed from a control, saved one at a time. A control can change again while its last change is still being saved: the changes
 * wait for each other, so a save that fails puts back the value that really is the saved one and never a newer choice. A change that a newer
 * one has overtaken before its turn is not saved at all.
 */
import type AIOrganiserPlugin from '../../main';
import type { AIOrganiserSettings } from '../../core/settings';
import { logger } from '../../utils/logger';

/** `overtaken`: a newer change of the same setting decides, so the control is left alone. */
export type SettingSaved = 'saved' | 'failed' | 'overtaken';

interface Line { latest: number; tail: Promise<unknown> }
const lines = new WeakMap<object, Map<string, Line>>();

function lineOf(plugin: AIOrganiserPlugin, key: string): Line {
    const own = lines.get(plugin) ?? new Map<string, Line>();
    lines.set(plugin, own);
    const line = own.get(key) ?? { latest: 0, tail: Promise.resolve() };
    own.set(key, line);
    return line;
}

/** A change of several settings that belong together: it starts when the one before it has been saved or put back. */
export function inTurn<T>(plugin: AIOrganiserPlugin, key: string, change: () => Promise<T>): Promise<T> {
    const line = lineOf(plugin, key);
    const run = line.tail.then(change);
    line.tail = run.catch(() => undefined);
    return run;
}

export function saveSetting<K extends keyof AIOrganiserSettings>(plugin: AIOrganiserPlugin, key: K, value: AIOrganiserSettings[K]): Promise<SettingSaved> {
    const line = lineOf(plugin, key);
    const mine = ++line.latest;
    // Changes of different settings are kept apart where everything is written, in `pluginDataStore`.
    return inTurn(plugin, key, async (): Promise<SettingSaved> => {
        if (mine !== line.latest) return 'overtaken';
        const before = plugin.settings[key];
        plugin.settings[key] = value;
        try {
            await plugin.saveSettings();
            return 'saved';
        } catch (e) {
            logger.warn('Settings', `${key} could not be saved`, e);
            // Something else, a rename for example, may have changed it meanwhile: that stays.
            if (plugin.settings[key] === value) plugin.settings[key] = before;
            return mine === line.latest ? 'failed' : 'overtaken';
        }
    });
}
