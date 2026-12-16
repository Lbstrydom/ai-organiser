import { Notice, TFile, type App } from 'obsidian';

/**
 * Open a note that should already be there. `openLinkText` CREATES an empty note when the path is gone (a meeting note is renamed once its
 * summary is written), so a remembered path must never be opened that way.
 */
export async function openExistingNote(app: App, path: string, missing: string): Promise<boolean> {
    const file = app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) { new Notice(missing, 6000); return false; }
    await app.workspace.getLeaf(false).openFile(file);
    return true;
}
