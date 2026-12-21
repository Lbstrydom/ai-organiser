/**
 * The Plaud importer's gate and the checks the settings and the service share. Pure apart from the platform flag: no Node.
 */
import { Platform } from 'obsidian';
import { Result, ok, err } from '../../core/result';
import { isInsideOrEqual, normalisePath } from '../../core/protectedPaths';
import { getOutputSubfolderPath, getTranscriptFullPath, resolvePluginPath, type AIOrganiserSettings } from '../../core/settings';
import { DEFAULT_RECORDING_FOLDER } from '../../core/constants';
import { isFeatureEnabled } from '../featureService';
import { PLAUD_AUDIO_SUBFOLDER, PLAUD_SIDECAR_SUBFOLDER } from './plaudTypes';

type FlagSettings = Pick<AIOrganiserSettings, 'featureFlags'>;

/** The feature is on. Synced settings only, so every device gives the same answer. */
export function plaudImportActive(settings: FlagSettings): boolean {
    return isFeatureEnabled(settings, 'plaud-import');
}

/** "Ask who was there" is on here: the feature, a desktop computer and its own setting (which may differ per computer). */
export function meetingNamesActive(settings: FlagSettings & Pick<AIOrganiserSettings, 'meetingNamesFirst'>): boolean {
    return !Platform.isMobile && plaudImportActive(settings) && settings.meetingNamesFirst;
}

/** Slides and documents as meeting context is on here: the feature, a desktop computer and its own setting. */
export function meetingDocumentsOn(settings: FlagSettings & Pick<AIOrganiserSettings, 'meetingDocuments'>): boolean {
    return !Platform.isMobile && plaudImportActive(settings) && settings.meetingDocuments;
}

/** Comparing a team's shared task list with a meeting is on here: part of meeting documents, with its own setting. */
export function meetingTaskListOn(settings: FlagSettings & Pick<AIOrganiserSettings, 'meetingDocuments' | 'meetingTaskList'>): boolean {
    return meetingDocumentsOn(settings) && settings.meetingTaskList === true;
}

/** Adding the Teams, Zoom or Meet transcript of a call to its recording's note is on here: the feature, a desktop computer and its own setting. */
export function addCallTranscriptOn(settings: FlagSettings & Pick<AIOrganiserSettings, 'meetingAddTranscript'>): boolean {
    return !Platform.isMobile && plaudImportActive(settings) && settings.meetingAddTranscript;
}

/**
 * Telling a meeting note what changed is on here: the feature, a desktop computer, the whole reading (its action lines carry the ids the
 * changes name) and its own setting.
 */
export function noteChangesOn(settings: FlagSettings & Pick<AIOrganiserSettings, 'meetingReadWhole' | 'meetingNoteChanges'>): boolean {
    return !Platform.isMobile && plaudImportActive(settings) && settings.meetingReadWhole === true && settings.meetingNoteChanges === true;
}

/**
 * Full or brief by part is on here: the Update window is (its section lives there), its own setting, and the standard minutes style,
 * whose note the code lays out from the reading (guided is read as standard). Off: no request, file or note differs.
 */
export function partCoverageOn(settings: FlagSettings & Pick<AIOrganiserSettings, 'meetingReadWhole' | 'meetingNoteChanges' | 'meetingPartCoverage' | 'minutesStyle'>): boolean {
    const standard = settings.minutesStyle === undefined || settings.minutesStyle === 'standard' || settings.minutesStyle === 'guided';
    return noteChangesOn(settings) && settings.meetingPartCoverage === true && standard;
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
    return [plaudSidecarFolder(settings)];
}

type FolderSettings = Pick<AIOrganiserSettings, 'sweepInboxFolders'>;

/**
 * Where a generated file may live: the usual output folder, unless that sits inside an inbox folder (a vault whose output root IS the inbox).
 * A file there would be read as a bare capture, so it goes under the plugin's own folder instead and the person is never asked to move anything.
 */
function outsideInbox(settings: AIOrganiserSettings & FolderSettings, usual: string, fallbackName: string): string {
    const inboxes = settings.sweepInboxFolders.map(normalisePath).filter((f) => f !== '');
    const folder = normalisePath(usual);
    if (!inboxes.some((f) => isInsideOrEqual(folder, f))) return folder;
    return normalisePath(resolvePluginPath(settings, fallbackName, fallbackName));
}

/** Plugin-folder fallbacks used when the normal output folder sits inside an inbox folder. */
const PLAUD_SIDECAR_FALLBACK_FOLDER = 'Plaud transcripts';
const PLAUD_AUDIO_FALLBACK_FOLDER = 'Plaud recordings';

/** The folder of the linked transcript files (the transcript output folder, or the plugin folder when that is inside an inbox). */
export function plaudSidecarFolder(settings: AIOrganiserSettings): string {
    return `${outsideInbox(settings, `${getTranscriptFullPath(settings)}/${PLAUD_SIDECAR_SUBFOLDER}`, PLAUD_SIDECAR_FALLBACK_FOLDER)}`;
}

/** The folder of the downloaded audio files (the recordings output folder, or the plugin folder when that is inside an inbox). */
export function plaudAudioFolder(settings: AIOrganiserSettings): string {
    return outsideInbox(settings, `${getOutputSubfolderPath(settings, DEFAULT_RECORDING_FOLDER)}/${PLAUD_AUDIO_SUBFOLDER}`, PLAUD_AUDIO_FALLBACK_FOLDER);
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
