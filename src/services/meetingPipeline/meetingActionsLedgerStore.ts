/**
 * Persistence of the meeting-actions ledger (data key `meeting-actions`) plus its append-only decisions log. Fails CLOSED: while the
 * stored ledger cannot be read, saves are refused. A decision is appended to the device's log BEFORE the data-key save, so a
 * corrupt or lost ledger is rebuilt from its backup copy and the log (never reset to empty).
 */
import type { Plugin } from 'obsidian';
import { Result, ok, err } from '../../core/result';
import { updatePluginData } from '../../core/pluginDataStore';
import { logger } from '../../utils/logger';
import { combine, logRecords, toRecord } from './decisionFile';
import { MEETING_ACTIONS_KEY, cloneLedger, decodeLedger, emptyLedger, replayLog, serialiseLogRecord, type LogRecord, type MeetingActionsLedger } from './meetingActionsLedger';

const BACKUP_KEY = `${MEETING_ACTIONS_KEY}-backup`;

export interface LogAdapter {
    exists(path: string): Promise<boolean>;
    read(path: string): Promise<string>;
    append(path: string, text: string): Promise<void>;
    write(path: string, text: string): Promise<void>;
    mkdir(path: string): Promise<void>;
}

/**
 * The comparison form of a ledger: exactly what `decodeLedger` returns for it once stored. The conflict check compares the stored record
 * (decoded) with the last one this device wrote; comparing the in-memory object instead reports a conflict after our OWN previous save
 * whenever the revisions were built with their fields in another order.
 */
export function canonicalBasis(ledger: MeetingActionsLedger): string {
    const decoded = decodeLedger(JSON.parse(JSON.stringify(ledger)) as unknown);
    return JSON.stringify(decoded.status === 'ok' ? decoded.ledger : ledger);
}

export class MeetingActionsLedgerStore {
    private ledger: MeetingActionsLedger = emptyLedger();
    private loaded = false;
    /** Goes up whenever the ledger held here changes */
    stamp = 0;
    private corrupt: string | null = null;
    private basis = JSON.stringify(emptyLedger());

    constructor(private readonly plugin: Plugin, private readonly adapter: LogAdapter, private readonly folder: () => string, private readonly deviceId: () => string, private readonly saved: () => void = () => undefined, private readonly me: () => string = () => '') {}

    isLoaded(): boolean { return this.loaded; }
    corruption(): string | null { return this.corrupt; }
    get(): MeetingActionsLedger { return cloneLedger(this.ledger); }
    /** Take in what other devices decided without storing it: for when that failed. It is in their files, and stored with the next decision. */
    adopt(next: MeetingActionsLedger): void { this.ledger = cloneLedger(next); this.stamp++; }
    private logPath(): string { return `${this.folder()}/log-${this.deviceId().replace(/[^a-z0-9-]/gi, '')}.jsonl`; }

    async load(): Promise<Result<MeetingActionsLedger>> {
        let data: Record<string, unknown> | null;
        try {
            const raw = (await this.plugin.loadData()) as unknown;
            if (raw !== null && raw !== undefined && (typeof raw !== 'object' || Array.isArray(raw))) throw new Error('plugin data is not an object');
            data = raw as Record<string, unknown> | null;
        } catch (e) {
            return this.fail(`plugin data could not be read (${e instanceof Error ? e.message : 'unknown error'})`);
        }
        const main = decodeLedger(data?.[MEETING_ACTIONS_KEY]);
        let base: MeetingActionsLedger;
        if (main.status === 'ok') base = main.ledger;
        else {
            // The record is damaged: rebuild from the backup copy and the log. What cannot be established is quarantined, not forgotten.
            const backup = decodeLedger(data?.[BACKUP_KEY]);
            base = backup.status === 'ok' ? backup.ledger : emptyLedger();
            // No backup and no log: nothing proves what was decided, so an empty ledger would offer every sent action again. Refuse instead.
            let hasLog = false;
            try { hasLog = await this.adapter.exists(this.logPath()); } catch { hasLog = false; }
            if (backup.status !== 'ok' && !hasLog) return this.fail(`${main.reason}, and there is no backup or log to rebuild it from`);
            logger.warn('MeetingPipeline', `The actions record was rebuilt from its backup and log: ${main.reason}`);
        }
        let rebuilt = base;
        try {
            const path = this.logPath();
            if (await this.adapter.exists(path)) {
                const text = await this.adapter.read(path);
                // Another device's copy of the plugin data may have come over this one's: its number is then no sign that a decision of the log is in it.
                rebuilt = combine(replayLog(base, text).ledger, [{ v: 1, device: this.me(), base: null, records: logRecords(text, this.me()) }], this.me());
            }
        } catch (e) {
            // Even with a valid main record: a decision may sit only in the log, so an unreadable log is a failed recovery, never a clean load.
            return this.fail(`the decisions log could not be read (${e instanceof Error ? e.message : 'unknown error'})`);
        }
        this.corrupt = null;
        this.ledger = rebuilt;
        this.stamp++;
        this.basis = JSON.stringify(main.status === 'ok' ? main.ledger : emptyLedger());
        this.loaded = true;
        // A repaired ledger is written back at once so the damaged copy is replaced.
        if (main.status !== 'ok' || JSON.stringify(rebuilt) !== JSON.stringify(base)) {
            const repaired = await this.save(rebuilt, null);
            // A repair that did not land is not a recovery: stay closed rather than run on state only held in memory.
            if (!repaired.ok) return this.fail(`the rebuilt record could not be saved (${repaired.error})`);
        }
        return ok(this.get());
    }

    private fail(reason: string): Result<MeetingActionsLedger> {
        logger.error('MeetingPipeline', `The actions record could not be read: ${reason}`);
        this.corrupt = reason;
        this.loaded = false;
        return err('meeting-actions-ledger-corrupt');
    }

    /** Persist `next`; `records` (when given) are appended to the log first. */
    async save(next: MeetingActionsLedger, records: readonly LogRecord[] | null): Promise<Result<void>> {
        if (!this.loaded) return err('meeting-actions-ledger-corrupt');
        try {
            if (records && records.length > 0) {
                const dir = this.folder();
                if (!(await this.adapter.exists(dir))) await this.adapter.mkdir(dir);
                await this.adapter.append(this.logPath(), records.map(serialiseLogRecord).join(''));
            }
            let conflict = false;
            let merged = next;
            const written = await updatePluginData<boolean>(this.plugin, (data) => {
                if (typeof data !== 'object' || data === null || Array.isArray(data)) return { changed: false, value: false };
                const current = decodeLedger(data[MEETING_ACTIONS_KEY]);
                if (current.status === 'corrupt') { if (this.corrupt === null && this.basis !== JSON.stringify(emptyLedger())) { conflict = true; return { changed: false, value: false }; } }
                else if (JSON.stringify(current.ledger) !== this.basis) merged = this.withStored(next, current.ledger);
                if (current.status === 'ok') data[BACKUP_KEY] = current.ledger;
                data[MEETING_ACTIONS_KEY] = merged;
                return { changed: true, value: true };
            });
            if (conflict) { this.corrupt = 'the stored record changed and cannot be read'; this.loaded = false; return err('meeting-actions-ledger-corrupt'); }
            if (written !== true) return err('meeting-actions-ledger-corrupt');
            this.ledger = cloneLedger(merged);
            this.stamp++;
        } catch (e) {
            logger.error('MeetingPipeline', 'Could not save the actions record', e);
            return err('meeting-actions-ledger-corrupt');
        }
        this.basis = canonicalBasis(this.ledger);
        this.saved();
        return ok(undefined);
    }

    /** Another device's plugin data arrived since this ledger was stored: both are kept. */
    private withStored(next: MeetingActionsLedger, stored: MeetingActionsLedger): MeetingActionsLedger {
        const records = Object.entries(stored.entries).flatMap(([key, e]) => e.revisions.map((r) => toRecord(key, r)));
        const both = combine(next, [{ v: 1, device: this.me(), base: null, records }], this.me());
        return { ...both, lastSeq: Math.max(next.lastSeq, stored.lastSeq), quarantine: [...new Set([...next.quarantine, ...stored.quarantine])] };
    }
}
