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
    /** The last state known to be on disk. A failed save puts the optimistic state back to this, so the next writer never builds on a change that was not stored. */
    private committed: ProcessingJournal = emptyJournal();
    /** Saves run one at a time, in the order they were asked for. Two writers in this process (the import hook and the queue worker) must never overlap. */
    private chain: Promise<unknown> = Promise.resolve();
    /** Bumped when the stored record turns out newer than ours: a save asked for BEFORE that was built on the old state and must not overwrite it. */
    private epoch = 0;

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
        this.committed = cloneJournal(decoded.journal);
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
        const snapshot = cloneJournal(next);
        const asked = this.epoch;
        // What the next `get()` returns is already the state this save will write, so a second writer builds on it instead of on the old one.
        this.journal = snapshot;
        const run = this.chain.then(() => this.write(snapshot, asked));
        this.chain = run.catch(() => undefined);
        return run;
    }

    private async write(next: ProcessingJournal, asked: number): Promise<Result<void>> {
        if (!this.loaded) return err('plaud-process-journal-corrupt');
        if (asked !== this.epoch) return err('plaud-process-journal-conflict');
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
            if (conflict === 'corrupt') { this.journal = cloneJournal(this.committed); this.epoch++; this.corrupt = 'the stored record changed and cannot be read'; this.loaded = false; return err('plaud-process-journal-corrupt'); }
            if (conflict !== null) { this.epoch++; this.journal = conflict; this.committed = cloneJournal(conflict); this.basis = JSON.stringify(conflict); return err('plaud-process-journal-conflict'); }
            if (written !== true) { this.journal = cloneJournal(this.committed); this.epoch++; return err('plaud-process-journal-corrupt'); }
        } catch (e) {
            logger.error('MeetingPipeline', 'Could not save the processing record', e);
            this.journal = cloneJournal(this.committed); this.epoch++;
            return err('plaud-process-journal-corrupt');
        }
        // Compared in decoded form, like the stored record it is checked against (field order must not read as a conflict).
        const again = decodeJournal(JSON.parse(JSON.stringify(next)) as unknown);
        this.basis = JSON.stringify(again.status === 'ok' ? again.journal : next);
        this.committed = cloneJournal(next);
        return ok(undefined);
    }
}
