/** Hand-back choices are written one at a time, and a failed save leaves what was there. */
import { describe, it, expect, vi } from 'vitest';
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

    it('an old window can neither bring back nor apply a version that was replaced', async () => {
        const plugin = pluginWith([rec('a', { x: { ...open, state: 'declined', replaced: true }, y: { ...open, replaced: true } })]);
        expect(await undoDismiss(plugin, 'a', 'x')).toEqual({ ok: false, error: 'handback-replaced' });
        expect(await dismissOpenItems(plugin, 'a')).toEqual({ ok: false, error: 'handback-replaced' });
        const prepared = { id: 'a', notePath: 'a.md', items: [] } as unknown as PreparedHandback;
        const withProject = { ...plugin, app: { vault: { getAbstractFileByPath: () => null } } } as unknown as AIOrganiserPlugin;
        const res = await applyHandback(withProject, prepared, { projectId: 'p', ticked: new Set(['y']), rememberChat: false }, async () => null);
        expect(res.ok).toBe(false);
        expect(plugin.settings.aiHandbacks.a.items.y.state).toBe('pending');
    });
});
