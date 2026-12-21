/** Making the missing folders and filing into them: only the missing levels, cleanup on failure, and removal of only empty folders made here. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fileNoteMock = vi.fn();
vi.mock('../src/services/filing/fileNote', () => ({ fileNote: (...a: unknown[]) => fileNoteMock(...a) }));

import { TFolder } from 'obsidian';
import { createTFolder, createTFile } from './mocks/obsidian';
import { fileIntoNewFolder, removeCreatedFolders } from '../src/services/filing/newFolderFiling';

function fakePlugin(existing: string[], over: { failAt?: string; protectedFolders?: string[] } = {}) {
    const entries = new Map<string, unknown>();
    const add = (path: string): TFolder => { const f = createTFolder(path); entries.set(path, f); const parent = entries.get(path.slice(0, path.lastIndexOf('/'))) as TFolder | undefined; parent?.children.push(f); return f; };
    existing.forEach(add);
    const created: string[] = [];
    const trashed: string[] = [];
    const plugin = {
        settings: { paraRoots: [{ path: '1 Projects', kind: 'projects' }], protectedFolders: over.protectedFolders ?? [], sweepInboxFolders: ['0 Inbox'], laterFolder: '', feedsFolder: '' },
        app: {
            vault: {
                getAbstractFileByPath: (p: string) => entries.get(p) ?? null,
                getAllLoadedFiles: () => [...entries.values()].map((e) => ({ path: (e as TFolder).path })),
                createFolder: async (p: string) => { if (p === over.failAt) throw new Error('disk'); add(p); created.push(p); },
            },
            fileManager: { trashFile: async (f: TFolder) => { entries.delete(f.path); trashed.push(f.path); const parent = entries.get(f.path.slice(0, f.path.lastIndexOf('/'))) as TFolder | undefined; if (parent) parent.children = parent.children.filter((c) => c !== f); } },
        },
    };
    return { plugin: plugin as never, entries, created, trashed };
}

beforeEach(() => fileNoteMock.mockReset());

describe('fileIntoNewFolder', () => {
    it('makes exactly the missing levels, shallowest first, then files into the last', async () => {
        const { plugin, created } = fakePlugin(['1 Projects', '1 Projects/Scoring']);
        fileNoteMock.mockResolvedValue({ ok: true, value: { kind: 'moved', receipt: {} } });
        const r = await fileIntoNewFolder(plugin, '1 Projects/Scoring/Phase two/Notes', '0 Inbox/a.md');
        expect(created).toEqual(['1 Projects/Scoring/Phase two', '1 Projects/Scoring/Phase two/Notes']);
        expect(fileNoteMock.mock.calls[0][1]).toEqual({ path: '0 Inbox/a.md', to: { type: 'move', folder: '1 Projects/Scoring/Phase two/Notes' } });
        expect(r).toMatchObject({ ok: true, value: { created } });
    });

    it('a refused path makes nothing', async () => {
        const { plugin, created } = fakePlugin(['1 Projects']);
        const r = await fileIntoNewFolder(plugin, 'Elsewhere/x', '0 Inbox/a.md');
        expect(r).toEqual({ ok: false, error: 'new-folder-outside-roots' });
        expect(created).toEqual([]);
        expect(fileNoteMock).not.toHaveBeenCalled();
    });

    it('a folder that cannot be made removes the levels already made and does not move the note', async () => {
        const { plugin, trashed, entries } = fakePlugin(['1 Projects'], { failAt: '1 Projects/A/B' });
        const r = await fileIntoNewFolder(plugin, '1 Projects/A/B', '0 Inbox/a.md');
        expect(r).toEqual({ ok: false, error: 'new-folder-create-failed' });
        expect(trashed).toEqual(['1 Projects/A']);
        expect(entries.has('1 Projects/A')).toBe(false);
        expect(fileNoteMock).not.toHaveBeenCalled();
    });

    it('a failed move removes the folders just made (deepest first) and returns the failure', async () => {
        const { plugin, trashed } = fakePlugin(['1 Projects']);
        fileNoteMock.mockResolvedValue({ ok: false, error: 'filing-name-taken' });
        const r = await fileIntoNewFolder(plugin, '1 Projects/A/B', '0 Inbox/a.md');
        expect(r).toEqual({ ok: false, error: 'filing-name-taken' });
        expect(trashed).toEqual(['1 Projects/A/B', '1 Projects/A']);
    });

    it('a failed move reports a folder that could not be removed', async () => {
        const { plugin, entries } = fakePlugin(['1 Projects']);
        fileNoteMock.mockImplementation(async () => { (entries.get('1 Projects/A') as TFolder).children.push(createTFile('1 Projects/A/x.md')); return { ok: false, error: 'filing-failed' }; });
        const report = { left: [] as string[] };
        const r = await fileIntoNewFolder(plugin, '1 Projects/A', '0 Inbox/a.md', report);
        expect(r).toEqual({ ok: false, error: 'filing-failed' });
        expect(report.left).toEqual(['1 Projects/A']);
    });

    it('a failed move never removes a folder that already existed', async () => {
        const { plugin, trashed } = fakePlugin(['1 Projects', '1 Projects/A']);
        fileNoteMock.mockResolvedValue({ ok: false, error: 'filing-failed' });
        await fileIntoNewFolder(plugin, '1 Projects/A/B', '0 Inbox/a.md');
        expect(trashed).toEqual(['1 Projects/A/B']);
    });
});

describe('removeCreatedFolders', () => {
    it('removes empty folders deepest first and keeps one that holds anything', async () => {
        const { plugin, trashed, entries } = fakePlugin(['1 Projects', '1 Projects/A', '1 Projects/A/B', '1 Projects/C']);
        (entries.get('1 Projects/A/B') as TFolder).children.push(createTFile('1 Projects/A/B/kept.md'));
        const removed = await removeCreatedFolders(plugin, ['1 Projects/A', '1 Projects/A/B', '1 Projects/C']);
        // C is empty and goes; B holds a note, so A (which holds B) stays too, and both are reported as left behind
        expect(removed).toEqual({ removed: ['1 Projects/C'], left: ['1 Projects/A/B', '1 Projects/A'] });
        expect(trashed).toEqual(['1 Projects/C']);
    });

    it('never removes a protected folder', async () => {
        const { plugin, trashed } = fakePlugin(['1 Projects', '1 Projects/A'], { protectedFolders: ['1 Projects/A'] });
        expect(await removeCreatedFolders(plugin, ['1 Projects/A'])).toEqual({ removed: [], left: ['1 Projects/A'] });
        expect(trashed).toEqual([]);
    });
});
