/**
 * markNoteProcessed: the AI's mark goes to `aio-status`, the person's `status` is never written, and no word count.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TFile } from 'obsidian';
import { markNoteProcessed } from '../src/services/metadataPostOp';

interface Frontmatter { [k: string]: unknown }

function makeFile(path = 'note.md'): TFile {
    const f = Object.create(TFile.prototype) as TFile;
    Object.assign(f, { path, name: path.split('/').pop() ?? path, basename: 'note', extension: 'md' });
    return f;
}

function makePlugin(opts: {
    enableStructuredMetadata?: boolean;
    fmInitial?: Frontmatter;
    processFrontMatterShouldThrow?: boolean;
} = {}) {
    const fm: Frontmatter = { ...(opts.fmInitial ?? {}) };
    const processFrontMatter = vi.fn(async (_file: TFile, mutator: (frontmatter: Frontmatter) => void) => {
        if (opts.processFrontMatterShouldThrow) throw new Error('write failure');
        mutator(fm);
    });
    const getFileCache = vi.fn(() => ({ frontmatter: { ...fm } }));

    return {
        plugin: {
            settings: { enableStructuredMetadata: opts.enableStructuredMetadata ?? true },
            app: {
                fileManager: { processFrontMatter },
                metadataCache: { getFileCache },
            },
        } as never,
        fm,
        processFrontMatter,
        getFileCache,
    };
}

describe('markNoteProcessed', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('skips when enableStructuredMetadata is false', async () => {
        const ctx = makePlugin({ enableStructuredMetadata: false });
        const result = await markNoteProcessed(ctx.plugin, makeFile(), { summary: 'x' });
        expect(result).toBe(false);
        expect(ctx.processFrontMatter).not.toHaveBeenCalled();
    });

    it('marks aio-status over nothing or pending, a mark still in status counting, and never writes status', async () => {
        const cases: [Frontmatter, unknown][] = [
            [{}, 'processed'], [{ status: 'pending' }, 'processed'], [{ 'aio-status': 'pending' }, 'processed'],
            [{ status: 'active', 'aio-role': 'project' }, 'processed'], [{ status: 'archived' }, 'processed'],
            [{ status: 'error' }, undefined], [{ 'aio-status': 'error' }, 'error'],
        ];
        for (const [before, mark] of cases) {
            const ctx = makePlugin({ fmInitial: before });
            expect(await markNoteProcessed(ctx.plugin, makeFile())).toBe(true);
            expect(ctx.fm['aio-status']).toBe(mark);
            expect(ctx.fm.status).toBe(before.status);
            expect(ctx.fm).not.toHaveProperty('word_count');
        }
    });

    it('writes nothing when there is nothing to say', async () => {
        const ctx = makePlugin({ fmInitial: { 'aio-status': 'processed' } });
        expect(await markNoteProcessed(ctx.plugin, makeFile())).toBe(true);
        expect(ctx.processFrontMatter).not.toHaveBeenCalled();
    });

    it('returns false when the underlying write fails', async () => {
        const ctx = makePlugin({ processFrontMatterShouldThrow: true });
        const result = await markNoteProcessed(ctx.plugin, makeFile(), { summary: 'x' });
        expect(result).toBe(false);
    });

    it('merges the caller patch with the mark in one write, the patch winning', async () => {
        const ctx = makePlugin({ fmInitial: { 'aio-status': 'pending' } });
        await markNoteProcessed(ctx.plugin, makeFile(), { summary: 'hello', 'aio-status': 'error' });
        expect(ctx.fm).toEqual({ 'aio-status': 'error', summary: 'hello' });
        expect(ctx.processFrontMatter).toHaveBeenCalledTimes(1);
    });
});
