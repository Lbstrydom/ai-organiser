/**
 * "Other folder" in the filing window: any folder of the vault that filing may put a note in. Not the vault root, a dot folder, an inbox folder,
 * a protected folder or one inside it, or a folder the keep-out rules leave out. `filingFoldersFor` (the sweep's list, PARA roots two levels
 * deep) stays as it is for the sweep and for the suggestions.
 */
import { TFolder } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { isInsideOrEqual, normalisePath } from '../../core/protectedPaths';
import { exclusionReason } from '../inboxSweep/sweepGuard';
import { meetingGuardPolicy } from '../meetingPipeline/meetingPolicy';
import { captureOutputRoots } from '../captureInbox/captureConfig';

export interface FolderRules {
    protectedFolders: readonly string[];
    inbox: readonly string[];
    /** The keep-out rules leave this folder out */
    keptOut(folder: string): boolean;
}

export function selectOtherFolders(all: readonly string[], rules: FolderRules): string[] {
    const out = new Set<string>();
    for (const raw of all) {
        const folder = normalisePath(raw);
        if (folder === '' || folder.split('/').some((s) => s.startsWith('.'))) continue;
        if (rules.inbox.some((i) => i !== '' && isInsideOrEqual(folder, i))) continue;
        if (rules.protectedFolders.some((p) => p !== '' && isInsideOrEqual(folder, p))) continue;
        if (rules.keptOut(folder)) continue;
        out.add(folder);
    }
    return [...out].sort((a, b) => a.localeCompare(b));
}

export function otherFolders(plugin: AIOrganiserPlugin): string[] {
    const files = plugin.app?.vault?.getAllLoadedFiles?.() ?? [];
    const all = files.filter((f): f is TFolder => f instanceof TFolder).map((f) => f.path);
    const policy = meetingGuardPolicy(plugin);
    return selectOtherFolders(all, {
        protectedFolders: (plugin.settings.protectedFolders ?? []).map(normalisePath),
        inbox: (plugin.settings.sweepInboxFolders ?? []).map(normalisePath).filter(Boolean),
        keptOut: (folder) => { const why = exclusionReason(`${folder}/x.md`, '', policy); return why === 'folder' || why === 'protected'; },
    });
}

/** The folders the plugin itself writes into (its config and output roots, reports, the agent index): never suggested as a place to file a note. */
export function pluginOwnedFolders(plugin: AIOrganiserPlugin): string[] {
    return captureOutputRoots(plugin.settings).map(normalisePath).filter((p) => p !== '');
}

/** Whether `folder` is one of the plugin's own folders or inside one */
export const isPluginOwned = (folder: string, owned: readonly string[]): boolean => owned.some((o) => isInsideOrEqual(folder, o));
