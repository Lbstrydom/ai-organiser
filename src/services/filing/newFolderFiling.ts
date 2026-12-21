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
const lower = (p: string): string => normalisePath(p).toLowerCase();

/** Every folder and file of the vault by lower-cased path, to its real path: built once, then only looked up. */
export type PathIndex = ReadonlyMap<string, { path: string; folder: boolean }>;

export function buildPathIndex(plugin: AIOrganiserPlugin): PathIndex {
    const index = new Map<string, { path: string; folder: boolean }>();
    for (const f of plugin.app.vault.getAllLoadedFiles?.() ?? []) if (f.path !== '' && f.path !== '/') index.set(lower(f.path), { path: f.path, folder: f instanceof TFolder });
    return index;
}

export function newFolderRulesFor(plugin: AIOrganiserPlugin, index: PathIndex = buildPathIndex(plugin)): NewFolderRules {
    const s = plugin.settings;
    return {
        roots: (s.paraRoots ?? []).map((r) => r.path),
        protectedFolders: s.protectedFolders ?? [],
        inbox: s.sweepInboxFolders ?? [],
        later: typeof s.laterFolder === 'string' ? s.laterFolder : '',
        feeds: feedsConfiguredPaths(s),
        resolve: (path) => index.get(lower(path)) ?? null,
    };
}

/** A folder this action made: kept as the object, so it is removed only while it is still that same folder */
export interface CreatedFolder { path: string; folder: TFolder }

export interface NewFolderFiled { filed: Filed; created: CreatedFolder[] }

/**
 * Remove the folders an action created, deepest first, each only while it is still empty. Never throws; returns what was removed.
 * (`trashFile` is Obsidian's own, so a folder is recoverable.)
 */
export interface RemovedFolders { removed: string[]; /** Created folders still there: not empty, protected, or the trash failed */ left: string[] }

export async function removeCreatedFolders(plugin: AIOrganiserPlugin, created: readonly CreatedFolder[]): Promise<RemovedFolders> {
    const removed: string[] = [];
    const left: string[] = [];
    const deepestFirst = [...created].sort((a, b) => b.path.split('/').length - a.path.split('/').length);
    for (const { path, folder: mine } of deepestFirst) {
        try {
            const folder = plugin.app.vault.getAbstractFileByPath(path);
            if (folder === null) continue; // already gone: nothing is left behind
            // Only the very folder this action made, and only while empty: a folder put there since is somebody else's.
            if (folder !== mine || !(folder instanceof TFolder) || folder.children.length > 0 || !assertWritable(plugin.settings, 'delete', { path, folder: true }).ok) {
                left.push(path);
                logger.warn('Filing', `The new folder ${path} was left in place`);
                continue;
            }
            await plugin.app.fileManager.trashFile(folder);
            removed.push(path);
        } catch (e) {
            left.push(path);
            logger.warn('Filing', `The new folder ${path} could not be removed`, e);
        }
    }
    return { removed, left };
}

/** Make the missing folders of `typed` and file the note into the last of them. Never rejects. */
export async function fileIntoNewFolder(plugin: AIOrganiserPlugin, typed: string, notePath: string, report: { left: string[] } = { left: [] }): Promise<Result<NewFolderFiled>> {
    const planned = planNewFolder(typed, newFolderRulesFor(plugin));
    if (!planned.ok) return err(planned.reason);
    const { plan } = planned;
    const created: CreatedFolder[] = [];
    let target = plan.path;
    const undo = async (code: string): Promise<Result<NewFolderFiled>> => {
        report.left.push(...(await removeCreatedFolders(plugin, created)).left);
        return err(code);
    };
    try {
        // The folder the levels are made under, in the vault's own spelling: it moves down as a level turns out to exist in another case.
        let parent = plan.existing;
        for (const [i, planned] of plan.missing.entries()) {
            const name = planned.slice(planned.lastIndexOf('/') + 1);
            const level = parent === '' ? name : `${parent}/${name}`;
            // Something may have appeared since the plan, found without regard to case: a folder in the middle is used (not ours), a folder at the end or any file stops it.
            const there = buildPathIndex(plugin).get(lower(level));
            if (there && !there.folder) return await undo('new-folder-invalid');
            if (there) {
                if (i === plan.missing.length - 1) return await undo('new-folder-exists');
                parent = there.path;
                continue;
            }
            if (!assertWritable(plugin.settings, 'create', { path: level, folder: true }).ok) return await undo('filing-protected');
            const made: unknown = await plugin.app.vault.createFolder(level);
            const folder = made instanceof TFolder ? made : plugin.app.vault.getAbstractFileByPath(level);
            if (!(folder instanceof TFolder)) return await undo('new-folder-create-failed');
            created.push({ path: level, folder });
            parent = level;
        }
        target = parent;
    } catch (e) {
        logger.error('Filing', 'The new folder could not be made', e);
        return await undo('new-folder-create-failed');
    }
    const filed = await fileNote(plugin, { path: notePath, to: { type: 'move', folder: target } });
    if (!filed.ok) return await undo(filed.error);
    return ok({ filed: filed.value, created });
}
