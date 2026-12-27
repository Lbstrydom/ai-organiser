/** The vault side of the Scribe import. Every write passes the protected-folder guard; nothing is deleted or overwritten. */
import { TFile, normalizePath } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { assertWritable } from '../../core/protectedPaths';
import { getKindleOutputFullPath } from '../../core/settings';
import { logger } from '../../utils/logger';
import { ensureFolderExists, getAvailableFilePath, sanitizeFileName } from '../../utils/minutesUtils';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import type { NotePort } from './scribeImport';

const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

export function createScribeNotes(plugin: AIOrganiserPlugin): NotePort {
    const { vault, metadataCache } = plugin.app;
    const file = (path: string): TFile | null => {
        const found = vault.getAbstractFileByPath(path);
        return found instanceof TFile ? found : null;
    };
    const failed = (what: string, e: unknown): Result<never> => {
        logger.error('Scribe', what, e);
        return err('scribe-write-failed');
    };
    return {
        exists: (path) => file(path) !== null,
        read: async (path) => {
            const found = file(path);
            return found ? vault.read(found) : '';
        },
        async find(sourceId, kind) {
            const folder = `${normalizePath(getKindleOutputFullPath(plugin.settings))}/`;
            for (const note of vault.getMarkdownFiles()) {
                if (!note.path.startsWith(folder)) continue;
                const front = metadataCache.getFileCache(note)?.frontmatter;
                const match = kind === 'book' ? `book-${String(front?.kindle_asin)}` === sourceId : front?.kindle_notebook === sourceId;
                // A note of the Amazon import has no Scribe blocks: it is left alone.
                if (match && (await vault.cachedRead(note)).includes('<!-- aio:scribe ')) return note.path;
            }
            return null;
        },
        freePath: (name) => getAvailableFilePath(vault, normalizePath(getKindleOutputFullPath(plugin.settings)), `${sanitizeFileName(name).slice(0, 120) || 'Kindle'}.md`),
        async create(path, content) {
            const allowed = assertWritable(plugin.settings, 'create', path);
            if (!allowed.ok) return err(allowed.error);
            try {
                await ensureFolderExists(vault, folderOf(path));
                await vault.create(path, content);
                return ok(undefined);
            } catch (e) {
                return failed('The note could not be created', e);
            }
        },
        edit: (path, baseline, recompute) => applyNoteEdit(plugin, {
            kind: 'composite', filePath: path, baseline, recompute: (current) => ok({ content: recompute(current) }),
        }, { review: false }),
        async picture(notePath, name, bytes) {
            const note = notePath.slice(notePath.lastIndexOf('/') + 1).replace(/\.md$/, '');
            const folder = normalizePath(`${folderOf(notePath)}/attachments/${note}`);
            const path = `${folder}/${name}`;
            const allowed = assertWritable(plugin.settings, 'create', path);
            if (!allowed.ok) return err(allowed.error);
            try {
                if (file(path)) return ok(path);
                await ensureFolderExists(vault, folder);
                await vault.createBinary(path, bytes.slice().buffer);
                return ok(path);
            } catch (e) {
                return failed('A picture could not be saved', e);
            }
        },
    };
}
