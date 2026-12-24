/** Show the clicked note, then run: nothing may ever run while another note is the open one (src/ui/openThenRun.ts). */
import { describe, it, expect, vi } from 'vitest';
import { MarkdownView, TFile } from 'obsidian';
import { openThenRun } from '../src/ui/openThenRun';

const file = (path: string) => Object.assign(new TFile(), { path, extension: 'md' });

interface Leaf { path: string | null; view: unknown; deferred: boolean; readonly isDeferred: boolean; mode: string; openFile: ReturnType<typeof vi.fn>; loadIfDeferred: ReturnType<typeof vi.fn>; getViewState: () => unknown; setViewState: ReturnType<typeof vi.fn> }

/** A workspace with tabs. `getLeaf(false)` gives the tab in front, or a new one while that one is pinned. */
function world(tabs: Array<{ file: TFile | null; deferred?: boolean; mode?: string; cursor?: [number, number] }>, { pinned = false } = {}) {
    const files = new Map<string, TFile>();
    let front = 0;
    const leaves: Leaf[] = [];
    const cursors = new Map<TFile, { line: number; ch: number }>();
    const show = (leaf: Leaf, f: TFile): void => {
        const lines = ['---', 'a: b', '---', 'Last words'];
        if (!cursors.has(f)) cursors.set(f, { line: 0, ch: 0 });
        const editor = { getCursor: () => cursors.get(f)!, lineCount: () => lines.length, getLine: (i: number) => lines[i], setCursor: (p: { line: number; ch: number }) => cursors.set(f, p), scrollTo: vi.fn() };
        leaf.path = f.path;
        leaf.view = Object.assign(new (MarkdownView as unknown as new () => object)(), { file: f, editor, getMode: () => leaf.mode });
    };
    const add = (t: { file: TFile | null; deferred?: boolean; mode?: string; cursor?: [number, number] }): Leaf => {
        const leaf: Leaf = {
            path: t.file?.path ?? null, view: {}, deferred: t.deferred ?? false, get isDeferred() { return leaf.deferred; }, mode: t.mode ?? 'source',
            openFile: vi.fn(async (f: TFile) => { show(leaf, f); front = leaves.indexOf(leaf); }),
            loadIfDeferred: vi.fn(async () => { if (leaf.deferred && t.file) { leaf.deferred = false; show(leaf, t.file); } }),
            getViewState: () => ({ type: 'markdown', state: { file: leaf.path, mode: leaf.mode } }),
            setViewState: vi.fn(async (s: { state: { mode: string } }) => { leaf.mode = s.state.mode; }),
        };
        if (t.file) { files.set(t.file.path, t.file); if (t.cursor) cursors.set(t.file, { line: t.cursor[0], ch: t.cursor[1] }); if (!leaf.deferred) show(leaf, t.file); }
        leaves.push(leaf);
        return leaf;
    };
    tabs.forEach(add);
    const active = (): TFile | null => (leaves[front]?.view as { file?: TFile }).file ?? null;
    const app = {
        vault: { getAbstractFileByPath: (p: string) => files.get(p) ?? null },
        workspace: {
            getMostRecentLeaf: () => leaves[front], getLeavesOfType: () => leaves, getActiveFile: active,
            getLeaf: () => (pinned ? add({ file: null }) : leaves[front]), setActiveLeaf: vi.fn((l: Leaf) => { front = leaves.indexOf(l); }),
        },
    };
    return { app: app as never, files, leaves, active, cursors, go: (i: number) => { front = i; }, know: (f: TFile) => { files.set(f.path, f); return f; } };
}
const needs = { editing: false, ready: () => true };

describe('openThenRun', () => {
    const [A, B] = [file('A.md'), file('B.md')];
    it('opens a note that has no tab, and runs while it is the open one; the cursor stands after the text, not above the properties', async () => {
        const w = world([{ file: A }]);
        w.know(B);
        const seen: unknown[] = [];
        expect(await openThenRun(w.app, B, needs, () => { seen.push(w.active()); })).toEqual({ ok: true, value: undefined });
        expect(seen).toEqual([B]);
        expect(w.cursors.get(B)).toEqual({ line: 3, ch: 'Last words'.length });
    });
    it('uses the tab the note already has, and leaves its cursor and the open note\'s tab alone', async () => {
        const w = world([{ file: A }, { file: B, cursor: [2, 1] }]);
        const run = vi.fn();
        await openThenRun(w.app, B, needs, run);
        expect(run).toHaveBeenCalledTimes(1);
        expect(w.active()).toBe(B);
        expect(w.leaves.map((l) => l.openFile.mock.calls.length)).toEqual([0, 0]);
        expect(w.cursors.get(B)).toEqual({ line: 2, ch: 1 });
    });
    it('loads a tab Obsidian has not loaded yet', async () => {
        const w = world([{ file: A }, { file: B, deferred: true }]);
        const run = vi.fn();
        expect((await openThenRun(w.app, B, needs, run)).ok).toBe(true);
        expect(w.leaves[1].loadIfDeferred).toHaveBeenCalled();
        expect(run).toHaveBeenCalledTimes(1);
        // Nobody chose a place in it: an insert goes after the text, not above the properties
        expect(w.cursors.get(B)).toEqual({ line: 3, ch: 'Last words'.length });
    });
    it('with the front tab pinned the note gets a tab of its own', async () => {
        const w = world([{ file: A }], { pinned: true });
        w.know(B);
        const run = vi.fn();
        await openThenRun(w.app, B, needs, run);
        expect(run).toHaveBeenCalledTimes(1);
        expect(w.leaves).toHaveLength(2);
        expect((w.leaves[0].view as { file: TFile }).file).toBe(A);
    });
    it('turns to editing only for a command that needs it', async () => {
        const w = world([{ file: A }, { file: B, mode: 'preview' }]);
        await openThenRun(w.app, B, needs, vi.fn());
        expect(w.leaves[1].mode).toBe('preview');
        await openThenRun(w.app, B, { ...needs, editing: true }, vi.fn());
        expect(w.leaves[1].mode).toBe('source');
        expect(w.cursors.get(B)).toEqual({ line: 3, ch: 'Last words'.length });
        // A place somebody chose before stays
        const chosen = world([{ file: A }, { file: B, mode: 'preview', cursor: [3, 2] }]);
        await openThenRun(chosen.app, B, { ...needs, editing: true }, vi.fn());
        expect(chosen.cursors.get(B)).toEqual({ line: 3, ch: 2 });
        expect(w.leaves[0].setViewState).not.toHaveBeenCalled();
    });
    it.each([
        ['another note is opened while this one is loading', (w: ReturnType<typeof world>) => { w.leaves[0].openFile.mockImplementation(async () => { /* A stays */ }); }],
        ['the note is deleted meanwhile', (w: ReturnType<typeof world>) => { const open = w.leaves[0].openFile.getMockImplementation() as (f: TFile) => Promise<void>; w.leaves[0].openFile.mockImplementation(async (f: TFile) => { await open(f); w.files.delete(f.path); }); }],
        ['another file took its place', (w: ReturnType<typeof world>) => { w.files.set(B.path, file(B.path)); }],
        ['focus went to another tab', (w: ReturnType<typeof world>) => { (w.app as { workspace: { setActiveLeaf: () => void } }).workspace.setActiveLeaf = () => { w.go(1); }; }],
    ])('%s: nothing runs', async (_n, disturb) => {
        const w = world([{ file: A }, { file: file('C.md') }]);
        w.know(B);
        disturb(w);
        const run = vi.fn();
        expect(await openThenRun(w.app, B, needs, run)).toEqual({ ok: false, error: 'changed' });
        expect(run).not.toHaveBeenCalled();
    });
    it.each(['loading its tab', 'opening it'])('somebody goes to another note while it is %s: that note stays in front and nothing runs', async (how) => {
        const C = file('C.md');
        const w = world(how === 'opening it' ? [{ file: A }, { file: C }] : [{ file: A }, { file: C }, { file: B, deferred: true }]);
        w.know(B);
        const leaf = how === 'opening it' ? w.leaves[0] : w.leaves[2];
        const method = how === 'opening it' ? leaf.openFile : leaf.loadIfDeferred;
        const real = method.getMockImplementation() as (f: TFile) => Promise<void>;
        method.mockImplementation(async (f: TFile) => { await real(f); w.go(1); });
        const run = vi.fn();
        expect(await openThenRun(w.app, B, needs, run)).toEqual({ ok: false, error: 'changed' });
        expect(run).not.toHaveBeenCalled();
        expect(w.active()).toBe(C);
    });
    it('another note is chosen while the view turns to editing, or the command is not ready: nothing runs', async () => {
        const w = world([{ file: A }, { file: B, mode: 'preview' }]);
        w.leaves[1].setViewState.mockImplementation(async () => { w.go(0); });
        const run = vi.fn();
        expect((await openThenRun(w.app, B, { ...needs, editing: true }, run)).ok).toBe(false);
        expect((await openThenRun(world([{ file: B }]).app, B, { editing: false, ready: () => false }, run)).ok).toBe(false);
        expect(run).not.toHaveBeenCalled();
    });
    it('a note that opens for reading has its cursor after the text once it is being edited', async () => {
        const w = world([{ file: A, mode: 'preview' }]);
        w.know(B);
        // The change of view puts the cursor back at the start
        const real = w.leaves[0].setViewState.getMockImplementation() as (s: unknown) => Promise<void>;
        w.leaves[0].setViewState.mockImplementation(async (s: unknown) => { await real(s); w.cursors.set(B, { line: 0, ch: 0 }); });
        const at: unknown[] = [];
        await openThenRun(w.app, B, { ...needs, editing: true }, () => { at.push(w.cursors.get(B)); });
        expect(at).toEqual([{ line: 3, ch: 'Last words'.length }]);
    });
    it('an action that throws is not called a note that could not be opened', async () => {
        const w = world([{ file: A }]);
        w.know(B);
        expect(await openThenRun(w.app, B, needs, () => { throw new Error('x'); })).toEqual({ ok: false, error: 'run-failed' });
    });
    it('a failing open is an error, not a throw', async () => {
        const w = world([{ file: A }]);
        w.know(B);
        w.leaves[0].openFile.mockRejectedValue(new Error('locked'));
        expect(await openThenRun(w.app, B, needs, vi.fn())).toEqual({ ok: false, error: 'open-failed' });
    });
});
