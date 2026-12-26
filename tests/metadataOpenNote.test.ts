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
        await updateAIOMetadata(app as never, file as never, { status: 'processed' });
        expect(order).toEqual(['save', 'write']);
    });
});
