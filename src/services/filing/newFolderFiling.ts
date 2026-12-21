/**
 * Filing a note into a folder that does not exist yet: the folders are made (only the missing levels, each recorded), then the note goes
 * through `fileNote`, the same path as every other "File here". When the move fails the folders just made are removed again, and an Undo of
 * the move removes them too: only a folder this action created, and only while it is still empty.
 */
import { TFolder } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { assertWritable, normalisePath } from '../../core/protectedPaths';
import { feedsConfiguredPaths } from '../../core/settings';
import { Result, ok, err } from '../../core/result';
import { logger } from '../../utils/logger';
import { fileNote, type Filed } from './fileNote';
import { planNewFolder, type NewFolderRules } from './newFolder';

/** The rules as the vault and the settings stand now */
export function newFolderRulesFor(plugin: AIOrganiserPlugin): NewFolderRules {
    const s = plugin.settings;
    const lower = (p: string): string => normalisePath(p).toLowerCase();
    const taken = new Set<string>();
    const refresh = (): void => {
        taken.clear();
        for (const f of plugin.app.vault.getAllLoadedFiles?.() ?? []) taken.add(lower(f.path));
    };
    refresh();
    return {
        roots: (s.paraRoots ?? []).map((r) => r.path),
        protectedFolders: s.protectedFolders ?? [],
        inbox: s.sweepInboxFolders ?? [],
        later: typeof s.laterFolder === 'string' ? s.laterFolder : '',
        feeds: feedsConfiguredPaths(s),
        exists: (path) => taken.has(lower(path)) || plugin.app.vault.getAbstractFileByPath(normalisePath(path)) !== null,
    };
}

export interface NewFolderFiled { filed: Filed; created: string[] }

/**
 * Remove the folders an action created, deepest first, each only while it is still empty. Never throws; returns what was removed.
 * (`trashFile` is Obsidian's own, so a folder is recoverable.)
 */
export async function removeCreatedFolders(plugin: AIOrganiserPlugin, created: readonly string[]): Promise<string[]> {
    const removed: string[] = [];
    const deepestFirst = [...created].sort((a, b) => b.split('/').length - a.split('/').length);
    for (const path of deepestFirst) {
        try {
            const folder = plugin.app.vault.getAbstractFileByPath(path);
            if (!(folder instanceof TFolder) || folder.children.length > 0) continue;
            if (!assertWritable(plugin.settings, 'delete', { path, folder: true }).ok) continue;
            await plugin.app.fileManager.trashFile(folder);
            removed.push(path);
        } catch (e) {
            logger.warn('Filing', `The new folder ${path} could not be removed`, e);
        }
    }
    return removed;
}

/** Make the missing folders of `typed` and file the note into the last of them. Never rejects. */
export async function fileIntoNewFolder(plugin: AIOrganiserPlugin, typed: string, notePath: string): Promise<Result<NewFolderFiled>> {
    const planned = planNewFolder(typed, newFolderRulesFor(plugin));
    if (!planned.ok) return err(planned.reason);
    const { plan } = planned;
    const created: string[] = [];
    try {
        for (const level of plan.missing) {
            if (plugin.app.vault.getAbstractFileByPath(level)) continue;
            if (!assertWritable(plugin.settings, 'create', { path: level, folder: true }).ok) {
                await removeCreatedFolders(plugin, created);
                return err('filing-protected');
            }
            await plugin.app.vault.createFolder(level);
            created.push(level);
        }
    } catch (e) {
        logger.error('Filing', 'The new folder could not be made', e);
        await removeCreatedFolders(plugin, created);
        return err('new-folder-create-failed');
    }
    const filed = await fileNote(plugin, { path: notePath, to: { type: 'move', folder: plan.path } });
    if (!filed.ok) {
        await removeCreatedFolders(plugin, created);
        return err(filed.error);
    }
    return ok({ filed: filed.value, created });
}
