import { describe, it, expect } from 'vitest';
import {
    applySuggestionPlan, planSuggestionApply,
    type SuggestionApplyPort, type SuggestionSource,
} from '../src/services/suggestionApply';

const source: SuggestionSource = { path: 'Inbox/Note.md', name: 'Note.md', parentPath: 'Inbox' };

interface Opts {
    occupied?: Set<string>;
    folders?: Set<string>;
    unwritable?: boolean;
    referrers?: boolean;
    createFolder?: 'created' | 'protected' | 'throw';
    rename?: 'renamed' | 'protected' | 'throw';
}

function fakePort(o: Opts = {}) {
    const calls: string[] = [];
    const port: SuggestionApplyPort = {
        occupied: (p) => { calls.push(`occupied:${p}`); return !!o.occupied?.has(p); },
        folderExists: (p) => { calls.push(`folderExists:${p}`); return !!o.folders?.has(p); },
        writable: () => { calls.push('writable'); return !o.unwritable; },
        referrersProtected: () => { calls.push('referrers'); return !!o.referrers; },
        createFolder: async (p) => {
            calls.push(`createFolder:${p}`);
            if (o.createFolder === 'throw') throw new Error('boom');
            return o.createFolder === 'protected' ? 'protected' : 'created';
        },
        renameFile: async (_s, p) => {
            calls.push(`renameFile:${p}`);
            if (o.rename === 'throw') throw new Error('boom');
            return o.rename === 'protected' ? 'protected' : 'renamed';
        },
    };
    return { port, calls };
}
const writes = (calls: string[]) => calls.filter((c) => c.startsWith('createFolder') || c.startsWith('renameFile'));

describe('planSuggestionApply', () => {
    it.each([
        ['none selected', {}, { kind: 'noop' }],
        ['flags without values', { applyFolder: true, applyTitle: true }, { kind: 'noop' }],
        ['folder only', { applyFolder: true, folder: 'Archive' }, { kind: 'move', finalFolder: 'Archive', finalPath: 'Archive/Note.md' }],
        ['title only', { applyTitle: true, title: 'New: title' }, { kind: 'move', finalFolder: 'Inbox', finalPath: 'Inbox/New- title.md' }],
        ['folder + title', { applyFolder: true, folder: 'Archive', applyTitle: true, title: 'T' }, { kind: 'move', finalFolder: 'Archive', finalPath: 'Archive/T.md' }],
        ['unchanged path', { applyFolder: true, folder: 'Inbox', applyTitle: true, title: 'Note' }, { kind: 'noop' }],
    ])('%s', (_n, input, expected) => {
        expect(planSuggestionApply(source, input)).toEqual(expected);
    });

    it("treats Obsidian's '/' root as '': no '//' path, and an unchanged title is a noop", () => {
        const root = { path: 'Note.md', name: 'Note.md', parentPath: '/' };
        expect(planSuggestionApply(root, { applyTitle: true, title: 'X' })).toEqual({ kind: 'move', finalFolder: '', finalPath: 'X.md' });
        expect(planSuggestionApply(root, { applyTitle: true, title: 'Note' })).toEqual({ kind: 'noop' });
    });

    it('moves a root note: no leading slash', () => {
        const root = { path: 'Note.md', name: 'Note.md', parentPath: '' };
        expect(planSuggestionApply(root, { applyTitle: true, title: 'X' })).toEqual({ kind: 'move', finalFolder: '', finalPath: 'X.md' });
    });
});

describe('applySuggestionPlan', () => {
    it('folder + title: creates the folder once, then renames exactly once to the combined path', async () => {
        const { port, calls } = fakePort();
        const r = await applySuggestionPlan(port, source, { applyFolder: true, folder: 'Archive', applyTitle: true, title: 'T' });
        expect(r).toEqual({ ok: true, value: 'moved' });
        expect(writes(calls)).toEqual(['createFolder:Archive', 'renameFile:Archive/T.md']);
    });

    it('refuses before any write when a file sits where the folder should go', async () => {
        const { port, calls } = fakePort({ occupied: new Set(['Archive']) });
        const r = await applySuggestionPlan(port, source, { applyFolder: true, folder: 'Archive' });
        expect(r).toEqual({ ok: false, error: 'suggestion-collision' });
        expect(writes(calls)).toEqual([]);
    });

    it('moves a note to the vault root without creating a folder', async () => {
        const { port, calls } = fakePort();
        const r = await applySuggestionPlan(port, source, { applyFolder: true, folder: '/' });
        expect(r).toEqual({ ok: true, value: 'moved' });
        expect(writes(calls)).toEqual(['renameFile:Note.md']);
    });

    it("a title-only rename of a root note (parent '/') never looks up or creates a folder", async () => {
        const root = { path: 'Note.md', name: 'Note.md', parentPath: '/' };
        const { port, calls } = fakePort();
        const r = await applySuggestionPlan(port, root, { applyTitle: true, title: 'X' });
        expect(r).toEqual({ ok: true, value: 'moved' });
        expect(calls.filter((c) => c.startsWith('folderExists'))).toEqual([]);
        expect(writes(calls)).toEqual(['renameFile:X.md']);
    });

    it('an existing folder is not recreated', async () => {
        const { port, calls } = fakePort({ folders: new Set(['Archive']) });
        await applySuggestionPlan(port, source, { applyFolder: true, folder: 'Archive' });
        expect(writes(calls)).toEqual(['renameFile:Archive/Note.md']);
    });

    it('a collision refuses with zero writes', async () => {
        const { port, calls } = fakePort({ occupied: new Set(['Archive/T.md']) });
        const r = await applySuggestionPlan(port, source, { applyFolder: true, folder: 'Archive', applyTitle: true, title: 'T' });
        expect(r).toEqual({ ok: false, error: 'suggestion-collision' });
        expect(writes(calls)).toEqual([]);
    });

    it('a protected destination refuses with zero writes', async () => {
        const { port, calls } = fakePort({ unwritable: true });
        const r = await applySuggestionPlan(port, source, { applyFolder: true, folder: 'Archive' });
        expect(r).toEqual({ ok: false, error: 'suggestion-protected' });
        expect(writes(calls)).toEqual([]);
    });

    it('a protected referrer refuses with zero writes', async () => {
        const { port, calls } = fakePort({ referrers: true });
        const r = await applySuggestionPlan(port, source, { applyTitle: true, title: 'T' });
        expect(r).toEqual({ ok: false, error: 'suggestion-protected' });
        expect(writes(calls)).toEqual([]);
    });

    it('an unchanged path succeeds with zero writes and zero lookups', async () => {
        const { port, calls } = fakePort();
        const r = await applySuggestionPlan(port, source, { applyTitle: true, title: 'Note' });
        expect(r).toEqual({ ok: true, value: 'noop' });
        expect(calls).toEqual([]);
    });

    it('the source file is never its own collision (the port reports only other occupants)', async () => {
        const { port } = fakePort({ occupied: new Set() });
        const r = await applySuggestionPlan(port, source, { applyTitle: true, title: 'Other' });
        expect(r.ok).toBe(true);
    });

    it('a rename failure after folder creation leaves the folder and returns suggestion-rename-failed', async () => {
        const { port, calls } = fakePort({ rename: 'throw' });
        const r = await applySuggestionPlan(port, source, { applyFolder: true, folder: 'Archive' });
        expect(r).toEqual({ ok: false, error: 'suggestion-rename-failed' });
        expect(calls).toContain('createFolder:Archive');
    });

    it('a folder failure returns suggestion-folder-failed and never renames', async () => {
        const { port, calls } = fakePort({ createFolder: 'throw' });
        const r = await applySuggestionPlan(port, source, { applyFolder: true, folder: 'Archive' });
        expect(r).toEqual({ ok: false, error: 'suggestion-folder-failed' });
        expect(writes(calls).some((c) => c.startsWith('renameFile'))).toBe(false);
    });

    it('protection that flips during the folder await refuses at the rename seam', async () => {
        const { port } = fakePort({ rename: 'protected' });
        const r = await applySuggestionPlan(port, source, { applyFolder: true, folder: 'Archive' });
        expect(r).toEqual({ ok: false, error: 'suggestion-protected' });
    });

    it('protection at the folder seam refuses without renaming', async () => {
        const { port, calls } = fakePort({ createFolder: 'protected' });
        const r = await applySuggestionPlan(port, source, { applyFolder: true, folder: 'Archive' });
        expect(r).toEqual({ ok: false, error: 'suggestion-protected' });
        expect(writes(calls)).toEqual(['createFolder:Archive']);
    });

    it('a throwing preflight returns an error result, never a rejection', async () => {
        const { port } = fakePort();
        port.occupied = () => { throw new Error('boom'); };
        await expect(applySuggestionPlan(port, source, { applyTitle: true, title: 'T' })).resolves.toMatchObject({ ok: false });
    });
});
