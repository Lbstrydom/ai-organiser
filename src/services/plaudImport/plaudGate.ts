/**
 * The Plaud importer's gate and the checks the settings and the service share. Pure: no Obsidian runtime, no Node.
 */
import { Result, ok, err } from '../../core/result';
import { normalisePath } from '../../core/protectedPaths';
import { getTranscriptFullPath, type AIOrganiserSettings } from '../../core/settings';
import { isFeatureEnabled } from '../featureService';
import { PLAUD_SIDECAR_SUBFOLDER } from './plaudTypes';

type FlagSettings = Pick<AIOrganiserSettings, 'featureFlags'>;

/** The feature is on. Synced settings only, so every device gives the same answer. */
export function plaudImportActive(settings: FlagSettings): boolean {
    return isFeatureEnabled(settings, 'plaud-import');
}

/**
 * The scheduled check may run: the feature is on, the setting is on (its default) AND the connection has proved itself once. A fresh
 * install that never set Plaud up therefore never ticks, and a feature that is off ticks never.
 */
export function plaudScheduleWanted(settings: FlagSettings & Pick<AIOrganiserSettings, 'plaudAutoCheck' | 'plaudSetupVerifiedAt'>): boolean {
    return plaudImportActive(settings) && settings.plaudAutoCheck && settings.plaudSetupVerifiedAt !== null;
}

/**
 * The folders where linked transcripts live. The capture inbox reads a transcript file only from here, and only while the feature is on:
 * `[]` is the capture seam's off switch (the scan then takes no new branch at all).
 */
export function plaudTranscriptRoots(settings: AIOrganiserSettings): string[] {
    if (!plaudImportActive(settings)) return [];
    return [`${normalisePath(getTranscriptFullPath(settings))}/${PLAUD_SIDECAR_SUBFOLDER}`];
}

/** The vault folder for imported notes: a plain relative folder, not the config folder, not protected. Returns it normalised. */
export function checkImportFolder(raw: string, isProtected: (path: string) => boolean, configDir: string): Result<string> {
    const typed = raw.trim().replace(/\\/g, '/');
    // A climb is refused as typed (normalising would quietly resolve it to some other folder).
    if (typed.split('/').some((s) => s === '..')) return err('plaud-folder-invalid');
    const folder = normalisePath(typed);
    const top = folder.split('/')[0].toLowerCase();
    const config = normalisePath(configDir).split('/')[0].toLowerCase();
    if (folder === '' || top.startsWith('.') || (config !== '' && top === config)) return err('plaud-folder-invalid');
    if (isProtected(folder)) return err('plaud-folder-protected');
    return ok(folder);
}
