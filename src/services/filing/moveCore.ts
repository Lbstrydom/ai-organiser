/**
 * The one place a note is moved into a folder or put in the trash after the person chose it. The inbox sweep's filing and the filing
 * window both call these two functions, so the checks and their order are the same: protected folders (the note, the target, the notes whose links
 * the move rewrites), a name already taken, a folder that is gone, and, for the trash, a note that changed since it was shown. The
 * callers decide when it runs and what is said afterwards; this decides nothing about the person's notes beyond the one move.
 */
import { TFile, TFolder } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { assertWritable, normalisePath } from '../../core/protectedPaths';
import { referrersProtectedActive } from '../../utils/protectedGuard';
import { ensureFolderExists } from '../../utils/minutesUtils';
import { readLive } from './liveText';
import { buildSnapshot } from '../inboxSweep/noteSnapshot';

export type MoveSkipReason = 'changed' | 'protected' | 'name-taken' | 'folder-gone';

export type MoveOutcome =
    | { kind: 'moved'; from: string; to: string; folder: string; same: boolean }
    | { kind: 'trashed' }
    | { kind: 'skipped'; reason: MoveSkipReason; folder?: string };

/** Move `file` into `folderRaw`. `archiveFolder` is the plugin's own archive, created here when it is the target and not there yet. */
export async function moveNoteToFolder(plugin: AIOrganiserPlugin, file: TFile, folderRaw: string, archiveFolder: string | null): Promise<MoveOutcome> {
    // The vault root is a folder too (a note filed from the top level goes back there): its path is empty and its notes have no folder prefix.
    const atRoot = folderRaw === '' || folderRaw === '/';
    const folder = atRoot ? '' : normalisePath(folderRaw);
    if (archiveFolder !== null && folder === archiveFolder && !plugin.app.vault.getAbstractFileByPath(folder)) {
        if (!assertWritable(plugin.settings, 'create', folder).ok) return { kind: 'skipped', reason: 'protected' };
        await ensureFolderExists(plugin.app.vault, folder);
    }
    if (!atRoot && !(plugin.app.vault.getAbstractFileByPath(folder) instanceof TFolder)) return { kind: 'skipped', reason: 'folder-gone', folder };
    const target = atRoot ? file.name : `${folder}/${file.name}`;
    if (normalisePath(file.path) === normalisePath(target)) return { kind: 'moved', from: file.path, to: file.path, folder, same: true };
    if (plugin.app.vault.getAbstractFileByPath(target)) return { kind: 'skipped', reason: 'name-taken', folder };
    // The whole footprint: the note, where it goes, and the notes whose links the move rewrites.
    if (!assertWritable(plugin.settings, 'rename', [file.path, target, { path: folder, folder: false }]).ok || referrersProtectedActive(plugin.app, file.path)) {
        return { kind: 'skipped', reason: 'protected' };
    }
    const from = file.path;
    await plugin.app.fileManager.renameFile(file, target);
    return { kind: 'moved', from, to: target, folder, same: false };
}

/** Put `file` in the trash (Obsidian's own, so it is recoverable), only when it is still the note as it was when `expectedHash` was taken. */
export async function trashNoteIfUnchanged(plugin: AIOrganiserPlugin, file: TFile, expectedHash: string): Promise<MoveOutcome> {
    if (!assertWritable(plugin.settings, 'delete', file.path).ok) return { kind: 'skipped', reason: 'protected' };
    const snap = await buildSnapshot(file.path, await readLive(plugin, file), '');
    if (snap.contentHash !== expectedHash) return { kind: 'skipped', reason: 'changed' };
    await plugin.app.fileManager.trashFile(file);
    return { kind: 'trashed' };
}
