/** Which notes a thing may be kept in. */
import type { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { isPeopleFile } from '../../core/peopleFiles';
import { inAnyFolder, isProtectedPath, normalisePath } from '../../core/protectedPaths';

/** Protected notes, notes in folders that are left out and the lists of people are not among them. */
export function mayKeepIn(plugin: AIOrganiserPlugin): (file: TFile) => boolean {
    const { settings } = plugin;
    const leftOut = [...settings.excludedFolders ?? [], ...settings.sweepExcludedFolders ?? []].map(normalisePath).filter(Boolean);
    return (f) => !isPeopleFile(f.path) && !isProtectedPath(settings, f.path) && !inAnyFolder(f.path, leftOut);
}
