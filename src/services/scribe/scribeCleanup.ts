/**
 * The only code of the Scribe import that removes anything: older copies in the person's Kindle folder whose content is
 * already in their notes. A file goes to the bin or stays; nothing here deletes.
 */
import { Result, ok, err } from '../../core/result';
import { desktopRequire } from '../../utils/desktopRequire';
import { logger } from '../../utils/logger';
import type { NodeDeps } from '../offload/fingerprint';
import { readBounded, type ListedFile } from '../localFolder/sourceFolder';
import { MAX_SCRIBE_BYTES } from './scribeDocument';
import { findBlocks } from './scribeNote';
import type { Hash } from './scribePlan';
import { unchanged, type FoundBlock, type ResolveLink } from './scribeNote';
import type { ScribeRecord } from './scribeRecord';

export interface FolderFile extends ListedFile { sha: string }

/**
 * The copies that may be offered: read by this plugin and unchanged since, everything in them written to a note that still
 * holds it, and a newer copy of the same book or notebook imported and still in the folder. The newest is never offered.
 */
export async function removable(record: ScribeRecord, folder: readonly FolderFile[], noteContent: NoteContent, hash: Hash, resolve: ResolveLink = () => null): Promise<FolderFile[]> {
    return (await sortCopies(record, folder, noteContent, hash, resolve)).offer;
}

type NoteContent = (path: string, sourceId: string, kind: 'book' | 'notebook', blocks: ReadonlyArray<{ id: string }>) => Promise<string | { path: string; content: string } | null>;
export interface KeptCopy { name: string; why: 'incomplete' | 'unread' | 'changed' }

/** The older copies, split into those that may be offered and those that stay, with the reason. */
export async function sortCopies(record: ScribeRecord, folder: readonly FolderFile[], noteContent: NoteContent, hash: Hash, resolve: ResolveLink = () => null): Promise<{ offer: FolderFile[]; kept: KeptCopy[] }> {
    const offer: FolderFile[] = [];
    const kept: KeptCopy[] = [];
    const notes = new Map<string, { at: string; blocks: Map<string, FoundBlock> } | null>();
    for (const file of folder) {
        const entry = record.files[file.sha];
        const source = entry ? record.sources[entry.sourceId] : undefined;
        if (!entry || !source) continue;
        const newer = folder.some((other) => other.sha !== file.sha && record.files[other.sha]?.sourceId === entry.sourceId && other.mtimeMs > file.mtimeMs);
        if (!newer) continue;
        if (!entry.complete || entry.ids.length === 0) { kept.push({ name: file.name, why: 'incomplete' }); continue; }
        if (!notes.has(entry.sourceId)) {
            const read = await noteContent(source.notePath, entry.sourceId, source.kind, source.blocks);
            const content = typeof read === 'string' ? read : read?.content ?? null;
            const byId = new Map<string, FoundBlock>();
            for (const found of findBlocks(content ?? '')) for (const mark of found.marks) byId.set(mark.id, found);
            // Where the note was read: a picture link is followed from there
            notes.set(entry.sourceId, content === null ? null : { at: typeof read === 'object' && read ? read.path : source.notePath, blocks: byId });
        }
        const inNote = notes.get(entry.sourceId);
        if (!inNote) { kept.push({ name: file.name, why: 'changed' }); continue; }
        const blocks = new Map(source.blocks.map((b) => [b.id, b]));
        let unread = false;
        let safe = true;
        for (const id of entry.ids) {
            const block = blocks.get(id);
            if (!block) { safe = false; break; }
            // A page that was added to is held by the block that took its place.
            let holder = block;
            for (let hops = 0; holder.supersededBy && hops < blocks.size; hops++) holder = blocks.get(holder.supersededBy) ?? holder;
            if (holder.unread) unread = true;
            // Emptied or edited text is no proof: the older copy stays.
            const there = inNote.blocks.get(holder.id);
            const same = !holder.unread && !holder.supersededBy && inNote.blocks.has(id) && there !== undefined
                && await unchanged(holder, there, { notePath: inNote.at, recordedPath: source.notePath, resolve }, hash);
            if (!same) { safe = false; break; }
        }
        if (safe) offer.push(file);
        else kept.push({ name: file.name, why: unread ? 'unread' : 'changed' });
    }
    return { offer, kept };
}

export type Trash = (path: string) => Promise<void>;

/** The system bin. It refuses (throws) where there is none, so a file is never deleted for good. */
export const systemTrash = (): Trash | null => {
    type Shell = { trashItem?: Trash };
    const electron = desktopRequire<{ shell?: Shell; remote?: { shell?: Shell } }>('electron');
    // Called from the window itself, `shell.trashItem` fails on Windows ("Failed to create FileOperation instance"): the main process's works.
    const shell = electron?.remote?.shell?.trashItem ? electron.remote.shell : electron?.shell;
    return shell?.trashItem ? (path) => shell.trashItem!(path) : null;
};

/** Move one offered copy to the bin, after checking once more that it is the very file that was offered. */
export async function moveToBin(deps: NodeDeps, root: string, file: FolderFile, trash: Trash): Promise<Result<void>> {
    const read = await readBounded(deps, root, file, MAX_SCRIBE_BYTES);
    if (read.kind !== 'read' || read.sha256 !== file.sha) return err('scribe-file-changed');
    try {
        await trash(file.path);
        return ok(undefined);
    } catch (e) {
        logger.warn('Scribe', 'A file could not be moved to the bin', e);
        return err('scribe-trash-failed');
    }
}
