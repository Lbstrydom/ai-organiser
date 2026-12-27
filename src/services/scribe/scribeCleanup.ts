/**
 * The only code of the Scribe import that removes anything: older copies in the person's Kindle folder whose content is
 * already in their notes. A file goes to the bin or stays; nothing here deletes.
 */
import { Result, ok, err } from '../../core/result';
import { desktopRequire } from '../../utils/desktopRequire';
import { logger } from '../../utils/logger';
import type { NodeDeps } from '../offload/fingerprint';
import { identityOf, insideFolder, type ListedFile } from '../localFolder/sourceFolder';
import { findBlocks } from './scribeNote';
import type { ScribeRecord } from './scribeRecord';

export interface FolderFile extends ListedFile { sha: string }

/**
 * The copies that may be offered: read by this plugin and unchanged since, everything in them written to a note that still
 * holds it, and a newer copy of the same book or notebook imported and still in the folder. The newest is never offered.
 */
export async function removable(record: ScribeRecord, folder: readonly FolderFile[], noteContent: (path: string) => Promise<string | null>): Promise<FolderFile[]> {
    const out: FolderFile[] = [];
    const notes = new Map<string, Set<string> | null>();
    for (const file of folder) {
        const entry = record.files[file.sha];
        const source = entry ? record.sources[entry.sourceId] : undefined;
        if (!entry || !source || !entry.complete || entry.ids.length === 0) continue;
        const newer = folder.some((other) => other.sha !== file.sha && record.files[other.sha]?.sourceId === entry.sourceId && other.mtimeMs > file.mtimeMs);
        if (!newer) continue;
        if (!notes.has(entry.sourceId)) {
            const content = await noteContent(source.notePath);
            notes.set(entry.sourceId, content === null ? null : new Set(findBlocks(content).flatMap((b) => b.marks.map((m) => m.id))));
        }
        const inNote = notes.get(entry.sourceId);
        if (!inNote) continue;
        const blocks = new Map(source.blocks.map((b) => [b.id, b]));
        const safe = entry.ids.every((id) => {
            const block = blocks.get(id);
            return !!block && !block.unread && (block.written !== undefined) && inNote.has(id);
        });
        if (safe) out.push(file);
    }
    return out;
}

export type Trash = (path: string) => Promise<void>;

/** The system bin. It refuses (throws) where there is none, so a file is never deleted for good. */
export const systemTrash = (): Trash | null => {
    const shell = desktopRequire<{ shell?: { trashItem?: Trash } }>('electron')?.shell;
    return shell?.trashItem ? (path) => shell.trashItem!(path) : null;
};

/** Move one offered copy to the bin, after checking once more that it is the very file that was offered. */
export async function moveToBin(deps: NodeDeps, root: string, file: FolderFile, trash: Trash): Promise<Result<void>> {
    try {
        if ((await deps.fs.promises.realpath(root)) !== root || !insideFolder(deps, root, file.path)) return err('scribe-file-changed');
        const stat = await deps.fs.promises.lstat(file.path, { bigint: true });
        if (stat.isSymbolicLink() || !stat.isFile() || identityOf(stat) !== file.fid || Number(stat.size) !== file.size) return err('scribe-file-changed');
        const sha = deps.crypto.createHash('sha256').update(await deps.fs.promises.readFile(file.path)).digest('hex');
        if (sha !== file.sha) return err('scribe-file-changed');
    } catch {
        return err('scribe-file-changed');
    }
    try {
        await trash(file.path);
        return ok(undefined);
    } catch (e) {
        logger.warn('Scribe', 'A file could not be moved to the bin', e);
        return err('scribe-trash-failed');
    }
}
