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
    return saveSettingsOf(plugin, key, { [key]: value } as Partial<AIOrganiserSettings>);
}

/** The same for several settings that one control changes together; `name` is the control. */
export function saveSettingsOf(plugin: AIOrganiserPlugin, name: string, values: Partial<AIOrganiserSettings>): Promise<SettingSaved> {
    const line = lineOf(plugin, name);
    const mine = ++line.latest;
    // Changes of different settings are kept apart where everything is written, in `pluginDataStore`.
    return inTurn(plugin, name, async (): Promise<SettingSaved> => {
        if (mine !== line.latest) return 'overtaken';
        const keys = Object.keys(values) as (keyof AIOrganiserSettings)[];
        const before = Object.fromEntries(keys.map((key) => [key, plugin.settings[key]]));
        Object.assign(plugin.settings, values);
        try {
            await plugin.saveSettings();
            return 'saved';
        } catch (e) {
            logger.warn('Settings', `${name} could not be saved`, e);
            // Something else, a rename for example, may have changed one meanwhile: that stays.
            Object.assign(plugin.settings, Object.fromEntries(keys.filter((key) => plugin.settings[key] === values[key]).map((key) => [key, before[key]])));
            return mine === line.latest ? 'failed' : 'overtaken';
        }
    });
}
