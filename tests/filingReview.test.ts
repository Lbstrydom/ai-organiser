/** Review of the filing cluster: the points the coordinator found, each pinned red first. */
import { describe, it, expect, vi } from 'vitest';
import { readFrontmatterRecord } from '../src/utils/frontmatterKeys';
import { writtenDay, isSetAside } from '../src/services/filing/laterDate';
import { filingOrder, nextToFile } from '../src/services/filing/nextNote';
import { selectOtherFolders } from '../src/services/filing/otherFolders';
import { applyNoteFilingSetting } from '../src/services/filing/filingLive';
import { createTFile, createTFolder } from './mocks/obsidian';
import { getTranslations } from '../src/i18n';
import { fileNote, type FilingDeps } from '../src/services/filing/fileNote';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';

describe('1. a later date typed in Obsidian is read as its written day', () => {
    it('an unquoted date (a Date in js-yaml) and a quoted one give the same day', () => {
        const unquoted = readFrontmatterRecord('---\naio-later: 2026-12-25\n---\nx')?.['aio-later'];
        const quoted = readFrontmatterRecord('---\naio-later: "2026-12-25"\n---\nx')?.['aio-later'];
        expect(writtenDay(unquoted)).toBe('2026-12-25');
        expect(writtenDay(quoted)).toBe('2026-12-25');
        expect(writtenDay('tomorrow')).toBeNull();
        expect(writtenDay(undefined)).toBeNull();
        expect(isSetAside(unquoted, new Date('2026-12-20T10:00:00').getTime())).toBe(true);
    });
});

describe('2. Next follows the order the window opened with', () => {
    const groups = [{ group: 'meetings', items: [
        { path: 'a.md', actions: ['file'] }, { path: 'b.md', actions: ['file'] }, { path: 'c.md', actions: ['file'] },
    ] }] as never;
    it('after a filing the filed note is gone from the page, and Next still goes on to the row after it', () => {
        const order = filingOrder(groups);
        expect(order).toEqual(['a.md', 'b.md', 'c.md']);
        const after = [{ group: 'meetings', items: [{ path: 'a.md', actions: ['file'] }, { path: 'c.md', actions: ['file'] }] }] as never;
        expect(nextToFile(order, 'b.md', after)).toBe('c.md');
    });
    it('skips a later row that can no longer be filed, and is none at the end', () => {
        const order = ['a.md', 'b.md', 'c.md'];
        const after = [{ group: 'meetings', items: [{ path: 'a.md', actions: ['file'] }] }] as never;
        expect(nextToFile(order, 'a.md', after)).toBeNull();
    });
});

describe('8. the core never trashes a meeting whose actions are undecided', () => {
    it('refuses Trash before anything is trashed', async () => {
        const files = new Map<string, unknown>([['0 Inbox/a.md', createTFile('0 Inbox/a.md')]]);
        const trashFile = vi.fn();
        const plugin = { settings: { protectedFolders: [], paraRoots: [], sweepInboxFolders: [], outputRoot: 'x' }, app: { vault: { getAbstractFileByPath: (p: string) => files.get(p) ?? null, read: async () => 'x' }, fileManager: { renameFile: vi.fn(), trashFile }, metadataCache: { resolvedLinks: {} } } };
        const deps = { busy: () => false, leftOut: async () => false, undecided: async () => true, takeLater: async () => ({ ok: true, value: null }), putLater: async () => true, moved: async () => undefined } as unknown as FilingDeps;
        const r = await fileNote(plugin as never, { path: '0 Inbox/a.md', to: { type: 'trash', expectedHash: 'h' } }, deps);
        expect(!r.ok && r.error).toBe('filing-undecided-actions');
        expect(trashFile).not.toHaveBeenCalled();
        void createTFolder;
    });
});

describe('11. Other folder reaches any folder that is allowed', () => {
    it('leaves out the vault root, dot folders, the inbox, protected and kept-out folders', () => {
        const all = ['', '.obsidian', 'Notes/.hidden', '0 Inbox', '0 Inbox/sub', 'Private', 'Private/x', 'Skipped', 'Work', 'Work/Clients/Acme/Deep/Deeper', '2 Areas'];
        const out = selectOtherFolders(all, { protectedFolders: ['Private'], inbox: ['0 Inbox'], keptOut: (f) => f === 'Skipped' });
        expect(out).toEqual(['2 Areas', 'Work', 'Work/Clients/Acme/Deep/Deeper']);
    });
});

describe('19. the setting works at once', () => {
    const make = (on: boolean) => {
        const commands = new Set<string>();
        const plugin = {
            settings: { noteFiling: on, featureFlags: undefined },
            addCommand: vi.fn((c: { id: string }) => { commands.add(c.id); }),
            removeCommand: vi.fn((id: string) => { commands.delete(id); }),
            waitingStore: { request: vi.fn() },
            app: { workspace: { onLayoutReady: vi.fn(), updateOptions: vi.fn(), getLeavesOfType: () => [] } },
            t: getTranslations('en'),
        };
        return { plugin, commands };
    };
    it('turning it on adds the command and asks the page to read; turning it off takes the command away again', () => {
        const { plugin, commands } = make(true);
        applyNoteFilingSetting(plugin as never, () => true);
        expect(commands.has('file-note')).toBe(true);
        expect(plugin.waitingStore.request).toHaveBeenCalledWith({ immediate: true });
        expect(plugin.app.workspace.updateOptions).toHaveBeenCalled();
        applyNoteFilingSetting(plugin as never, () => true); // twice is the same as once
        expect(plugin.addCommand).toHaveBeenCalledTimes(1);
        applyNoteFilingSetting(plugin as never, () => false);
        expect(commands.has('file-note')).toBe(false);
    });
    it('off from the start adds nothing', () => {
        const { plugin } = make(false);
        applyNoteFilingSetting(plugin as never, () => false);
        expect(plugin.addCommand).not.toHaveBeenCalled();
    });
});

describe('3. an import with no finished journal entry still follows a move', () => {
    const follow = (self: unknown, from: string, to: string) => (ProcessingRuntime.prototype as unknown as { followNoteMove(this: unknown, f: string, t: string): Promise<void> }).followNoteMove.call(self, from, to);
    it('the import record naming the old path is moved by its exact path, with no journal entry', async () => {
        const moved = vi.fn(async () => undefined);
        const save = vi.fn(async () => ({ ok: true, value: undefined }));
        const self = { store: { get: () => ({ v: 1, entries: {} }), save }, ownRenames: new Set<string>(), deps: { emit: vi.fn(), notePathMoved: moved, plaudLedger: () => ({ entries: { r1: { state: 'imported', path: '0 Inbox/a.md' }, r2: { state: 'imported', path: '0 Inbox/b.md' }, r3: { state: 'hidden', path: '0 Inbox/a.md' } } }) } };
        await follow(self, '0 Inbox/a.md', '2 Areas/a.md');
        expect(moved).toHaveBeenCalledTimes(1);
        expect(moved).toHaveBeenCalledWith('r1', '0 Inbox/a.md', '2 Areas/a.md');
        expect(save).not.toHaveBeenCalled();
    });
});
