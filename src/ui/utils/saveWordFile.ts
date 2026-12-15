/**
 * Saving a generated Word file: the system save dialog on a desktop, or a new file in a vault folder. Shared by the minutes export and
 * the meeting export. Both routes refuse a protected folder, and the vault route never replaces a file.
 */
import type { App } from 'obsidian';
import { assertWritableActive } from '../../core/protectedPaths';
import { err, ok, type Result } from '../../core/result';
import { desktopRequire, getFs, getPath } from '../../utils/desktopRequire';
import { logger } from '../../utils/logger';
import { ensureFolderExists, getAvailableFilePath } from '../../utils/minutesUtils';

export const WORD_SAVE_FAILED = 'meeting-word-save-failed';

export type DialogOutcome = { state: 'saved'; path: string } | { state: 'cancelled' } | { state: 'unavailable' };

type SaveDialog = { dialog: { showSaveDialog: (opts: { defaultPath: string; filters: Array<{ name: string; extensions: string[] }> }) => Promise<{ canceled: boolean; filePath?: string }> } };

/** Undefined where Electron's remote module is not there (its loader throws then). */
function electronRemote(): SaveDialog | undefined {
    try { return desktopRequire<SaveDialog>('@electron/remote'); } catch { return undefined; }
}

function vaultRoot(app: App): string | undefined {
    const adapter = app.vault.adapter as { basePath?: string; getBasePath?: () => string };
    return adapter.basePath ?? adapter.getBasePath?.();
}

/** The place a path leads to on disk: links followed, names in their stored case. The file itself need not exist yet. */
function onDisk(absolute: string): string {
    const path = getPath();
    const fs = getFs();
    if (!path || !fs) return absolute;
    try { return fs.realpathSync.native(absolute); } catch { /* not there yet: its folder is */ }
    try { return path.join(fs.realpathSync.native(path.dirname(absolute)), path.basename(absolute)); } catch { return absolute; }
}

/** The path as the vault names it, both as written and as it lies on disk; empty when it lies outside the vault. */
function insideVault(app: App, absolute: string): string[] {
    const path = getPath();
    const root = vaultRoot(app);
    if (!path || !root) return [];
    // `relative` ignores case on Windows, as the file system does.
    const rels = [path.relative(path.resolve(root), path.resolve(absolute)), path.relative(onDisk(path.resolve(root)), onDisk(path.resolve(absolute)))];
    return rels.filter((rel) => rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)).map((rel) => rel.split(path.sep).join('/'));
}

/** Ask where to save, starting in `vaultFolder` when it can be resolved, and write there. `unavailable`: there is no such dialog here. */
export async function saveWordWithDialog(app: App, baseName: string, bytes: ArrayBuffer, vaultFolder: string | null): Promise<Result<DialogOutcome>> {
    const fileName = `${baseName}.docx`;
    const path = getPath();
    const root = vaultRoot(app);
    let chosen: { canceled: boolean; filePath?: string };
    const fs = getFs();
    const remote = electronRemote();
    if (!remote?.dialog || !fs) return ok({ state: 'unavailable' });
    try {
        chosen = await remote.dialog.showSaveDialog({
            defaultPath: path && root && vaultFolder ? path.join(root, vaultFolder, fileName) : fileName,
            filters: [{ name: 'Word Documents', extensions: ['docx'] }],
        });
    } catch (e) {
        logger.warn('WordExport', 'the save dialog failed', e);
        return err(WORD_SAVE_FAILED);
    }
    if (chosen.canceled || !chosen.filePath) return ok({ state: 'cancelled' });
    // Whatever the dialog allowed: a Word file never takes the place of a note or any other kind of file, also not through a link.
    if (![chosen.filePath, onDisk(chosen.filePath)].every((p) => /\.docx$/i.test(p))) return err('meeting-word-name');
    for (const inVault of insideVault(app, chosen.filePath)) {
        const allowed = assertWritableActive('create', inVault);
        if (!allowed.ok) return err(allowed.error);
    }
    try {
        fs.writeFileSync(chosen.filePath, Buffer.from(bytes));
        return ok({ state: 'saved', path: chosen.filePath });
    } catch (e) {
        logger.warn('WordExport', 'the chosen file could not be written', e);
        return err(WORD_SAVE_FAILED);
    }
}

/** Create a new file in a vault folder under the first free name. */
export async function saveWordInVault(app: App, folder: string, baseName: string, bytes: ArrayBuffer): Promise<Result<string>> {
    try {
        const allowed = assertWritableActive('create', `${folder}/${baseName}.docx`);
        if (!allowed.ok) return err(allowed.error);
        await ensureFolderExists(app.vault, folder);
        for (let attempt = 0; ; attempt++) {
            // A file that arrived meanwhile (a sync, say) may not be in Obsidian's list yet: the create refuses it, and the next name is tried.
            const path = await getAvailableFilePath(app.vault, folder, `${baseName}${attempt === 0 ? '' : ` (${attempt + 1})`}.docx`);
            const free = assertWritableActive('create', path);
            if (!free.ok) return err(free.error);
            try {
                await app.vault.createBinary(path, bytes);
                return ok(path);
            } catch (e) {
                if (attempt >= 3 || !(e instanceof Error) || !/already exists/i.test(e.message)) throw e;
            }
        }
    } catch (e) {
        logger.warn('WordExport', 'the Word file could not be saved in the vault', e);
        return err(WORD_SAVE_FAILED);
    }
}
