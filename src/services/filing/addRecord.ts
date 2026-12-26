/**
 * The durable record of an "Add to a note" that writes two notes: saved before the first write, removed after the last step. Kept in the plugin's
 * data file, which sync services copy, so each record names its device and only that one acts on it. A record that cannot be read is left alone.
 */
import type AIOrganiserPlugin from '../../main';
import { updatePluginData } from '../../core/pluginDataStore';
import { isRecord } from '../../utils/typeGuards';
import { logger } from '../../utils/logger';
import type { PendingSource } from '../../utils/noteStructure';
import type { CaptureEntry, CaptureTombstone } from '../captureInbox/captureTypes';
import { deviceId } from '../operations/operationIndex';

export const ADD_TO_NOTE_DATA_KEY = 'add-to-note';

/** What the capture journal held about the note before. */
export interface JournalPlace { entry?: CaptureEntry; tombstone?: CaptureTombstone }

interface Common {
    v: 1; id: string; device: string; startedAt: number; capture: string; target: string; source: PendingSource;
    /** It stood in the other note already: that note is never written, not by the add, not by an Undo, not after a crash */
    had: boolean;
    /** Hashes of the captured note without and with the mark */
    before: string; after: string;
}
export type AddRecord = (Common & { kind: 'add' }) | (Common & { kind: 'undo'; /** The whole captured note before the mark; short, or it would be a link */ captureBefore: string; journalBefore: JournalPlace });

function decode(raw: unknown): AddRecord | null {
    if (!isRecord(raw) || raw.v !== 1 || (raw.kind !== 'add' && raw.kind !== 'undo') || !isRecord(raw.source)) return null;
    if (![raw.id, raw.device, raw.capture, raw.target, raw.before, raw.after, raw.source.title, raw.source.content, raw.source.date].every((s) => typeof s === 'string') || typeof raw.had !== 'boolean') return null;
    if (raw.kind === 'undo' && (typeof raw.captureBefore !== 'string' || !isRecord(raw.journalBefore))) return null;
    return raw as unknown as AddRecord;
}

/** Throws when something else stands there: it is not ours to replace. */
function listOf(data: Record<string, unknown>): unknown[] {
    const raw = data[ADD_TO_NOTE_DATA_KEY];
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) throw new Error('add-to-note: not a list');
    return raw;
}
const others = (list: readonly unknown[], id: string): unknown[] => list.filter((r) => !isRecord(r) || r.id !== id);

/** This device's records. Rejects when the data file cannot be read. */
export async function readRecords(plugin: AIOrganiserPlugin): Promise<AddRecord[]> {
    const data: unknown = await plugin.loadData();
    if (!isRecord(data)) return [];
    const mine = deviceId(plugin), all = listOf(data).map(decode);
    if (all.includes(null)) logger.warn('Filing', 'A record of an added note could not be read and is left alone');
    return all.filter((r): r is AddRecord => r !== null && r.device === mine);
}

/** False when it could not be saved. It takes the place of an older one of the same note: what the person does last counts, not what was left open before. */
export async function saveRecord(plugin: AIOrganiserPlugin, record: AddRecord): Promise<boolean> {
    try {
        await updatePluginData(plugin, (data) => { data[ADD_TO_NOTE_DATA_KEY] = [...listOf(data).filter((raw) => { const r = decode(raw); return r === null || r.device !== record.device || r.capture !== record.capture; }), record]; return { changed: true }; });
        return true;
    } catch (e) {
        logger.error('Filing', 'The record of an added note could not be saved', e);
        return false;
    }
}

/** A record that stays is harmless: what it names is done, and the next start sees that. */
export async function dropRecord(plugin: AIOrganiserPlugin, id: string): Promise<void> {
    try {
        await updatePluginData(plugin, (data) => {
            const list = listOf(data), rest = others(list, id);
            if (rest.length === list.length) return { changed: false };
            if (rest.length > 0) data[ADD_TO_NOTE_DATA_KEY] = rest; else delete data[ADD_TO_NOTE_DATA_KEY];
            return { changed: true };
        });
    } catch (e) { logger.warn('Filing', 'The record of an added note could not be removed', e); }
}
