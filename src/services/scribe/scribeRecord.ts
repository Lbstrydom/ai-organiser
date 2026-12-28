/**
 * What has been imported from the Scribe (data-only key `kindle-scribe-record`): per book or notebook the blocks written to
 * its note, per file which blocks it held, and the readings the AI has given but that are not in a note yet (so that a
 * cancel or a failed write never pays twice). A record that cannot be read stops the import: nothing is removed on it.
 */
import type { Plugin } from 'obsidian';
import { Result, ok, err } from '../../core/result';
import { updatePluginData } from '../../core/pluginDataStore';
import { logger } from '../../utils/logger';
import { isRecord } from '../../utils/typeGuards';
import type { ItemKind } from './scribeParse';

export const SCRIBE_RECORD_KEY = 'kindle-scribe-record';
export const SCRIBE_RECORD_BACKUP_KEY = 'kindle-scribe-record-backup';
export const MAX_READINGS = 500;

export interface Block {
    id: string;
    /** Hash of what never changes: what the Kindle wrote, not where the note put it. */
    fp: string;
    kind: ItemKind | 'page';
    place?: string;
    color?: string;
    date?: string;
    /** Stroke shapes of handwriting, for matching it in a later export. */
    shape?: number[][];
    /** Notebook page ink grid. */
    thumb?: string;
    /** The AI could not read it: the note holds the picture only. */
    unread?: boolean;
    /** Hash of the block's text as written, to tell whether the person has changed it. */
    written?: string;
    /** The same with its picture links naming the file alone; absent in records of earlier versions */
    words?: string;
    /** This page was added to on the Kindle, and that block took its place (the time of the file that did). */
    supersededBy?: string;
    supersededAt?: number;
}

export interface Source {
    kind: 'book' | 'notebook';
    title: string;
    /** File name without `.pdf` and a trailing ` (n)`. */
    base: string;
    notePath: string;
    /** The note was there before the import and the person chose to add to it: its properties are theirs. */
    adopted?: boolean;
    newestMtime: number;
    blocks: Block[];
}

export interface FileEntry {
    sourceId: string;
    name: string;
    mtime: number;
    /** Block ids for everything the file holds. */
    ids: string[];
    /** Everything the file declares was read. */
    complete: boolean;
}

export interface ScribeRecord {
    v: 1;
    sources: Record<string, Source>;
    /** By SHA-256 of the file. */
    files: Record<string, FileEntry>;
    /** By picture hash. */
    readings: Record<string, string>;
}

export const emptyRecord = (): ScribeRecord => ({ v: 1, sources: {}, files: {}, readings: {} });

const isBlock = (b: unknown): b is Block => isRecord(b) && typeof b.id === 'string' && typeof b.fp === 'string' && typeof b.kind === 'string';
const isSource = (s: unknown): s is Source => isRecord(s) && (s.kind === 'book' || s.kind === 'notebook') && typeof s.title === 'string'
    && typeof s.base === 'string' && typeof s.notePath === 'string' && typeof s.newestMtime === 'number' && Array.isArray(s.blocks) && s.blocks.every(isBlock);
const isFile = (f: unknown): f is FileEntry => isRecord(f) && typeof f.sourceId === 'string' && typeof f.name === 'string'
    && typeof f.mtime === 'number' && Array.isArray(f.ids) && f.ids.every((i) => typeof i === 'string') && typeof f.complete === 'boolean';

export function decodeRecord(stored: unknown): Result<ScribeRecord> {
    if (stored === undefined || stored === null) return ok(emptyRecord());
    if (!isRecord(stored) || stored.v !== 1 || !isRecord(stored.sources) || !isRecord(stored.files) || !isRecord(stored.readings)) return err('scribe-record-corrupt');
    if (!Object.values(stored.sources).every(isSource) || !Object.values(stored.files).every(isFile) || !Object.values(stored.readings).every((r) => typeof r === 'string')) return err('scribe-record-corrupt');
    return ok(stored as unknown as ScribeRecord);
}

/** The record as the import sees it. Every change is made to the record as it is in the data file at that moment. */
export interface RecordPort {
    load(): Promise<Result<ScribeRecord>>;
    change(mutate: (record: ScribeRecord) => void): Promise<Result<ScribeRecord>>;
}

export class ScribeRecordStore implements RecordPort {
    constructor(private readonly plugin: Plugin) {}

    async load(): Promise<Result<ScribeRecord>> {
        try {
            const data = (await this.plugin.loadData()) as unknown;
            return decodeRecord(isRecord(data) ? data[SCRIBE_RECORD_KEY] : undefined);
        } catch (e) {
            logger.error('Scribe', 'The import record could not be read', e);
            return err('scribe-record-corrupt');
        }
    }

    async change(mutate: (record: ScribeRecord) => void): Promise<Result<ScribeRecord>> {
        try {
            const next = await updatePluginData<ScribeRecord | null>(this.plugin, (data) => {
                if (!isRecord(data)) return { changed: false, value: null };
                const now = decodeRecord(data[SCRIBE_RECORD_KEY]);
                if (!now.ok) return { changed: false, value: null };
                const record = JSON.parse(JSON.stringify(now.value)) as ScribeRecord;
                mutate(record);
                for (const hash of Object.keys(record.readings).slice(0, -MAX_READINGS)) delete record.readings[hash];
                data[SCRIBE_RECORD_KEY] = record;
                return { changed: true, value: record };
            });
            return next ? ok(next) : err('scribe-record-unsaved');
        } catch (e) {
            logger.error('Scribe', 'Could not save the import record', e);
            return err('scribe-record-unsaved');
        }
    }

    /** Start again after keeping a copy of the unreadable record. Notes keep their markers, so nothing is added twice. */
    async reset(): Promise<Result<void>> {
        try {
            const written = await updatePluginData<boolean>(this.plugin, (data) => {
                if (!isRecord(data)) return { changed: false, value: false };
                data[SCRIBE_RECORD_BACKUP_KEY] = data[SCRIBE_RECORD_KEY] ?? null;
                data[SCRIBE_RECORD_KEY] = emptyRecord();
                return { changed: true, value: true };
            });
            return written ? ok(undefined) : err('scribe-record-unsaved');
        } catch (e) {
            logger.error('Scribe', 'Could not reset the import record', e);
            return err('scribe-record-unsaved');
        }
    }
}
