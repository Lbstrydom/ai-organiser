/** The folders the filing window offers. */
import type { AIOrganiserSettings } from '../../core/settings';
import { isInsideOrEqual, normalisePath } from '../../core/protectedPaths';

/**
 * Whether `folder` is shown in the folder list, the suggestions and "Ask AI": not the plugin's own folder, the meeting inbox, the brand folder,
 * the Later folder (the Later buttons do that) or one the person left out. Typing its name still finds it. Not the AI keep-out list.
 */
export function listedFolder(settings: AIOrganiserSettings): (folder: string) => boolean {
    const away = [settings.pluginFolder, settings.meetingInboxFolder, settings.brandFolderPath, settings.laterFolder, ...(settings.filingLeftOutFolders ?? [])]
        .map((f) => normalisePath(f ?? '')).filter((f) => f !== '');
    return (folder) => !away.some((a) => isInsideOrEqual(folder, a));
}
