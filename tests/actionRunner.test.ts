/**
 * runAction (docs/plans/navigation-discoverability.md, decision 9): the active context runs the
 * command as the palette does; a scoped target runs its binding only after the target is checked
 * again, and is never swapped for the active file.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile } from 'obsidian';
import { clearMockNotices, mockNotices } from './mocks/obsidian';

const chats = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('../src/ui/modals/UnifiedChatModal', () => ({ UnifiedChatModal: class { constructor(_app: unknown, _plugin: unknown, options: Record<string, unknown>) { chats.push(options); } open(): void { /* what it was opened with is what counts */ } } }));

import { runAction, targetStillValid, type RunContext } from '../src/services/actionRunner';

const ready = { state: 'ready' as const, reasons: [] };
const file = (path: string, extension = 'md') => Object.assign(new TFile(), { path, extension, name: path });

function plugin(existing: TFile[]) {
    const exec = vi.fn();
    const tagged: TFile[][] = [];
    const p = {
        app: {
            commands: { executeCommandById: exec },
            vault: { getAbstractFileByPath: (path: string) => existing.find((f) => f.path === path) ?? null },
            workspace: { getActiveViewOfType: () => null },
        },
        analyzeAndTagFiles: async (files: TFile[]) => { tagged.push(files); },
    };
    return { p, exec, tagged };
}
const ctx = (over: Partial<RunContext> = {}): RunContext => ({
    availabilityOf: () => ready,
    reasonText: (s) => `not ready: ${s}`,
    staleTarget: 'stale',
    ...over,
});

beforeEach(() => clearMockNotices());

describe('runAction', () => {
    it('the active context runs the command by id, exactly like the palette', () => {
        const { p, exec } = plugin([]);
        runAction(p as never, 'sweep-inbox', { kind: 'active' }, ctx());
        expect(exec).toHaveBeenCalledWith('ai-organiser:sweep-inbox');
    });

    it('"Ask about this note" starts a new talk about that note; the command, and an empty note, leave the choice to the window', () => {
        const { p, exec } = plugin([]);
        let text = 'The hedge is due.';
        Object.assign(p.app.workspace, { activeEditor: { editor: { getValue: () => text, getSelection: () => '' } }, getActiveFile: () => file('Garden.md') });
        let sections = [{ type: 'yaml' }, { type: 'heading' }, { type: 'paragraph' }];
        Object.assign(p.app, { metadataCache: { getFileCache: () => ({ sections }) } });
        chats.length = 0;
        runAction(p as never, 'chat-with-ai', { kind: 'active' }, ctx({ clicked: true }));
        expect(chats[0]).toMatchObject({ noteContent: text, initialMode: 'note', startNew: true });
        expect(exec).not.toHaveBeenCalled();
        text = '  ';
        runAction(p as never, 'chat-with-ai', { kind: 'active' }, ctx({ clicked: true }));
        expect(chats[1]).not.toHaveProperty('initialMode');
        // Only properties and a title: the menu calls it empty too
        text = '---\ntags: [a]\n---\n# Garden';
        sections = sections.slice(0, 2);
        runAction(p as never, 'chat-with-ai', { kind: 'active' }, ctx({ clicked: true }));
        expect(chats[2]).not.toHaveProperty('initialMode');
        runAction(p as never, 'chat-with-ai', { kind: 'active' }, ctx());
        runAction(p as never, 'enhance-note', { kind: 'active' }, ctx({ clicked: true }));
        expect(exec.mock.calls).toEqual([['ai-organiser:chat-with-ai'], ['ai-organiser:enhance-note']]);
    });

    it('a row that fails is logged and told, as every handler', () => {
        const { p } = plugin([]);
        const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        Object.defineProperty(p.app.workspace, 'activeEditor', { get: () => { throw new Error('gone'); } });
        runAction(p as never, 'chat-with-ai', { kind: 'active' }, ctx({ clicked: true, failed: 'It failed' }));
        expect(mockNotices).toEqual(['It failed']);
        expect(logged).toHaveBeenCalled();
        logged.mockRestore();
    });

    it('a file target runs its binding on THAT file', async () => {
        const a = file('a.md');
        const { p, exec, tagged } = plugin([a]);
        runAction(p as never, 'smart-tag', { kind: 'file', file: a }, ctx());
        await new Promise((r) => setTimeout(r, 0));
        expect(tagged.map((b) => b.map((f) => f.path))).toEqual([['a.md']]);
        expect(exec).not.toHaveBeenCalled();
    });

    it('a deleted file runs nothing and says so', () => {
        const { p, exec, tagged } = plugin([]);
        runAction(p as never, 'smart-tag', { kind: 'file', file: file('gone.md') }, ctx());
        expect(tagged).toEqual([]);
        expect(exec).not.toHaveBeenCalled();
        expect(mockNotices).toEqual(['stale']);
    });

    it('an action without a binding is never run against a file (no substitution of the active file)', () => {
        const a = file('a.md');
        const { p, exec } = plugin([a]);
        runAction(p as never, 'enhance-note', { kind: 'file', file: a }, ctx());
        expect(exec).not.toHaveBeenCalled();
        expect(mockNotices).toEqual(['stale']);
    });

    it('a failing handler is logged and told to the user', async () => {
        const a = file('a.md');
        const { p } = plugin([a]);
        (p as unknown as { analyzeAndTagFiles: () => Promise<void> }).analyzeAndTagFiles = async () => { throw new Error('boom'); };
        runAction(p as never, 'smart-tag', { kind: 'file', file: a }, ctx({ failed: 'it failed' }));
        await new Promise((r) => setTimeout(r, 0));
        expect(mockNotices).toEqual(['it failed']);
    });

    it('an action that is no longer ready runs nothing and says why', () => {
        const { p, exec } = plugin([]);
        runAction(p as never, 'sweep-inbox', { kind: 'active' }, ctx({ availabilityOf: () => ({ state: 'feature-off', reasons: ['feature-off'] }) }));
        expect(exec).not.toHaveBeenCalled();
        expect(mockNotices).toEqual(['not ready: feature-off']);
    });
});

describe('targetStillValid', () => {
    it('a selection whose note is not open any more is stale', () => {
        const a = file('a.md');
        const { p } = plugin([a]);
        expect(targetStillValid(p as never, { kind: 'selection', file: a, text: 'x', from: 0, to: 1 })).toBe(false);
    });
    it('a file deleted and recreated under the same path is a different file, and stale', () => {
        const original = file('a.md');
        const { p } = plugin([file('a.md')]); // same path, a new object
        expect(targetStillValid(p as never, { kind: 'file', file: original })).toBe(false);
    });
    it('a multi-selection with one file gone is stale', () => {
        const a = file('a.md');
        const { p } = plugin([a]);
        expect(targetStillValid(p as never, { kind: 'files', files: [a, file('b.md')] })).toBe(false);
        expect(targetStillValid(p as never, { kind: 'files', files: [a] })).toBe(true);
    });
});
