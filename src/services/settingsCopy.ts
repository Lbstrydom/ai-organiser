/**
 * The copy of the settings that is made before `removedSettings.ts` takes old names out: `settings-before-clean-up.json` in the plugin folder.
 * It is the whole file at the first clean-up and is never written again. When an older version on another device writes old names back, their newest
 * values go into a second file, and into its spare before it, so a save that stops halfway never damages the only place where a value is kept. Nothing whose name looks like a key or a password is
 * ever in them, except the removed names themselves, and none of those holds one.
 */
import type { DataAdapter } from 'obsidian';
import { REMOVED_SETTINGS } from '../core/removedSettings';
import { stripDataOnlyKeys } from '../core/pluginDataStore';
import { ok, err, type Result } from '../core/result';
import { logger } from '../utils/logger';

type Bag = Record<string, unknown>;
interface SettingsCopy { savedAt: string; settings: Bag }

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
        return null; // half written by a stopped save, and nothing is taken out before a save is read back whole: a new one can be made
    }
}

async function writeCopy(adapter: DataAdapter, path: string, copy: SettingsCopy): Promise<Result<void>> {
    const text = JSON.stringify(copy, null, 2);
    await adapter.write(path, text);
    return await adapter.read(path) === text ? ok(undefined) : err('settings-copy-incomplete');
}

/** Keep what the file holds now. `first`: this device had no copy yet. An error means that nothing may be taken out. Never rejects. */
export async function keepSettingsCopy(adapter: DataAdapter, dir: string, stored: Bag, now: string): Promise<Result<{ first: boolean }>> {
    const firstPath = `${dir}/settings-before-clean-up.json`, laterPath = `${dir}/settings-before-clean-up-later.json`, sparePath = `${dir}/settings-before-clean-up-later-spare.json`;
    try {
        const values = removedValues(stored);
        const original = await readCopy(adapter, firstPath);
        if (!original) {
            const written = await writeCopy(adapter, firstPath, { savedAt: now, settings: { ...withoutSecrets(stripDataOnlyKeys(stored)) as Bag, ...values } });
            return written.ok ? ok({ first: true }) : written;
        }
        const later = (await readCopy(adapter, laterPath) ?? await readCopy(adapter, sparePath))?.settings ?? {};
        const known: Bag = { ...original.settings, ...later };
        const news = Object.fromEntries(Object.entries(values).filter(([name, value]) => JSON.stringify(value) !== JSON.stringify(known[name])));
        if (Object.keys(news).length === 0) return ok({ first: false });
        const next = { savedAt: now, settings: { ...later, ...news } };
        const spare = await writeCopy(adapter, sparePath, next);
        const written = spare.ok ? await writeCopy(adapter, laterPath, next) : spare;
        return written.ok ? ok({ first: false }) : written;
    } catch (e) {
        logger.warn('Settings', 'The old settings could not be copied', e);
        return err('settings-copy-failed');
    }
}
