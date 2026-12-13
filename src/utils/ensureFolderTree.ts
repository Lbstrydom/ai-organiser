import type AIOrganiserPlugin from '../main';
import { assertWritable, PROTECTED_PATH_ERROR } from '../core/protectedPaths';

/** Create each missing level of `dir`. Throws on a protected path; callers check first and return a Result. */
export async function ensureFolderTree(plugin: AIOrganiserPlugin, dir: string): Promise<void> {
    let current = '';
    for (const part of dir.split('/')) {
        current = current ? `${current}/${part}` : part;
        if (plugin.app.vault.getAbstractFileByPath(current)) continue;
        if (!assertWritable(plugin.settings.protectedFolders, 'create', current).ok) throw new Error(PROTECTED_PATH_ERROR);
        await plugin.app.vault.createFolder(current);
    }
}
