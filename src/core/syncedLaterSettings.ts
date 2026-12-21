/**
 * Settings that decide who brings notes back from the Later folder, and where, when data.json changes on disk (synced from another computer):
 * applied at once, so a computer that is no longer the owner stops before its next note. Pure: copies only well-formed values and
 * never touches the protected-folder list.
 */
import type { AIOrganiserSettings } from './settings';

type Synced = Pick<AIOrganiserSettings, 'laterFolder' | 'laterDeviceId' | 'feedsFolder' | 'weeklyRhythm' | 'sweepInboxFolders'>;

export function applySyncedLaterSettings(target: Synced, disk: Partial<Record<keyof Synced, unknown>> | null | undefined): void {
    if (!disk) return;
    for (const key of ['laterFolder', 'laterDeviceId', 'feedsFolder'] as const) if (typeof disk[key] === 'string') target[key] = disk[key];
    if (typeof disk.weeklyRhythm === 'boolean') target.weeklyRhythm = disk.weeklyRhythm;
    if (Array.isArray(disk.sweepInboxFolders) && disk.sweepInboxFolders.every((f) => typeof f === 'string')) target.sweepInboxFolders = [...disk.sweepInboxFolders];
}
