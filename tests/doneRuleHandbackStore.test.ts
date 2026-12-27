/** Hand-back choices are written one at a time, and a failed save leaves what was there. */
import { describe, it, expect, vi } from 'vitest';
import { TFile } from 'obsidian';
vi.mock('../src/services/projects/projectService', () => ({ getProjectService: () => ({ resolveProject: () => ({ ok: true, value: { notePath: 'p.md' } }) }) }));
vi.mock('../src/services/aiWorkspaces/workspaceService', () => ({ aiWorkspacesActive: () => true, getWorkspace: () => ({ chats: [] }) }));
vi.mock('../src/services/featureService', () => ({ isFeatureEnabled: () => true }));
import { applyHandback, dismissOpenItems, undoDismiss, type PreparedHandback } from '../src/services/aiWorkspaces/handbackService';
import type { HandbackRecord, JournalItem } from '../src/services/aiWorkspaces/handbackJournal';
import type AIOrganiserPlugin from '../src/main';

const rec = (id: string, items: Record<string, JournalItem>): HandbackRecord => ({ version: 1, id, notePath: `${id}.md`, createdAt: '', items });
const open: JournalItem = { section: 'decisions', state: 'pending' };

function pluginWith(records: HandbackRecord[], save: () => Promise<void> = async () => {}): AIOrganiserPlugin {
    return { settings: { aiHandbacks: Object.fromEntries(records.map((r) => [r.id, r])) }, saveSettings: save } as unknown as AIOrganiserPlugin;
}

describe('hand-back choices', () => {
    it('"Nothing to track here" and its Undo change the journal only', async () => {
        const plugin = pluginWith([rec('a', { x: open })]);
        expect((await dismissOpenItems(plugin, 'a')).ok).toBe(true);
        expect(plugin.settings.aiHandbacks.a.items.x.state).toBe('declined');
        expect((await undoDismiss(plugin, 'a', 'x')).ok).toBe(true);
        expect(plugin.settings.aiHandbacks.a.items.x.state).toBe('pending');
    });

    it('a failed save keeps the items open and does not undo another choice', async () => {
        let calls = 0;
        const plugin = pluginWith([rec('a', { x: open }), rec('b', { x: open })], async () => { if (++calls === 1) throw new Error('disk'); });
        const [a, b] = await Promise.all([dismissOpenItems(plugin, 'a'), dismissOpenItems(plugin, 'b')]);
        expect([a.ok, b.ok]).toEqual([false, true]);
        expect(plugin.settings.aiHandbacks.a.items.x.state).toBe('pending');
        expect(plugin.settings.aiHandbacks.b.items.x.state).toBe('declined');
    });

    it('a refused choice saves nothing', async () => {
        const save = vi.fn(async () => {});
        const plugin = pluginWith([rec('a', { x: { ...open, replaced: true } })], save);
        expect((await dismissOpenItems(plugin, 'a')).ok).toBe(false);
        expect(save).not.toHaveBeenCalled();
    });

    it('an old window can neither bring back nor dismiss a version that was replaced', async () => {
        const plugin = pluginWith([rec('a', { x: { ...open, state: 'declined', replaced: true }, y: { ...open, replaced: true } })]);
        expect(await undoDismiss(plugin, 'a', 'x')).toEqual({ ok: false, error: 'handback-replaced' });
        expect(await dismissOpenItems(plugin, 'a')).toEqual({ ok: false, error: 'handback-replaced' });
    });

    it('a version replaced while the choice waits its turn is refused, not reported as done', async () => {
        let release = (): void => {};
        const held = new Promise<void>((resolve) => { release = resolve; });
        let calls = 0;
        const plugin = pluginWith([rec('a', { x: open }), rec('b', { x: open })], async () => { if (++calls === 1) await held; });
        const first = dismissOpenItems(plugin, 'b');
        const second = dismissOpenItems(plugin, 'a');
        await new Promise((r) => setTimeout(r, 0));
        plugin.settings.aiHandbacks = { ...plugin.settings.aiHandbacks, a: rec('a', { x: { ...open, replaced: true } }) };
        release();
        expect((await first).ok).toBe(true);
        expect(await second).toEqual({ ok: false, error: 'handback-replaced' });
    });

    it('an item left alone since the window was drawn is not applied from it', async () => {
        const read = vi.fn(async () => '');
        const plugin = { ...pluginWith([rec('a', { y: open })]), app: { vault: { read, getAbstractFileByPath: (p: string) => Object.assign(new TFile(), { path: p, basename: p }) } } } as unknown as AIOrganiserPlugin;
        const prepared = { id: 'a', notePath: 'a.md', parse: {}, items: [{ id: 'y', state: 'pending', item: { section: 'decisions', text: 'T', ordinal: 0 } }] } as unknown as PreparedHandback;
        await dismissOpenItems(plugin, 'a');
        const res = await applyHandback(plugin, prepared, { projectId: 'p', ticked: new Set(['y']), rememberChat: false }, async () => null);
        expect(res).toEqual({ ok: true, value: { applied: 0, failed: 0, declined: 0 } });
        expect(plugin.settings.aiHandbacks.a.items.y.state).toBe('declined');
    });

    it('applying a replaced item writes nothing; the same set-up reaches the project without the mark', async () => {
        const run = async (replaced: boolean) => {
            const item: JournalItem = { ...open, ...(replaced ? { replaced: true as const } : {}) };
            const read = vi.fn(async () => { throw new Error('reached the notes'); });
            const plugin = { ...pluginWith([rec('a', { y: item })]), app: { vault: { read, getAbstractFileByPath: (p: string) => Object.assign(new TFile(), { path: p, basename: p }) } } } as unknown as AIOrganiserPlugin;
            const prepared = { id: 'a', notePath: 'a.md', items: [{ id: 'y', state: 'pending', item: { section: 'decisions', text: 'T', ordinal: 0 } }] } as unknown as PreparedHandback;
            const res = await applyHandback(plugin, prepared, { projectId: 'p', ticked: new Set(['y']), rememberChat: false }, async () => null);
            return { res, reads: read.mock.calls.length };
        };
        expect(await run(true)).toEqual({ res: { ok: false, error: 'handback-replaced' }, reads: 0 });
        expect((await run(false)).reads).toBe(1);
    });
});
