/**
 * The later date through the real write path: `applyNoteEdit` and `writeNote`, a fake vault whose open editor can be ahead of the file (Obsidian
 * saves about two seconds after a keystroke), and the same note closed (`vault.process`). Nothing about the edit itself is mocked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MarkdownView } from 'obsidian';
import { createTFile, createTFolder } from './mocks/obsidian';
import { getTranslations } from '../src/i18n';
import { setLater, bringBack, changedCount, firstFailure } from '../src/services/filing/laterNote';
import { fileNote, undoMove, filingDeps } from '../src/services/filing/fileNote';
import { buildSnapshot } from '../src/services/inboxSweep/noteSnapshot';

const FAR = '2099-01-05';
class World {
    disk = new Map<string, string>();
    files = new Map<string, unknown>();
    editor: { path: string; buffer: string; swallow: boolean } | null = null;
    renameFile = vi.fn(async (f: { path: string }, to: string) => { const t = this.disk.get(f.path) ?? ''; this.disk.delete(f.path); this.files.delete(f.path); f.path = to; this.disk.set(to, t); this.files.set(to, f); if (this.editor) this.editor.path = to; });
    trashFile = vi.fn(async (f: { path: string }) => { this.files.delete(f.path); this.disk.delete(f.path); });
    add(path: string, text: string) { const f = createTFile(path); this.files.set(path, f); this.disk.set(path, text); return f; }
    open(path: string) { this.editor = { path, buffer: this.disk.get(path) ?? '', swallow: false }; }
    /** Obsidian's save a moment after typing */
    flush() { if (this.editor) this.disk.set(this.editor.path, this.editor.buffer); }
    live(path: string): string { return this.editor && this.editor.path === path ? this.editor.buffer : this.disk.get(path) ?? ''; }
    plugin() {
        const w = this;
        const view = Object.assign(new (MarkdownView as unknown as new () => object)(), {
            get file() { return w.editor ? w.files.get(w.editor.path) : null; },
            editor: {
                getValue: () => w.editor!.buffer,
                offsetToPos: (n: number) => n as never,
                replaceRange: (text: string, from: number, to: number) => { if (!w.editor!.swallow) w.editor!.buffer = w.editor!.buffer.slice(0, from) + text + w.editor!.buffer.slice(to); },
            },
        });
        return {
            t: getTranslations('en'),
            settings: { protectedFolders: [], paraRoots: [], sweepInboxFolders: ['0 Inbox'], outputRoot: 'AI-Organiser', sweepApprovals: [] },
            saveSettings: async () => undefined,
            app: {
                vault: {
                    getAbstractFileByPath: (p: string) => w.files.get(p) ?? null,
                    read: async (f: { path: string }) => w.disk.get(f.path) ?? '',
                    readBinary: async (f: { path: string }) => new TextEncoder().encode(w.disk.get(f.path) ?? '').buffer,
                    cachedRead: async (f: { path: string }) => w.disk.get(f.path) ?? '',
                    process: async (f: { path: string }, fn: (d: string) => string) => { const next = fn(w.disk.get(f.path) ?? ''); w.disk.set(f.path, next); return next; },
                    createFolder: async (p: string) => { w.files.set(p, createTFolder(p)); },
                },
                workspace: { getLeavesOfType: () => (w.editor ? [{ view }] : []) },
                fileManager: { renameFile: w.renameFile, trashFile: w.trashFile },
                metadataCache: { resolvedLinks: {}, getFileCache: () => null },
            },
        };
    }
}

let w: World;
beforeEach(() => {
    w = new World();
    w.files.set('0 Inbox', createTFolder('0 Inbox'));
    w.files.set('2 Areas/Health', createTFolder('2 Areas/Health'));
});

const NOTE = '---\ntitle: Call\naio-later: 2026-12-20\n---\nPlain D.\n\nLine.\n';

describe('an open note whose editor is ahead of the file', () => {
    it('Bring back sees the date that is only in the editor, and removes it there', async () => {
        w.add('0 Inbox/a.md', '---\ntitle: Call\n---\nPlain D.\n\nLine.\n');
        w.open('0 Inbox/a.md');
        w.editor!.buffer = NOTE; // typed, not saved yet
        const r = await bringBack(w.plugin() as never, ['0 Inbox/a.md']);
        expect([changedCount(r), r.errors.length]).toEqual([1, 0]);
        expect(w.live('0 Inbox/a.md')).toBe('---\ntitle: Call\n---\nPlain D.\n\nLine.\n');
    });

    it('Undo of a set-aside date: set, then bring back, gives the original bytes (editor open, file behind)', async () => {
        const original = '---\ntitle: Call\n---\nPlain D.\n\nLine.\n';
        w.add('0 Inbox/a.md', original);
        w.open('0 Inbox/a.md');
        const p = w.plugin() as never;
        const set = await setLater(p, '0 Inbox/a.md', FAR);
        expect(set).toEqual({ ok: true, value: null });
        expect(w.live('0 Inbox/a.md')).toContain(`aio-later: "${FAR}"`);
        const back = await bringBack(p, ['0 Inbox/a.md'], null);
        expect([changedCount(back), back.errors.length]).toEqual([1, 0]);
        expect(w.live('0 Inbox/a.md')).toBe(original);
    });

    it('the old value is read from the live text: Later over an unsaved date returns that date', async () => {
        w.add('0 Inbox/a.md', '---\ntitle: Call\n---\nbody\n');
        w.open('0 Inbox/a.md');
        w.editor!.buffer = '---\ntitle: Call\naio-later: 2098-01-01\n---\nbody\n';
        const set = await setLater(w.plugin() as never, '0 Inbox/a.md', FAR);
        expect(set).toEqual({ ok: true, value: '2098-01-01' });
    });

    it('filing takes the unsaved date off before the move and Undo puts it back, in the editor', async () => {
        w.add('0 Inbox/a.md', '---\ntitle: Call\n---\nbody\n');
        w.open('0 Inbox/a.md');
        w.editor!.buffer = '---\ntitle: Call\naio-later: 2098-01-01\n---\nbody\n';
        const p = w.plugin();
        const r = await fileNote(p as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } });
        expect(r.ok && r.value.kind).toBe('moved');
        expect(w.live('2 Areas/Health/a.md')).toBe('---\ntitle: Call\n---\nbody\n');
        if (!r.ok || r.value.kind !== 'moved') return;
        const u = await undoMove(p as never, r.value.receipt);
        expect(u.ok).toBe(true);
        expect(w.live('0 Inbox/a.md')).toContain('aio-later: "2098-01-01"');
    });

    it('Undo of a filing keeps a date set on the note after it was filed', async () => {
        w.add('0 Inbox/a.md', '---\ntitle: Call\naio-later: 2026-12-20\n---\nbody\n');
        const p = w.plugin() as never;
        const r = await fileNote(p, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } });
        if (!r.ok || r.value.kind !== 'moved') throw new Error('not moved');
        expect((await setLater(p, '2 Areas/Health/a.md', FAR)).ok).toBe(true);
        expect((await undoMove(p, r.value.receipt)).ok).toBe(true);
        expect(w.disk.get('0 Inbox/a.md')).toContain(FAR);
        expect(w.disk.get('0 Inbox/a.md')).not.toContain('2026-12-20');
    });

    it('Trash compares with the live text, so an unsaved edit is never thrown away', async () => {
        const f = w.add('0 Inbox/a.md', 'saved text');
        w.open('0 Inbox/a.md');
        const shown = (await buildSnapshot('x.md', 'saved text', '')).contentHash;
        w.editor!.buffer = 'saved text and a new unsaved line';
        void f;
        const r = await fileNote(w.plugin() as never, { path: '0 Inbox/a.md', to: { type: 'trash', expectedHash: shown } });
        expect(!r.ok && r.error).toBe('filing-changed');
        expect(w.trashFile).not.toHaveBeenCalled();
    });

    it('undecided and left-out are decided on the live text', async () => {
        w.add('0 Inbox/a.md', '---\ntitle: Call\n---\nbody\n');
        w.open('0 Inbox/a.md');
        w.editor!.buffer = '---\ntitle: Call\naio-actions: pending\n---\nbody\n';
        const deps = filingDeps(w.plugin() as never);
        expect(await deps.undecided(w.files.get('0 Inbox/a.md') as never)).toBe(true);
    });
});

describe('results are true', () => {
    it('a set that did not set is an error, not success', async () => {
        w.add('0 Inbox/a.md', '---\ntitle: Call\n---\nbody\n');
        w.open('0 Inbox/a.md');
        w.editor!.swallow = true; // the editor accepts the change and keeps its text
        const r = await setLater(w.plugin() as never, '0 Inbox/a.md', FAR);
        expect(r.ok).toBe(false);
    });

    it('a removal that did not remove is an error', async () => {
        w.add('0 Inbox/a.md', NOTE);
        w.open('0 Inbox/a.md');
        w.editor!.swallow = true;
        const r = await bringBack(w.plugin() as never, ['0 Inbox/a.md']);
        expect(r.errors).toEqual([{ source: '0 Inbox/a.md', error: 'filing-failed' }]);
        expect(changedCount(r)).toBe(0);
    });

    it('a note with no date is nothing changed: zero, never a success to announce', async () => {
        w.add('0 Inbox/a.md', '---\ntitle: Call\n---\nbody\n');
        const r = await bringBack(w.plugin() as never, ['0 Inbox/a.md']);
        expect([changedCount(r), r.errors.length, r.items[0].state]).toEqual([0, 0, 'unchanged']);
    });

    it('a batch says what each note did: a missing note and a failed write are each their own outcome, in order', async () => {
        w.add('0 Inbox/a.md', NOTE);
        w.open('0 Inbox/a.md');
        w.editor!.swallow = true;
        const r = await bringBack(w.plugin() as never, ['0 Inbox/gone.md', '0 Inbox/a.md']);
        expect(r.items.map((i) => i.state)).toEqual(['missing', 'failed']);
        const ok = await bringBack(w.plugin() as never, ['0 Inbox/gone.md']);
        expect(ok.items).toEqual([{ path: '0 Inbox/gone.md', state: 'missing' }]);
        expect(ok.errors).toEqual([]);
        // a note that was gone is never reported as done
        expect(firstFailure(ok)).toBe('filing-gone');
    });
});

describe('the whole path with the note closed (vault.process)', () => {
    it('set aside, bring back: the same bytes', async () => {
        const original = '---\ntitle: Call\n---\nPlain D.\n\nLine.\n';
        w.add('0 Inbox/a.md', original);
        const p = w.plugin() as never;
        expect((await setLater(p, '0 Inbox/a.md', FAR)).ok).toBe(true);
        expect(w.disk.get('0 Inbox/a.md')).toBe(`---\ntitle: Call\naio-later: "${FAR}"\n---\nPlain D.\n\nLine.\n`);
        expect(changedCount(await bringBack(p, ['0 Inbox/a.md'], null))).toBe(1);
        expect(w.disk.get('0 Inbox/a.md')).toBe(original);
    });

    it('a note that only gets its frontmatter from the date gives it back without an empty pair', async () => {
        w.add('0 Inbox/a.md', 'Plain D.\n\nLine.\n');
        const p = w.plugin() as never;
        await setLater(p, '0 Inbox/a.md', FAR);
        await bringBack(p, ['0 Inbox/a.md'], null);
        expect(w.disk.get('0 Inbox/a.md')).toBe('Plain D.\n\nLine.\n');
    });

    it('later, then archive, then undo: the bytes that came back are the ones that left', async () => {
        w.add('0 Inbox/a.md', '---\ntitle: Call\naio-later: 2026-12-20\n---\nPlain D.\n\nLine.\n');
        const p = w.plugin() as never;
        const r = await fileNote(p, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } });
        if (!r.ok || r.value.kind !== 'moved') throw new Error('not moved');
        expect(w.disk.get('2 Areas/Health/a.md')).toBe('---\ntitle: Call\n---\nPlain D.\n\nLine.\n');
        expect((await undoMove(p, r.value.receipt)).ok).toBe(true);
        expect(w.disk.get('0 Inbox/a.md')).toBe('---\ntitle: Call\naio-later: "2026-12-20"\n---\nPlain D.\n\nLine.\n');
    });
});
