/**
 * Persistence of the processing journal (data key `plaud-processing`). Fails CLOSED like the Plaud record: while the stored journal
 * cannot be read the store refuses every save, so no work is repeated on an empty journal. A save that finds the stored journal
 * changed underneath it (sync) takes the newer one in and reports a conflict instead of overwriting it.
 */
import type { Plugin } from 'obsidian';
import { Result, ok, err } from '../../core/result';
import { updatePluginData } from '../../core/pluginDataStore';
import { logger } from '../../utils/logger';
import { PROCESSING_DATA_KEY, cloneJournal, decodeJournal, emptyJournal, type ProcessingJournal } from './processingJournal';

export interface ProcessingJournalPort {
    get(): ProcessingJournal;
    save(next: ProcessingJournal): Promise<Result<void>>;
}

export class ProcessingJournalStore implements ProcessingJournalPort {
    private journal: ProcessingJournal = emptyJournal();
    private loaded = false;
    private corrupt: string | null = null;
    private basis = JSON.stringify(emptyJournal());

    constructor(private readonly plugin: Plugin) {}

    isLoaded(): boolean { return this.loaded; }
    corruption(): string | null { return this.corrupt; }
    get(): ProcessingJournal { return cloneJournal(this.journal); }

    async load(): Promise<Result<ProcessingJournal>> {
        let stored: unknown;
        try {
            const data = (await this.plugin.loadData()) as unknown;
            if (data !== null && data !== undefined && (typeof data !== 'object' || Array.isArray(data))) throw new Error('plugin data is not an object');
            stored = (data as Record<string, unknown> | null)?.[PROCESSING_DATA_KEY];
        } catch (e) {
            return this.fail(`plugin data could not be read (${e instanceof Error ? e.message : 'unknown error'})`);
        }
        const decoded = decodeJournal(stored);
        if (decoded.status === 'corrupt') return this.fail(decoded.reason);
        this.corrupt = null;
        this.journal = decoded.journal;
        this.basis = JSON.stringify(decoded.journal);
        this.loaded = true;
        return ok(this.get());
    }

    private fail(reason: string): Result<ProcessingJournal> {
        logger.error('MeetingPipeline', `The processing record could not be read: ${reason}`);
        this.corrupt = reason;
        this.loaded = false;
        return err('plaud-process-journal-corrupt');
    }

    async save(next: ProcessingJournal): Promise<Result<void>> {
        if (!this.loaded) return err('plaud-process-journal-corrupt');
        try {
            let conflict: ProcessingJournal | 'corrupt' | null = null;
            const written = await updatePluginData<boolean>(this.plugin, (data) => {
                if (typeof data !== 'object' || data === null || Array.isArray(data)) return { changed: false, value: false };
                const current = decodeJournal(data[PROCESSING_DATA_KEY]);
                if (current.status === 'corrupt') { conflict = 'corrupt'; return { changed: false, value: false }; }
                if (JSON.stringify(current.journal) !== this.basis) { conflict = current.journal; return { changed: false, value: false }; }
                data[PROCESSING_DATA_KEY] = next;
                return { changed: true, value: true };
            });
            if (conflict === 'corrupt') { this.corrupt = 'the stored record changed and cannot be read'; this.loaded = false; return err('plaud-process-journal-corrupt'); }
            if (conflict !== null) { this.journal = conflict; this.basis = JSON.stringify(conflict); return err('plaud-process-journal-conflict'); }
            if (written !== true) return err('plaud-process-journal-corrupt');
        } catch (e) {
            logger.error('MeetingPipeline', 'Could not save the processing record', e);
            return err('plaud-process-journal-corrupt');
        }
        this.journal = cloneJournal(next);
        this.basis = JSON.stringify(this.journal);
        return ok(undefined);
    }
}
