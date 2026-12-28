/**
 * The meeting inbox may stand inside an inbox folder. Its files then belong to the meeting reader alone: every other reader of new files in
 * an inbox asks here, so no file is taken twice. Only while the meeting inbox is on; off, nothing changes. Pure.
 */
import { inAnyFolder, isInsideOrEqual, normalisePath } from './protectedPaths';
import type { AIOrganiserSettings } from './settings';

type Scope = Pick<AIOrganiserSettings, 'sweepInboxFolders' | 'meetingInboxFolder' | 'meetingInboxEnabled'>;

export function isMeetingInboxFile(settings: Partial<Scope>, path: string): boolean {
    if (!settings.meetingInboxEnabled) return false;
    const folder = normalisePath(settings.meetingInboxFolder ?? '');
    if (folder === '' || !isInsideOrEqual(path, folder)) return false;
    return (settings.sweepInboxFolders ?? []).map(normalisePath).some((inbox) => inbox !== '' && inbox !== folder && isInsideOrEqual(folder, inbox));
}

/** In an inbox folder, and not the meeting reader's */
export const inInbox = (settings: Scope, path: string): boolean => inAnyFolder(path, settings.sweepInboxFolders ?? []) && !isMeetingInboxFile(settings, path);
