/**
 * Persistence of the Plaud record (data-only key `plaud-ledger`). Fails CLOSED: while the stored record cannot be read the store is
 * not loaded and refuses every save, so no import happens on an empty record (every recording would be offered and imported again).
 * Every operation returns a `Result`; nothing throws past this boundary.
 *
 * A save replaces the in-memory record only after the data file was written, so a failed save leaves the record that is really on
 * disk: a write-ahead intent is either saved or the note is not created.
 */
import type { Plugin } from 'obsidian';
import { Result, ok, err } from '../../core/result';
import { updatePluginData } from '../../core/pluginDataStore';
import { logger } from '../../utils/logger';
import { cloneLedger, decodeLedger, emptyLedger, type PlaudLedger } from './plaudLedger';

export const PLAUD_LEDGER_DATA_KEY = 'plaud-ledger';
/** Unreadable records kept by a reset (the last three), never deleted. */
export const PLAUD_LEDGER_BACKUP_DATA_KEY = 'plaud-ledger-backup';

/** What the service needs from the store. */
export interface PlaudLedgerPort {
    /** A copy: changing it changes nothing until it is saved */
    get(): PlaudLedger;
    save(next: PlaudLedger): Promise<Result<void>>;
}

export class PlaudLedgerStore implements PlaudLedgerPort {
    private ledger: PlaudLedger = emptyLedger();
    private loaded = false;
    private corrupt: string | null = null;
    /** What this store last read or wrote, to notice a record that changed underneath it (sync, an edit) */
    private basis = JSON.stringify(emptyLedger());

    constructor(private readonly plugin: Plugin) {}

    isLoaded(): boolean {
        return this.loaded;
    }

    corruption(): string | null {
        return this.corrupt;
    }

    get(): PlaudLedger {
        return cloneLedger(this.ledger);
    }

    async load(): Promise<Result<PlaudLedger>> {
        let stored: unknown;
        try {
            const data = (await this.plugin.loadData()) as unknown;
            if (data !== null && data !== undefined && (typeof data !== 'object' || Array.isArray(data))) throw new Error('plugin data is not an object');
            stored = (data as Record<string, unknown> | null)?.[PLAUD_LEDGER_DATA_KEY];
        } catch (e) {
            return this.fail(`plugin data could not be read (${e instanceof Error ? e.message : 'unknown error'})`);
        }
        const decoded = decodeLedger(stored);
        if (decoded.status === 'corrupt') return this.fail(decoded.reason);
        this.corrupt = null;
        this.ledger = decoded.ledger;
        this.basis = JSON.stringify(decoded.ledger);
        this.loaded = true;
        return ok(this.get());
    }

    private fail(reason: string): Result<PlaudLedger> {
        logger.error('PlaudImport', `The import record could not be read: ${reason}`);
        this.corrupt = reason;
        this.loaded = false;
        return err('plaud-ledger-corrupt');
    }

    async save(next: PlaudLedger): Promise<Result<void>> {
        if (!this.loaded) return err(this.corrupt !== null ? 'plaud-ledger-corrupt' : 'plaud-ledger-unsaved');
        try {
            let conflict: PlaudLedger | 'corrupt' | null = null;
            const written = await updatePluginData<boolean>(this.plugin, (data) => {
                // The data file as it is NOW (inside the serialized write): one that is not an object is not overwritten.
                if (typeof data !== 'object' || data === null || Array.isArray(data)) return { changed: false, value: false };
                // The record as it is NOW: an unreadable one is never overwritten, and one that changed since this store read it
                // (another computer's import arrived by sync) is not replaced by a decision made on the older copy.
                const current = decodeLedger(data[PLAUD_LEDGER_DATA_KEY]);
                if (current.status === 'corrupt') {
                    conflict = 'corrupt';
                    return { changed: false, value: false };
                }
                if (JSON.stringify(current.ledger) !== this.basis) {
                    conflict = current.ledger;
                    return { changed: false, value: false };
                }
                data[PLAUD_LEDGER_DATA_KEY] = next;
                return { changed: true, value: true };
            });
            if (conflict === 'corrupt') {
                this.corrupt = 'the stored record changed and cannot be read';
                this.loaded = false;
                return err('plaud-ledger-corrupt');
            }
            if (conflict !== null) {
                // Take the newer record in, so the next attempt starts from it.
                this.ledger = conflict;
                this.basis = JSON.stringify(conflict);
                return err('plaud-ledger-conflict');
            }
            if (written !== true) return err('plaud-ledger-unsaved');
        } catch (e) {
            logger.error('PlaudImport', 'Could not save the import record', e);
            return err('plaud-ledger-unsaved');
        }
        this.ledger = cloneLedger(next);
        // Compared in decoded form, like the stored record it is checked against (field order must not read as a conflict).
        const again = decodeLedger(JSON.parse(JSON.stringify(this.ledger)) as unknown);
        this.basis = JSON.stringify(again.status === 'ok' ? again.ledger : this.ledger);
        return ok(undefined);
    }

    /** Start an empty record after keeping a copy of the unreadable one. Only while it is unreadable. */
    async resetCorrupt(): Promise<Result<void>> {
        if (this.corrupt === null) return err('plaud-ledger-unsaved');
        try {
            let healed: PlaudLedger | null = null;
            const done = await updatePluginData<boolean>(this.plugin, (data) => {
                if (typeof data !== 'object' || data === null || Array.isArray(data)) return { changed: false, value: false };
                // The record as it is NOW: if it became readable meanwhile (sync brought a good copy) it is kept, never replaced by an empty one.
                const current = decodeLedger(data[PLAUD_LEDGER_DATA_KEY]);
                if (current.status === 'ok') {
                    healed = current.ledger;
                    return { changed: false, value: true };
                }
                const earlier = Array.isArray(data[PLAUD_LEDGER_BACKUP_DATA_KEY]) ? (data[PLAUD_LEDGER_BACKUP_DATA_KEY] as unknown[]) : [];
                data[PLAUD_LEDGER_BACKUP_DATA_KEY] = [...earlier, { at: new Date().toISOString(), ledger: data[PLAUD_LEDGER_DATA_KEY] ?? null }].slice(-3);
                data[PLAUD_LEDGER_DATA_KEY] = emptyLedger();
                return { changed: true, value: true };
            });
            if (done !== true) return err('plaud-ledger-unsaved');
            if (healed !== null) {
                this.corrupt = null;
                this.ledger = healed;
                this.basis = JSON.stringify(healed);
                this.loaded = true;
                return ok(undefined);
            }
        } catch (e) {
            logger.error('PlaudImport', 'Could not reset the import record', e);
            return err('plaud-ledger-unsaved');
        }
        this.corrupt = null;
        this.ledger = emptyLedger();
        this.basis = JSON.stringify(this.ledger);
        this.loaded = true;
        return ok(undefined);
    }
}
