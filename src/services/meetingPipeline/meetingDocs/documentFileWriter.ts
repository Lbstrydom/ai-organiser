/**
 * A meeting document's own file (`Agenda (a1b2c3).md`) beside the transcript. Created when the name is free; written again only while the
 * file in the way is this very document of this very meeting (its frontmatter, parsed, never a line search) and its text still is what the
 * app wrote (a checksum kept in the frontmatter). Anything else, a person's edit included, is never touched: the next free name
 * (`… (2).md`) is used. Gives the vault path.
 */
import { err, ok, type Result } from '../../../core/result';
import { readDocumentFile } from './agendaCheck';

export interface DocumentFilePorts {
    readText(path: string): Promise<Result<string | null>>;
    create(path: string, text: string): Promise<Result<void>>;
    /** Only while the file still is `baseline` */
    rewrite(path: string, baseline: string, text: string): Promise<Result<void>>;
}

export const FILE_NOT_SAVED = 'meeting-docs-file-not-saved';
const MAX_NAMES = 20;

export async function saveDocumentFile(p: DocumentFilePorts, near: string, name: string, text: string): Promise<Result<string>> {
    const mine = readDocumentFile(text);
    if (!mine) return err(FILE_NOT_SAVED);
    const folder = near.includes('/') ? `${near.slice(0, near.lastIndexOf('/'))}/` : '';
    const stem = name.replace(/\.md$/i, '');
    for (let n = 1; n <= MAX_NAMES; n++) {
        const path = `${folder}${n === 1 ? stem : `${stem} (${n})`}.md`;
        const now = await p.readText(path);
        if (!now.ok) return err(FILE_NOT_SAVED);
        if (now.value === null) return (await p.create(path, text)).ok ? ok(path) : err(FILE_NOT_SAVED);
        if (now.value === text) return ok(path);
        const there = readDocumentFile(now.value);
        if (!there || there.id !== mine.id || there.of !== mine.of || !there.whole) continue;
        return (await p.rewrite(path, now.value, text)).ok ? ok(path) : err(FILE_NOT_SAVED);
    }
    return err(FILE_NOT_SAVED);
}
