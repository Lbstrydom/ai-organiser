import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTFile, createTFolder } from './mocks/obsidian';
import { fileNote, undoMove, type FilingDeps } from '../src/services/filing/fileNote';
import { noteRenamed } from '../src/services/filing/renameLog';
import { buildSnapshot } from '../src/services/inboxSweep/noteSnapshot';

const hashOf = async (t: string): Promise<string> => (await buildSnapshot('x.md', t, '')).contentHash;

describe('fileNote: one filing, one result', () => {
    let files: Map<string, unknown>;
    let texts: Map<string, string>;
    let renameFile: ReturnType<typeof vi.fn>;
    let trashFile: ReturnType<typeof vi.fn>;
    let deps: FilingDeps;
    let later: string | null;
    let protectedFolders: string[];

    const plugin = () => ({
        settings: { protectedFolders, paraRoots: [], sweepInboxFolders: [], outputRoot: 'AI-Organiser' },
        app: {
            vault: {
                getAbstractFileByPath: (p: string) => files.get(p) ?? null,
                read: async (f: { path: string }) => texts.get(f.path) ?? '',
                createFolder: async (p: string) => { files.set(p, createTFolder(p)); },
            },
            fileManager: { renameFile, trashFile },
            metadataCache: { resolvedLinks: {} },
        },
    });

    beforeEach(() => {
        files = new Map(); texts = new Map(); later = null; protectedFolders = [];
        files.set('0 Inbox/a.md', createTFile('0 Inbox/a.md'));
        texts.set('0 Inbox/a.md', 'Call the dentist');
        files.set('2 Areas/Health', createTFolder('2 Areas/Health'));
        files.set('0 Inbox', createTFolder('0 Inbox'));
        renameFile = vi.fn(async (f: { path: string }, to: string) => {
            // Obsidian keeps the file object and updates its path.
            const from = f.path;
            files.delete(from); f.path = to; files.set(to, f);
            texts.set(to, texts.get(from) ?? ''); texts.delete(from);
        });
        trashFile = vi.fn(async (f: { path: string }) => { files.delete(f.path); });
        deps = {
            busy: () => false,
            leftOut: async () => false,
            undecided: async () => false,
            takeLater: vi.fn(async () => ({ ok: true as const, value: later })),
            putLater: vi.fn(async () => true),
            moved: vi.fn(async () => undefined),
        };
    });

    it('moves into the folder with the link-keeping rename and returns a receipt', async () => {
        const r = await fileNote(plugin() as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } }, deps);
        expect(r.ok && r.value.kind).toBe('moved');
        expect(renameFile.mock.calls[0][1]).toBe('2 Areas/Health/a.md');
        expect(deps.moved).toHaveBeenCalledWith('0 Inbox/a.md', '2 Areas/Health/a.md');
    });

    it('takes aio-later off before the move, so a filed note is not set aside', async () => {
        later = '2026-12-20';
        const order: string[] = [];
        (deps.takeLater as ReturnType<typeof vi.fn>).mockImplementation(async () => { order.push('later'); return { ok: true, value: later }; });
        renameFile.mockImplementation(async () => { order.push('rename'); });
        await fileNote(plugin() as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } }, deps);
        expect(order).toEqual(['later', 'rename']);
    });

    it('when the move is refused, aio-later is put back', async () => {
        later = '2026-12-20';
        files.set('2 Areas/Health/a.md', createTFile('2 Areas/Health/a.md'));
        const r = await fileNote(plugin() as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } }, deps);
        expect(!r.ok && r.error).toBe('filing-name-taken');
        expect(deps.putLater).toHaveBeenCalledWith(expect.objectContaining({ path: '0 Inbox/a.md' }), '2026-12-20');
    });

    it.each([
        ['name taken', () => files.set('2 Areas/Health/a.md', createTFile('2 Areas/Health/a.md')), 'filing-name-taken'],
        ['folder gone', () => files.delete('2 Areas/Health'), 'filing-folder-gone'],
        ['protected folder', () => { protectedFolders = ['2 Areas/Health']; }, 'filing-protected'],
        ['note gone', () => files.delete('0 Inbox/a.md'), 'filing-gone'],
    ])('refuses and writes nothing: %s', async (_n, setup, code) => {
        setup();
        const r = await fileNote(plugin() as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } }, deps);
        expect(!r.ok && r.error).toBe(code);
        expect(renameFile).not.toHaveBeenCalled();
        expect(deps.moved).not.toHaveBeenCalled();
    });

    it('a note still being made, or a meeting the folder is kept out of, is not filed', async () => {
        deps.busy = () => true;
        let r = await fileNote(plugin() as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } }, deps);
        expect(!r.ok && r.error).toBe('filing-in-progress');
        deps.busy = () => false; deps.leftOut = async () => true;
        r = await fileNote(plugin() as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } }, deps);
        expect(!r.ok && r.error).toBe('filing-left-out');
        expect(renameFile).not.toHaveBeenCalled();
    });

    it('trashes only the note as it was shown (the hash is rechecked)', async () => {
        const hash = await hashOf('Call the dentist');
        const r = await fileNote(plugin() as never, { path: '0 Inbox/a.md', to: { type: 'trash', expectedHash: hash } }, deps);
        expect(r.ok && r.value.kind).toBe('trashed');
        expect(trashFile).toHaveBeenCalledTimes(1);
    });

    it('an edited note is never trashed', async () => {
        const r = await fileNote(plugin() as never, { path: '0 Inbox/a.md', to: { type: 'trash', expectedHash: await hashOf('older') } }, deps);
        expect(!r.ok && r.error).toBe('filing-changed');
        expect(trashFile).not.toHaveBeenCalled();
    });

    it('two filings of one note at once: only one moves it', async () => {
        const req = { path: '0 Inbox/a.md', to: { type: 'move' as const, folder: '2 Areas/Health' } };
        const [a, b] = await Promise.all([fileNote(plugin() as never, req, deps), fileNote(plugin() as never, req, deps)]);
        expect(renameFile).toHaveBeenCalledTimes(1);
        expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    });

    it('undo moves it back when it is still the same note and the old name is free', async () => {
        const r = await fileNote(plugin() as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } }, deps);
        if (!r.ok || r.value.kind !== 'moved') throw new Error('not moved');
        const u = await undoMove(plugin() as never, r.value.receipt, deps);
        expect(u.ok).toBe(true);
        expect(renameFile).toHaveBeenLastCalledWith(r.value.receipt.file, '0 Inbox/a.md');
        expect(deps.moved).toHaveBeenLastCalledWith('2 Areas/Health/a.md', '0 Inbox/a.md');
    });

    it('undo is refused while the pipeline is working on the note, as filing is', async () => {
        const r = await fileNote(plugin() as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } }, deps);
        if (!r.ok || r.value.kind !== 'moved') throw new Error('not moved');
        renameFile.mockClear();
        deps.busy = (path: string) => path === '2 Areas/Health/a.md';
        const u = await undoMove(plugin() as never, r.value.receipt, deps);
        expect(u).toEqual({ ok: false, error: 'filing-in-progress' });
        expect(renameFile).not.toHaveBeenCalled();
    });

    it('undo is refused when another note took its place or the old name was taken', async () => {
        const r = await fileNote(plugin() as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } }, deps);
        if (!r.ok || r.value.kind !== 'moved') throw new Error('not moved');
        files.set('2 Areas/Health/a.md', createTFile('2 Areas/Health/a.md')); // a different object now
        let u = await undoMove(plugin() as never, r.value.receipt, deps);
        expect(!u.ok && u.error).toBe('filing-undo-unavailable');
        files.set('2 Areas/Health/a.md', r.value.receipt.file);
        r.value.receipt.file.path = '2 Areas/Health/a.md';
        files.set('0 Inbox/a.md', createTFile('0 Inbox/a.md'));
        u = await undoMove(plugin() as never, r.value.receipt, deps);
        expect(!u.ok && u.error).toBe('filing-undo-unavailable');
    });

    it('a throw becomes a result, never a rejection', async () => {
        renameFile.mockRejectedValue(new Error('disk'));
        const r = await fileNote(plugin() as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } }, deps);
        expect(!r.ok && r.error).toBe('filing-failed');
    });
});

describe('fileNote: failures are not hidden', () => {
    it('a later date that cannot be taken off stops the filing before anything moves', async () => {
        const files = new Map<string, unknown>([['0 Inbox/a.md', createTFile('0 Inbox/a.md')], ['2 Areas/Health', createTFolder('2 Areas/Health')]]);
        const renameFile = vi.fn();
        const plugin = { settings: { protectedFolders: [], paraRoots: [], sweepInboxFolders: [], outputRoot: 'x' }, app: { vault: { getAbstractFileByPath: (p: string) => files.get(p) ?? null, read: async () => '' }, fileManager: { renameFile, trashFile: vi.fn() }, metadataCache: { resolvedLinks: {} } } };
        const deps: FilingDeps = { busy: () => false, leftOut: async () => false, undecided: async () => false, takeLater: async () => ({ ok: false, error: 'protected-path' }), putLater: async () => true, moved: async () => undefined };
        const r = await fileNote(plugin as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } }, deps);
        expect(!r.ok && r.error).toBe('filing-failed');
        expect(renameFile).not.toHaveBeenCalled();
    });
});

describe('undo after the note was moved again', () => {
    it('is refused even when it came back to the same place', async () => {
        const files = new Map<string, unknown>([['0 Inbox/a.md', createTFile('0 Inbox/a.md')], ['2 Areas/Health', createTFolder('2 Areas/Health')], ['0 Inbox', createTFolder('0 Inbox')]]);
        const renameFile = vi.fn(async (f: { path: string }, to: string) => { files.delete(f.path); f.path = to; files.set(to, f); });
        const plugin = { settings: { protectedFolders: [], paraRoots: [], sweepInboxFolders: [], outputRoot: 'x' }, app: { vault: { getAbstractFileByPath: (p: string) => files.get(p) ?? null, read: async () => '' }, fileManager: { renameFile, trashFile: vi.fn() }, metadataCache: { resolvedLinks: {} } } };
        const deps: FilingDeps = { busy: () => false, leftOut: async () => false, undecided: async () => false, takeLater: async () => ({ ok: true, value: null }), putLater: async () => true, moved: async () => undefined };
        const r = await fileNote(plugin as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } }, deps);
        if (!r.ok || r.value.kind !== 'moved') throw new Error('not moved');
        noteRenamed(r.value.receipt.file); // the filing's own move
        noteRenamed(r.value.receipt.file); // away ...
        noteRenamed(r.value.receipt.file); // ... and back
        const u = await undoMove(plugin as never, r.value.receipt, deps);
        expect(!u.ok && u.error).toBe('filing-undo-unavailable');
    });
});

describe('fileNote: a date that cannot be put back is a failure', () => {
    it('after a refused move whose aio-later cannot be restored', async () => {
        const files = new Map<string, unknown>([['0 Inbox/a.md', createTFile('0 Inbox/a.md')]]);
        const plugin = { settings: { protectedFolders: [], paraRoots: [], sweepInboxFolders: [], outputRoot: 'x' }, app: { vault: { getAbstractFileByPath: (p: string) => files.get(p) ?? null, read: async () => '' }, fileManager: { renameFile: vi.fn(), trashFile: vi.fn() }, metadataCache: { resolvedLinks: {} } } };
        const deps: FilingDeps = { busy: () => false, leftOut: async () => false, undecided: async () => false, takeLater: async () => ({ ok: true, value: '2026-12-25' }), putLater: async () => false, moved: async () => undefined };
        const r = await fileNote(plugin as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: 'Nowhere' } }, deps);
        expect(!r.ok && r.error).toBe('filing-failed');
    });
});

describe('undo: a record that cannot follow does not lose the date', () => {
    it('the date is put back even when the records fail', async () => {
        const files = new Map<string, unknown>([['2 Areas/a.md', createTFile('2 Areas/a.md')], ['0 Inbox', createTFolder('0 Inbox')]]);
        const f = files.get('2 Areas/a.md') as { path: string };
        const plugin = { settings: { protectedFolders: [], paraRoots: [], sweepInboxFolders: [], outputRoot: 'x' }, app: { vault: { getAbstractFileByPath: (p: string) => files.get(p) ?? null, read: async () => '' }, fileManager: { renameFile: vi.fn(async (_f: unknown, to: string) => { files.delete(f.path); f.path = to; files.set(to, f); }), trashFile: vi.fn() }, metadataCache: { resolvedLinks: {} } } };
        const putLater = vi.fn(async () => true);
        const deps: FilingDeps = { busy: () => false, leftOut: async () => false, undecided: async () => false, takeLater: async () => ({ ok: true, value: null }), putLater, moved: async () => { throw new Error('records'); } };
        const u = await undoMove(plugin as never, { file: f as never, from: '0 Inbox/a.md', to: '2 Areas/a.md', later: '2098-01-01', renames: 0 }, deps);
        expect(u.ok).toBe(true);
        expect(putLater).toHaveBeenCalled();
    });
});
