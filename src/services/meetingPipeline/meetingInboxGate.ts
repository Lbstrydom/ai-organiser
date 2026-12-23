/**
 * The meeting inbox folder: where it may be. It must not touch a folder another reader of new files owns (the inbox folders of the
 * capture inbox and the sweep) or one this plugin writes audio and transcripts into, so no file can ever be taken twice. Judged at every
 * look, so a later change to any of those folders stops the intake by itself. Pure.
 */
import { Result, err, ok } from '../../core/result';
import { isInsideOrEqual, isProtectedPath, normalisePath } from '../../core/protectedPaths';
import type { AIOrganiserSettings } from '../../core/settings';
import { checkImportFolder, plaudAudioHomes, plaudSidecarHomes } from '../plaudImport/plaudGate';

/** The folder, normalised, or the guidance code of what is wrong with it. `keptOut` is the sweep's keep-out judgement of a path. */
export function checkMeetingInbox(settings: AIOrganiserSettings, configDir: string, keptOut: (path: string) => boolean): Result<string> {
    const folder = checkImportFolder(settings.meetingInboxFolder, (p) => isProtectedPath(settings, p), configDir);
    if (!folder.ok) return err(folder.error === 'plaud-folder-protected' ? 'meeting-inbox-folder-protected' : 'meeting-inbox-folder-invalid');
    const others = [...settings.sweepInboxFolders, ...plaudSidecarHomes(settings), ...plaudAudioHomes(settings)].map(normalisePath).filter((f) => f !== '');
    if (others.some((f) => isInsideOrEqual(f, folder.value) || isInsideOrEqual(folder.value, f))) return err('meeting-inbox-overlaps');
    return keptOut(folder.value) ? err('meeting-inbox-kept-out') : ok(folder.value);
}
