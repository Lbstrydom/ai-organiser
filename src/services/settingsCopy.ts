/**
 * The copy of the settings that is made before `removedSettings.ts` takes old names out: `settings-before-clean-up.json` in the plugin folder.
 * `settings` is the whole file at the first clean-up and is never overwritten. `later` holds, per removed name, the newest value that an older
 * version on another device wrote back, so the file cannot grow. Nothing whose name looks like a key or a password is ever in it.
 */
import type { DataAdapter } from 'obsidian';
import { REMOVED_SETTINGS } from '../core/removedSettings';
import { stripDataOnlyKeys } from '../core/pluginDataStore';
import { ok, err, type Result } from '../core/result';

type Bag = Record<string, unknown>;
interface SettingsCopy { savedAt: string; settings: Bag; later?: Bag }

const SECRET_NAME = /key|secret|token|password|cookie|credential/i;
const isBag = (v: unknown): v is Bag => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The value without any field whose name says that it is secret, at any depth. */
function withoutSecrets(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(withoutSecrets);
    if (!isBag(value)) return value;
    return Object.fromEntries(Object.entries(value).filter(([name]) => !SECRET_NAME.test(name)).map(([name, v]) => [name, withoutSecrets(v)]));
}

/** Every removed name as it stands in the file. None of them holds a secret; one has the word in its name. */
function removedValues(stored: Bag): Bag {
    return Object.fromEntries(REMOVED_SETTINGS.filter((name) => Object.prototype.hasOwnProperty.call(stored, name)).map((name) => [name, stored[name]]));
}

async function readCopy(adapter: DataAdapter, path: string): Promise<SettingsCopy | null> {
    if (!await adapter.exists(path)) return null;
    const text = await adapter.read(path);
    try {
        const parsed: unknown = JSON.parse(text);
        return isBag(parsed) && isBag(parsed.settings) ? parsed as unknown as SettingsCopy : null;
    } catch {
        return null; // half written by a stopped save: the settings file still has everything, so a new one is made
    }
}

/** Keep what the file holds now. `first`: this device had no copy yet. An error means that nothing may be taken out. Never rejects. */
export async function keepSettingsCopy(adapter: DataAdapter, dir: string, stored: Bag, now: string): Promise<Result<{ first: boolean }>> {
    const path = `${dir}/settings-before-clean-up.json`;
    try {
        const old = await readCopy(adapter, path);
        const values = removedValues(stored);
        let next: SettingsCopy;
        if (old) {
            const known: Bag = { ...old.settings, ...old.later };
            const news = Object.fromEntries(Object.entries(values).filter(([name, value]) => JSON.stringify(value) !== JSON.stringify(known[name])));
            if (Object.keys(news).length === 0) return ok({ first: false });
            next = { ...old, later: { ...old.later, ...news } };
        } else {
            next = { savedAt: now, settings: { ...withoutSecrets(stripDataOnlyKeys(stored)) as Bag, ...values } };
        }
        const text = JSON.stringify(next, null, 2);
        await adapter.write(path, text);
        return await adapter.read(path) === text ? ok({ first: !old }) : err('settings-copy-incomplete');
    } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
    }
}
