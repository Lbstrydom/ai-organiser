/**
 * Settings that decide who brings notes back from the Later folder, and where, when data.json changes on disk (synced from another computer):
 * applied at once, so a computer that is no longer the owner stops before its next note. Pure: copies only well-formed values and
 * never touches the protected-folder list.
 */
import type { AIOrganiserSettings } from './settings';
import { logger } from '../utils/logger';

type Synced = Pick<AIOrganiserSettings, 'laterFolder' | 'laterDeviceId' | 'feedsFolder' | 'weeklyRhythm' | 'sweepInboxFolders'>;

export function applySyncedLaterSettings(target: Synced, disk: Partial<Record<keyof Synced, unknown>> | null | undefined): void {
    if (!disk) return;
    for (const key of ['laterFolder', 'laterDeviceId', 'feedsFolder'] as const) if (typeof disk[key] === 'string') target[key] = disk[key];
    if (typeof disk.weeklyRhythm === 'boolean') target.weeklyRhythm = disk.weeklyRhythm;
    if (Array.isArray(disk.sweepInboxFolders) && disk.sweepInboxFolders.every((f) => typeof f === 'string')) target.sweepInboxFolders = [...disk.sweepInboxFolders];
}

/** What the reader needs of the return job: to be told when the synced settings could not be read (and when they can again). */
export interface SyncPausable { setSyncUnsure(unsure: boolean): void }

/**
 * Reads the synced settings and applies them, newest read last: a read that was overtaken by a later notification is dropped, so an older
 * result never overwrites a newer one. A read that fails pauses the return job (the owner may have changed) until a read succeeds; logged once.
 */
export class SyncedLaterReader {
    private generation = 0;
    private failing = false;

    constructor(private readonly target: () => Synced, private readonly job: () => SyncPausable | null) {}

    async apply(read: () => Promise<Partial<Record<keyof Synced, unknown>> | null>): Promise<void> {
        const mine = ++this.generation;
        // Pessimistic: no return while a read is pending; only the newest read that applies a good snapshot lifts it.
        this.job()?.setSyncUnsure(true);
        try {
            const disk = await read();
            if (mine !== this.generation) return;
            // Nothing, or a snapshot with no readable owner, says nothing about who owns the return: not a good read.
            // A missing owner field (an older plugin, never set) is no owner; anything else that is not text is unreadable.
            if (!disk || (disk.laterDeviceId !== undefined && typeof disk.laterDeviceId !== 'string')) throw new Error('The synced settings have no readable Later owner');
            applySyncedLaterSettings(this.target(), { ...disk, laterDeviceId: disk.laterDeviceId ?? '' });
            this.failing = false;
            this.job()?.setSyncUnsure(false);
        } catch (e) {
            if (mine !== this.generation) return;
            if (!this.failing) logger.warn('Filing', 'Could not read the synced Later folder settings; the return is paused until they can be read', e);
            this.failing = true;
            this.job()?.setSyncUnsure(true);
        }
    }
}
