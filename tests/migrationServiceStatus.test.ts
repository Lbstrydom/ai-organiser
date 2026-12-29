/**
 * Upgrade metadata (MigrationService.migrateNote): the mark goes to `aio-status`; `status` is the person's and is never
 * written, even with "Overwrite existing". No `processed`, `word_count` or `language`.
 */
import { describe, it, expect, vi } from 'vitest';
import { TFile } from 'obsidian';
import { MigrationService } from '../src/services/migrationService';

type Fm = Record<string, unknown>;

function setup(initial: Fm) {
    const fm: Fm = { ...initial };
    const file = Object.create(TFile.prototype) as TFile;
    Object.assign(file, { path: 'P/Note.md', name: 'Note.md', basename: 'Note', extension: 'md', stat: { mtime: 0 } });
    const app = {
        vault: { read: vi.fn(async () => 'Some body text here') },
        metadataCache: { getFileCache: vi.fn(() => ({ frontmatter: { ...fm } })) },
        fileManager: { processFrontMatter: vi.fn(async (_f: TFile, mutate: (f: Fm) => void) => { mutate(fm); }) },
    };
    const plugin = { settings: { autoDetectContentType: false } };
    const service = new MigrationService(app as never, plugin as never);
    return { fm, file, service };
}

const overwrite = { overwriteExisting: true, extractSummary: false } as never;

describe('Upgrade metadata never writes status', () => {
    it('writes the mark to aio-status, over no status, the old mark and the person\'s own word alike', async () => {
        for (const initial of [{}, { status: 'pending' }, { status: 'active' }, { status: 'draft' }, { 'aio-role': 'project' }]) {
            const w = setup({ ...initial, tags: ['a'] });
            await w.service.migrateNote(w.file, overwrite);
            expect(w.fm).toEqual({ ...initial, tags: ['a'], 'aio-status': 'processed' });
        }
    });
});
