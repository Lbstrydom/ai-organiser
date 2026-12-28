/** The vault side of the Scribe import. Every write passes the protected-folder guard; nothing is deleted or overwritten. */
import { TFile, normalizePath } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { assertWritable } from '../../core/protectedPaths';
import { getKindleOutputFullPath } from '../../core/settings';
import { isRecord } from '../../utils/typeGuards';
import { logger } from '../../utils/logger';
import { ensureFolderExists, getAvailableFilePath, sanitizeFileName } from '../../utils/minutesUtils';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import type { NotePort } from './scribeImport';

const OWN = '<!-- aio:scribe ';

/** The ASIN a note records: this plugin's property, a plain one, or the nested one of the Kindle Sync plugin. */
function asinsOf(front: Record<string, unknown> | undefined): string[] {
    const nested = front?.['kindle-sync'];
    return [front?.kindle_asin, front?.asin, isRecord(nested) ? nested.asin : undefined].filter((v): v is string => typeof v === 'string');
}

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
        // By what the note says it is, wherever the person has filed it since.
        async find(sourceId, kind) {
            for (const note of vault.getMarkdownFiles()) {
                const front = metadataCache.getFileCache(note)?.frontmatter;
                const match = kind === 'book' ? asinsOf(front).includes(sourceId.slice('book-'.length)) : front?.kindle_notebook === sourceId;
                if (match && (await vault.cachedRead(note)).includes(OWN)) return note.path;
            }
            return null;
        },
        // Notes of this book that another importer made: by property, or by a link that carries the ASIN. Never by title.
        async others(asin) {
            const link = new RegExp(`[?&]asin=${asin}(?![A-Z0-9])`);
            const out: string[] = [];
            for (const note of vault.getMarkdownFiles()) {
                const named = asinsOf(metadataCache.getFileCache(note)?.frontmatter).includes(asin);
                const content = await vault.cachedRead(note);
                if ((named || link.test(content)) && !content.includes(OWN)) out.push(note.path);
            }
            return out.sort();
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
        resolve: (link, notePath) => plugin.app.metadataCache.getFirstLinkpathDest(link, notePath)?.path ?? null,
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
