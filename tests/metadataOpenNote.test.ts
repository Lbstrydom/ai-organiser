// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { updateAIOMetadata } from '../src/utils/frontmatterUtils';

describe('writing the properties of an open note', () => {
    it('saves what the editor holds first, so Obsidian does not report an outside change', async () => {
        const file = { path: 'Notes/a.md' };
        const order: string[] = [];
        const app = {
            workspace: { getLeavesOfType: () => [{ view: { file, save: async () => { order.push('save'); } } }, { view: { file: { path: 'b.md' }, save: async () => { order.push('other'); } } }] },
            fileManager: { processFrontMatter: async () => { order.push('write'); } },
        };
        await updateAIOMetadata(app as never, file as never, { 'aio-status': 'processed' });
        expect(order).toEqual(['save', 'write']);
    });

    it('returns only when the open view holds what was written, so a later edit does not collide with it', async () => {
        const file = { path: 'Notes/a.md' };
        let shown = 'old';
        const app = {
            workspace: { getLeavesOfType: () => [{ view: { file, save: async () => {}, getViewData: () => shown } }] },
            fileManager: { processFrontMatter: async () => { setTimeout(() => { shown = 'new'; }, 50); } },
            vault: { read: async () => 'new' },
        };
        await updateAIOMetadata(app as never, file as never, { 'aio-status': 'processed' });
        expect(shown).toBe('new');
    });
});
