/**
 * The importer's only vault writes: create the destination folder, create a NEW note (an import, or a linked transcript file), trash a
 * transcript file this run created and nobody references, and one reviewed insertion into an inbox note through `applyNoteEdit`.
 * Every write asserts writability first (protected folders). Never overwrites, and never changes a note the person wrote except by
 * that one reviewed insertion.
 */
import { TFile, TFolder } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { assertWritable } from '../../core/protectedPaths';
import { logger } from '../../utils/logger';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { readLive } from '../filing/liveText';

export interface PlaudNoteRef {
    path: string;
    /** The `plaud-id` property as the metadata cache has it (any type: the reader validates) */
    plaudId: unknown;
}

/** The slice of the vault the service needs. Tests fake it. */
export interface PlaudVaultPort {
    /** Optimistic: a lookup that fails counts as present, so nothing is created over a path that could not be judged. NOT evidence. */
    exists(path: string): Promise<boolean>;
    /** Evidence: `ok(true)` verified present, `ok(false)` verified absent, `err('plaud-check-failed')` the lookup threw. */
    checkExists(path: string): Promise<Result<boolean>>;
    /** The note's text; `ok(null)` only when it is confirmed not there; an error when it exists but cannot be read */
    readText(path: string): Promise<Result<string | null>>;
    /**
     * The same, as the person sees it: the editor's text for a note open in one, which the file follows about two seconds later. Only for a
     * remake's one snapshot of its note (an edit this plugin just made through the editor must be read); every other reader takes `readText`.
     */
    readLive?(path: string): Promise<Result<string | null>>;
    isProtected(path: string): boolean;
    /** Create the folder and any missing parents (each guarded) */
    ensureFolder(folder: string): Promise<Result<void>>;
    /** Exclusive create of a NEW file: `exists` when anything is at the path */
    createNote(path: string, text: string): Promise<Result<void>>;
    /** Exclusive create of a NEW binary file (an audio recording): `exists` when anything is at the path */
    createAudio(path: string, bytes: Uint8Array): Promise<Result<void>>;
    /** A file's bytes; `ok(null)` only when it is confirmed not there; an error when it exists but cannot be read */
    readAudio(path: string): Promise<Result<Uint8Array | null>>;
    /** Send a file to the trash. Only called for a file this run created, or for the `(added)` file of a meeting when the person removed all of it */
    trashFile(path: string): Promise<Result<void>>;
    /** Rename a note (links to it follow). `exists` when anything is at the target; both paths are checked against protected folders */
    renameNote(from: string, to: string): Promise<Result<void>>;
    /** Every markdown file whose frontmatter has a `plaud-id` property */
    notesWithPlaudId(): PlaudNoteRef[];
    /** The one reviewed insertion into a note. `rejected` = the person declined the review */
    applyLink(notePath: string, baseline: string, recompute: (current: string) => Result<string>): Promise<Result<void>>;
}

/** The Obsidian-backed port. */
export function createPlaudVaultPort(plugin: AIOrganiserPlugin): PlaudVaultPort {
    const { app } = plugin;
    /** A note's text by `read`; `ok(null)` only when it is confirmed not there. */
    const readNote = async (path: string, read: (f: TFile) => Promise<string>): Promise<Result<string | null>> => {
        const f = app.vault.getAbstractFileByPath(path);
        if (f === null) {
            // Not in the index is not absent: a file that synced to disk may not be indexed yet.
            try {
                return (await app.vault.adapter.exists(path)) ? err('plaud-note-unreadable') : ok(null);
            } catch {
                return err('plaud-note-unreadable');
            }
        }
        if (!(f instanceof TFile)) return err('plaud-note-unreadable');
        try {
            return ok(await read(f));
        } catch {
            return err('plaud-note-unreadable');
        }
    };
    return {
        async exists(path) {
            if (app.vault.getAbstractFileByPath(path) !== null) return true;
            try {
                return await app.vault.adapter.exists(path);
            } catch {
                // Unknown counts as present: nothing is created over a path that could not be judged.
                return true;
            }
        },
        async checkExists(path) {
            if (app.vault.getAbstractFileByPath(path) !== null) return ok(true);
            try {
                return ok(await app.vault.adapter.exists(path));
            } catch {
                return err('plaud-check-failed');
            }
        },
        readText(path) { return readNote(path, (f) => app.vault.read(f)); },
        readLive(path) { return readNote(path, (f) => readLive(plugin, f)); },
        isProtected(path) {
            return !assertWritable(plugin.settings, 'create', path).ok;
        },
        async ensureFolder(folder) {
            const parts = folder.split('/');
            for (let i = 1; i <= parts.length; i++) {
                const path = parts.slice(0, i).join('/');
                const existing = app.vault.getAbstractFileByPath(path);
                if (existing instanceof TFolder) continue;
                if (existing !== null) return err('plaud-folder-invalid');
                const allowed = assertWritable(plugin.settings, 'create', path);
                if (!allowed.ok) return err('plaud-folder-protected');
                try {
                    await app.vault.createFolder(path);
                } catch (e) {
                    // Another writer may have made it in between; only a folder that still is not there is a failure.
                    if (!(app.vault.getAbstractFileByPath(path) instanceof TFolder)) {
                        logger.warn('PlaudImport', `Could not create ${path}`, e);
                        return err('plaud-folder-invalid');
                    }
                }
            }
            return ok(undefined);
        },
        async createNote(path, text) {
            const allowed = assertWritable(plugin.settings, 'create', path);
            if (!allowed.ok) return err('plaud-folder-protected');
            if (app.vault.getAbstractFileByPath(path) !== null) return err('exists');
            // A file synced to disk but not indexed yet must not be overwritten: ask the disk too.
            try {
                if (await app.vault.adapter.exists(path)) return err('exists');
            } catch {
                return err('plaud-import-failed');
            }
            try {
                await app.vault.create(path, text);
                return ok(undefined);
            } catch (e) {
                if (app.vault.getAbstractFileByPath(path) !== null) return err('exists');
                logger.warn('PlaudImport', `Could not create ${path}`, e);
                return err('plaud-import-failed');
            }
        },
        async createAudio(path, bytes) {
            const allowed = assertWritable(plugin.settings, 'create', path);
            if (!allowed.ok) return err('plaud-folder-protected');
            if (app.vault.getAbstractFileByPath(path) !== null) return err('exists');
            try {
                if (await app.vault.adapter.exists(path)) return err('exists');
            } catch {
                return err('plaud-import-failed');
            }
            try {
                // Copy only when the view is a window onto a larger buffer: a recording can be large.
                const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
                const exact = (whole ? bytes.buffer : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) as ArrayBuffer;
                await app.vault.createBinary(path, exact);
                return ok(undefined);
            } catch (e) {
                if (app.vault.getAbstractFileByPath(path) !== null) return err('exists');
                logger.warn('PlaudImport', `Could not create ${path}`, e);
                return err('plaud-import-failed');
            }
        },
        async readAudio(path) {
            const f = app.vault.getAbstractFileByPath(path);
            if (f === null) {
                try {
                    return (await app.vault.adapter.exists(path)) ? err('plaud-note-unreadable') : ok(null);
                } catch {
                    return err('plaud-note-unreadable');
                }
            }
            if (!(f instanceof TFile)) return err('plaud-note-unreadable');
            try {
                return ok(new Uint8Array(await app.vault.readBinary(f)));
            } catch {
                return err('plaud-note-unreadable');
            }
        },
        async trashFile(path) {
            const allowed = assertWritable(plugin.settings, 'delete', path);
            if (!allowed.ok) return err('plaud-folder-protected');
            const f = app.vault.getAbstractFileByPath(path);
            if (f === null) {
                // Not indexed is not evidence of gone: ask the disk, and report failure if it is there or cannot be read.
                const onDisk = await app.vault.adapter.exists(path).catch(() => true);
                return onDisk ? err('plaud-import-failed') : ok(undefined);
            }
            if (!(f instanceof TFile)) return ok(undefined);
            try {
                await app.fileManager.trashFile(f);
                return ok(undefined);
            } catch (e) {
                logger.warn('PlaudImport', `Could not trash ${path}`, e);
                return err('plaud-import-failed');
            }
        },
        async renameNote(from, to) {
            const allowed = assertWritable(plugin.settings, 'rename', [from, to]);
            if (!allowed.ok) return err('plaud-note-protected');
            const f = app.vault.getAbstractFileByPath(from);
            if (!(f instanceof TFile)) return err('plaud-process-note-changed');
            if (app.vault.getAbstractFileByPath(to) !== null) return err('exists');
            try {
                await app.fileManager.renameFile(f, to);
                return ok(undefined);
            } catch (e) {
                logger.warn('PlaudImport', `Could not rename ${from}`, e);
                return err('plaud-import-failed');
            }
        },
        notesWithPlaudId() {
            const out: PlaudNoteRef[] = [];
            for (const f of app.vault.getMarkdownFiles()) {
                const fm = app.metadataCache.getFileCache(f)?.frontmatter;
                if (fm && Object.hasOwn(fm, 'plaud-id')) out.push({ path: f.path, plaudId: (fm as Record<string, unknown>)['plaud-id'] });
            }
            return out;
        },
        async applyLink(notePath, baseline, recompute) {
            const allowed = assertWritable(plugin.settings, 'modify', notePath);
            if (!allowed.ok) return err('plaud-note-protected');
            return applyNoteEdit(plugin, {
                kind: 'composite',
                filePath: notePath,
                baseline,
                recompute: (current) => {
                    const next = recompute(current);
                    return next.ok ? ok({ content: next.value }) : err(next.error);
                },
            });
        },
    };
}
