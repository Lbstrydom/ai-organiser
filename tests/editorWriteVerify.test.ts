/**
 * The editor write checks its own result. Measured in the real app (Live Preview, properties shown): `replaceRange`, `editor.transaction` and a plain
 * `cm.dispatch` that delete text inside the frontmatter are dropped silently; `cm.dispatch({ filter: false })`, `setValue` and `vault.process` work.
 * The fake editor below behaves that way. Everything above it is real: `applyNoteEdit`, `writeNote`, the later-date writers and filing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MarkdownView } from 'obsidian';
import { createTFile, createTFolder } from './mocks/obsidian';
import { getTranslations } from '../src/i18n';
import { applyNoteEdit } from '../src/services/noteEdit/applyNoteEdit';
import { setLater, bringBack, changedCount } from '../src/services/filing/laterNote';
import { fileNote, undoMove } from '../src/services/filing/fileNote';
import { replaceFrontmatterScalar } from '../src/utils/frontmatterKeys';
import { ok, err } from '../src/core/result';

const FAR = '2099-01-05';
type Mode = 'live-preview' | 'refuse-all' | 'lf';

class World {
    disk = new Map<string, string>();
    files = new Map<string, unknown>();
    editor: { path: string; buffer: string; mode: Mode } | null = null;
    renameFile = vi.fn(async (f: { path: string }, to: string) => { const t = this.disk.get(f.path) ?? ''; this.disk.delete(f.path); this.files.delete(f.path); if (this.editor && this.editor.path === f.path) this.editor.path = to; f.path = to; this.disk.set(to, t); this.files.set(to, f); });
    add(path: string, text: string) { const f = createTFile(path); this.files.set(path, f); this.disk.set(path, text); return f; }
    open(path: string, mode: Mode = 'live-preview') { this.editor = { path, buffer: this.disk.get(path) ?? '', mode }; }
    live(path: string): string { return this.editor && this.editor.path === path ? this.editor.buffer : this.disk.get(path) ?? ''; }
    /** Live Preview drops a PURE removal (no inserted text) inside the properties (measured: other edits there, and every body edit, land). */
    private droppedByLivePreview(from: number, to: number, insert: string): boolean {
        if (insert !== '') return false;
        const buf = this.editor!.buffer;
        if (!buf.startsWith('---')) return false;
        const close = buf.indexOf('\n---', 3);
        return close !== -1 && to > from && from < close + 4;
    }
    private apply(from: number, to: number, insert: string, filter: boolean): void {
        const e = this.editor!;
        if (e.mode === 'refuse-all') return;
        if (filter && this.droppedByLivePreview(from, to, insert)) return;
        e.buffer = e.buffer.slice(0, from) + (e.mode === 'lf' ? insert.replace(/\r\n/g, '\n') : insert) + e.buffer.slice(to);
    }
    plugin() {
        const w = this;
        const view = Object.assign(new (MarkdownView as unknown as new () => object)(), {
            get file() { return w.editor ? w.files.get(w.editor.path) : null; },
            editor: {
                getValue: () => w.editor!.buffer,
                offsetToPos: (n: number) => n as never,
                replaceRange: (text: string, from: number, to: number) => w.apply(from, to, text, true),
                setValue: (v: string) => { if (w.editor!.mode !== 'refuse-all') w.editor!.buffer = v; },
                cm: { dispatch: (spec: { changes: { from: number; to: number; insert: string }; filter?: boolean }) => w.apply(spec.changes.from, spec.changes.to, spec.changes.insert, spec.filter !== false) },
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
                    cachedRead: async (f: { path: string }) => w.disk.get(f.path) ?? '',
                    process: async (f: { path: string }, fn: (d: string) => string) => { const next = fn(w.disk.get(f.path) ?? ''); w.disk.set(f.path, next); return next; },
                    createFolder: async (p: string) => { w.files.set(p, createTFolder(p)); },
                },
                workspace: { getLeavesOfType: () => (w.editor ? [{ view }] : []) },
                fileManager: { renameFile: w.renameFile, trashFile: vi.fn() },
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

const WITH_DATE = (where: 'only' | 'last' | 'middle'): string => ({
    only: `---\naio-later: "${FAR}"\n---\nPlain D.\n\nLine.\n`,
    last: `---\ntitle: Call\naio-later: "${FAR}"\n---\nPlain D.\n\nLine.\n`,
    middle: `---\ntitle: Call\naio-later: "${FAR}"\ntags: [a]\n---\nPlain D.\n\nLine.\n`,
})[where];
const WITHOUT = (where: 'only' | 'last' | 'middle'): string => ({ only: 'Plain D.\n\nLine.\n', last: '---\ntitle: Call\n---\nPlain D.\n\nLine.\n', middle: '---\ntitle: Call\ntags: [a]\n---\nPlain D.\n\nLine.\n' })[where];

describe('Live Preview drops edits that delete inside the frontmatter: the writer finds out and writes another way', () => {
    for (const where of ['only', 'last', 'middle'] as const) {
        it(`Bring back (date ${where}) lands in the editor`, async () => {
            w.add('0 Inbox/a.md', WITH_DATE(where));
            w.open('0 Inbox/a.md');
            expect(changedCount(await bringBack(w.plugin() as never, ['0 Inbox/a.md']))).toBe(1);
            expect(w.live('0 Inbox/a.md')).toBe(WITHOUT(where));
        });
    }

    it('set aside and Undo: the same bytes', async () => {
        w.add('0 Inbox/a.md', WITHOUT('last'));
        w.open('0 Inbox/a.md');
        const p = w.plugin() as never;
        expect((await setLater(p, '0 Inbox/a.md', FAR)).ok).toBe(true);
        expect(w.live('0 Inbox/a.md')).toBe(WITH_DATE('last'));
        expect(changedCount(await bringBack(p, ['0 Inbox/a.md'], null))).toBe(1);
        expect(w.live('0 Inbox/a.md')).toBe(WITHOUT('last'));
    });

    it('set aside, then archive, then Undo', async () => {
        w.add('0 Inbox/a.md', WITHOUT('last'));
        w.open('0 Inbox/a.md');
        const p = w.plugin() as never;
        await setLater(p, '0 Inbox/a.md', FAR);
        const r = await fileNote(p, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } });
        if (!r.ok || r.value.kind !== 'moved') throw new Error('not moved');
        expect(w.live('2 Areas/Health/a.md')).toBe(WITHOUT('last'));
        expect((await undoMove(p, r.value.receipt)).ok).toBe(true);
        expect(w.live('0 Inbox/a.md')).toBe(WITH_DATE('last'));
    });

    it('a date typed and not yet saved is removed before the move', async () => {
        w.add('0 Inbox/a.md', WITHOUT('last'));
        w.open('0 Inbox/a.md');
        w.editor!.buffer = '---\ntitle: Call\naio-later: 2098-01-01\n---\nPlain D.\n\nLine.\n';
        const r = await fileNote(w.plugin() as never, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } });
        expect(r.ok && r.value.kind).toBe('moved');
        expect(w.live('2 Areas/Health/a.md')).toBe(WITHOUT('last'));
    });

    it('a value cut short (pending to pend) is a pure removal: dropped, then forced', async () => {
        w.add('0 Inbox/a.md', '---\ntitle: Call\naio-actions: pending\n---\nbody\n');
        w.open('0 Inbox/a.md');
        const done = await applyNoteEdit(w.plugin() as never, {
            kind: 'composite', filePath: '0 Inbox/a.md', baseline: w.disk.get('0 Inbox/a.md')!,
            recompute: (cur) => ok({ content: cur.replace('pending', 'pend') }),
        }, { review: false });
        expect(done.ok).toBe(true);
        expect(w.live('0 Inbox/a.md')).toBe('---\ntitle: Call\naio-actions: pend\n---\nbody\n');
    });

    it('a status value change inside the block (aio-actions: pending to done) lands', async () => {
        w.add('0 Inbox/a.md', '---\ntitle: Call\naio-actions: pending\n---\nbody\n');
        w.open('0 Inbox/a.md');
        const done = await applyNoteEdit(w.plugin() as never, {
            kind: 'composite', filePath: '0 Inbox/a.md', baseline: w.disk.get('0 Inbox/a.md')!,
            recompute: (cur) => { const n = replaceFrontmatterScalar(cur, 'aio-actions', () => true, 'done'); return n.ok ? ok({ content: n.value }) : err(n.error); },
        }, { review: false });
        expect(done.ok).toBe(true);
        expect(w.live('0 Inbox/a.md')).toBe('---\ntitle: Call\naio-actions: done\n---\nbody\n');
    });

    it('an edit that lands the normal way is left as it is (no second write)', async () => {
        w.add('0 Inbox/a.md', 'body\n');
        w.open('0 Inbox/a.md');
        const p = w.plugin();
        const cm = (p.app.workspace.getLeavesOfType()[0].view as unknown as { editor: { cm: { dispatch: (s: unknown) => void } } }).editor.cm;
        const spy = vi.spyOn(cm, 'dispatch');
        const done = await applyNoteEdit(p as never, { kind: 'composite', filePath: '0 Inbox/a.md', baseline: 'body\n', recompute: (cur) => ok({ content: cur + 'more\n' }) }, { review: false });
        expect(done.ok).toBe(true);
        expect(spy).not.toHaveBeenCalled();
        expect(w.live('0 Inbox/a.md')).toBe('body\nmore\n');
    });
});

describe('an editor that refuses everything is a failure, never a success', () => {
    it('applyNoteEdit says write-failed', async () => {
        w.add('0 Inbox/a.md', 'body\n');
        w.open('0 Inbox/a.md', 'refuse-all');
        const done = await applyNoteEdit(w.plugin() as never, { kind: 'composite', filePath: '0 Inbox/a.md', baseline: 'body\n', recompute: (cur) => ok({ content: cur + 'more\n' }) }, { review: false });
        expect(!done.ok && done.error).toBe('write-failed');
    });
    it('Later, Bring back and filing report the failure and move nothing', async () => {
        w.add('0 Inbox/a.md', WITH_DATE('last'));
        w.open('0 Inbox/a.md', 'refuse-all');
        const p = w.plugin() as never;
        expect((await setLater(p, '0 Inbox/a.md', '2099-02-01')).ok).toBe(false);
        expect((await bringBack(p, ['0 Inbox/a.md'])).errors).toHaveLength(1);
        const r = await fileNote(p, { path: '0 Inbox/a.md', to: { type: 'move', folder: '2 Areas/Health' } });
        expect(r.ok).toBe(false);
        expect(w.renameFile).not.toHaveBeenCalled();
    });
});

describe('line ends', () => {
    it('a candidate with CRLF is not a failed write when the editor keeps LF', async () => {
        w.add('0 Inbox/a.md', 'body\n');
        w.open('0 Inbox/a.md', 'lf');
        const done = await applyNoteEdit(w.plugin() as never, { kind: 'composite', filePath: '0 Inbox/a.md', baseline: 'body\n', recompute: () => ok({ content: 'body\nmore\r\n' }) }, { review: false });
        expect(done.ok).toBe(true);
        expect(w.live('0 Inbox/a.md')).toBe('body\nmore\n');
    });
});

describe('a note filed from the vault root goes back to the root', () => {
    it('Undo puts it at the top level, not at /a.md', async () => {
        w.add('a.md', 'body\n');
        const p = w.plugin() as never;
        const r = await fileNote(p, { path: 'a.md', to: { type: 'move', folder: '2 Areas/Health' } });
        if (!r.ok || r.value.kind !== 'moved') throw new Error('not moved');
        expect((await undoMove(p, r.value.receipt)).ok).toBe(true);
        expect(w.files.has('a.md')).toBe(true);
        expect(w.files.has('/a.md')).toBe(false);
    });
});
