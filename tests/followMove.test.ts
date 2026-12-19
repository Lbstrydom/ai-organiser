import { describe, it, expect, vi } from 'vitest';
import { followNoteMove } from '../src/services/filing/followMove';

const approval = (path: string) => ({ runId: 'r', createdAt: 'x', reportPath: 'r.md', reportDone: true, ledgerDone: true,
    tasks: [{ id: 't1', text: 'x', context: '', sourcePath: path, sourceHash: 'h', state: 'exported' }], dispositions: [{ sourcePath: path, sourceHash: 'h', markSwept: true }] });

describe('the meeting records follow a filed note, with the inbox sweep off too', () => {
    it('the journal and import record are told, and the sweep approvals are remapped', async () => {
        const follow = vi.fn(async () => undefined);
        const save = vi.fn(async () => undefined);
        const plugin = { plaudImport: { followNoteMove: follow }, settings: { sweepApprovals: [approval('0 Inbox/a.md'), approval('0 Inbox/b.md')] }, saveSettings: save };
        await followNoteMove(plugin as never, '0 Inbox/a.md', '2 Areas/a.md');
        expect(follow).toHaveBeenCalledWith('0 Inbox/a.md', '2 Areas/a.md');
        expect(plugin.settings.sweepApprovals[0].tasks[0].sourcePath).toBe('2 Areas/a.md');
        expect(plugin.settings.sweepApprovals[0].dispositions[0].sourcePath).toBe('2 Areas/a.md');
        expect(plugin.settings.sweepApprovals[1].tasks[0].sourcePath).toBe('0 Inbox/b.md');
        expect(save).toHaveBeenCalledTimes(1);
    });

    it('a move that no record names changes and saves nothing; no importer is fine', async () => {
        const save = vi.fn(async () => undefined);
        const plugin = { plaudImport: null, settings: { sweepApprovals: [approval('0 Inbox/b.md')] }, saveSettings: save };
        await followNoteMove(plugin as never, '0 Inbox/a.md', '2 Areas/a.md');
        expect(save).not.toHaveBeenCalled();
    });

    it('running it twice (the filing and the rename event) is the same as once', async () => {
        const plugin = { plaudImport: null, settings: { sweepApprovals: [approval('0 Inbox/a.md')] }, saveSettings: vi.fn(async () => undefined) };
        await followNoteMove(plugin as never, '0 Inbox/a.md', '2 Areas/a.md');
        await followNoteMove(plugin as never, '0 Inbox/a.md', '2 Areas/a.md');
        expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
    });

    it('a failing importer does not stop the approvals following', async () => {
        const plugin = { plaudImport: { followNoteMove: async () => { throw new Error('busy'); } }, settings: { sweepApprovals: [approval('0 Inbox/a.md')] }, saveSettings: vi.fn(async () => undefined) };
        await followNoteMove(plugin as never, '0 Inbox/a.md', '2 Areas/a.md');
        expect(plugin.settings.sweepApprovals[0].tasks[0].sourcePath).toBe('2 Areas/a.md');
    });
});


import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';

describe('the processing journal follows a filed meeting note', () => {
    const entry = (id: string, stage: string, notePath: string) => ({ plaudId: id, stage, notePath, meetingId: `m-${id}` });
    const run = async (entries: Record<string, ReturnType<typeof entry>>, from: string, to: string) => {
        const journal = { v: 1, entries };
        const save = vi.fn(async () => ({ ok: true, value: undefined }));
        const moved = vi.fn(async () => undefined);
        const emit = vi.fn();
        const self = { store: { get: () => journal, save }, ownRenames: new Set<string>(), deps: { emit, notePathMoved: moved } };
        await (ProcessingRuntime.prototype as unknown as { followNoteMove(this: unknown, f: string, t: string): Promise<void> }).followNoteMove.call(self, from, to);
        return { journal, save, moved, emit };
    };

    it('a finished entry takes the new path and the import record is told', async () => {
        const r = await run({ p1: entry('p1', 'written', '0 Inbox/a.md') }, '0 Inbox/a.md', '2 Areas/a.md');
        expect(r.journal.entries.p1.notePath).toBe('2 Areas/a.md');
        expect(r.moved).toHaveBeenCalledWith('p1', '0 Inbox/a.md', '2 Areas/a.md');
        expect(r.save).toHaveBeenCalledTimes(1);
    });

    it('an entry still being made, or another note, keeps its path and nothing is saved', async () => {
        const r = await run({ p1: entry('p1', 'generating', '0 Inbox/a.md'), p2: entry('p2', 'written', '0 Inbox/b.md') }, '0 Inbox/a.md', '2 Areas/a.md');
        expect(r.journal.entries.p1.notePath).toBe('0 Inbox/a.md');
        expect(r.journal.entries.p2.notePath).toBe('0 Inbox/b.md');
        expect(r.save).not.toHaveBeenCalled();
    });
});
