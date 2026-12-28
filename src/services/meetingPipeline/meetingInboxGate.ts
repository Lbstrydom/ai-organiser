/**
 * The meeting inbox folder: where it may be. It may stand inside an inbox folder, but not be one or hold one, and never touch a folder
 * this plugin writes to, so no file can ever be taken twice. Judged at every
 * look, so a later change to any of those folders stops the intake by itself. Pure.
 */
import { Result, err, ok } from '../../core/result';
import { isInsideOrEqual, isProtectedPath, normalisePath } from '../../core/protectedPaths';
import { getMinutesOutputFullPath, getPluginManagedFolders, type AIOrganiserSettings } from '../../core/settings';
import { feedsConfiguredPaths } from '../../core/settings';
import { checkImportFolder, plaudAudioHomes, plaudSidecarHomes } from '../plaudImport/plaudGate';

/** The folder, normalised, or the guidance code of what is wrong with it. `keptOut` is the sweep's keep-out judgement of a path. */
export function checkMeetingInbox(settings: AIOrganiserSettings, configDir: string, keptOut: (path: string) => boolean): Result<string> {
    const folder = checkImportFolder(settings.meetingInboxFolder, (p) => isProtectedPath(settings, p), configDir);
    if (!folder.ok) return err(folder.error === 'plaud-folder-protected' ? 'meeting-inbox-folder-protected' : 'meeting-inbox-folder-invalid');
    const tidy = (list: readonly string[]): string[] => list.map(normalisePath).filter((f) => f !== '');
    const inboxes = tidy(settings.sweepInboxFolders);
    // Strictly inside an inbox folder is fine: the other readers of new files leave it alone (`core/inboxScope.ts`).
    const insideInbox = inboxes.some((f) => f !== folder.value && isInsideOrEqual(folder.value, f));
    if (inboxes.some((f) => isInsideOrEqual(f, folder.value))) return err('meeting-inbox-overlaps');
    // Folders the app writes to, or reads new files from itself: never shared. The import folder may be the inbox around it.
    const writes = tidy([...plaudSidecarHomes(settings), ...plaudAudioHomes(settings), ...getPluginManagedFolders(settings), getMinutesOutputFullPath(settings), settings.claudeImportDestination, settings.laterFolder, ...feedsConfiguredPaths(settings)])
        .filter((f) => !inboxes.includes(f));
    if (writes.some((f) => isInsideOrEqual(f, folder.value) || isInsideOrEqual(folder.value, f))) return err('meeting-inbox-overlaps');
    const imported = normalisePath(settings.plaudImportFolder);
    if (imported !== '' && (isInsideOrEqual(imported, folder.value) || (isInsideOrEqual(folder.value, imported) && !(insideInbox && inboxes.includes(imported))))) return err('meeting-inbox-overlaps');
    return keptOut(folder.value) ? err('meeting-inbox-kept-out') : ok(folder.value);
}
