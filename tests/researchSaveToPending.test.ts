import { describe, it, expect } from 'vitest';
import { ResearchModeHandler } from '../src/ui/chat/ResearchModeHandler';
import { holdNote } from '../src/services/noteEdit/applyNoteEdit';
import { mockNotices, clearMockNotices } from './mocks/obsidian';
import { oneTab } from './helpers/oneTab';

type Harness = {
    selectedUrls: string[];
    actionSaveToPending(ctx: unknown, cb: unknown): Promise<void>;
};
const OTHER = '# Other\n';
const SAVED = 'Source URLs saved to Pending section';

async function run(doc: string, urls: string[], turned = false) {
    clearMockNotices();
    const d = oneTab(doc, OTHER, async () => ({}));
    const handler = Object.create(ResearchModeHandler.prototype) as Harness;
    handler.selectedUrls = urls;
    const into = holdNote(d.plugin.app, d.view);
    if (turned) d.turn();
    await handler.actionSaveToPending({ plugin: { t: { modals: { unifiedChat: {} } } }, fullPlugin: d.plugin }, { getNote: () => into });
    return { asked: d.disk.get('asked.md'), other: d.disk.get('other.md') };
}

describe('ResearchModeHandler.actionSaveToPending', () => {
    it('writes the URLs under an existing Pending heading and reports success', async () => {
        expect((await run('# T\n\n## Pending', ['https://a.example'])).asked).toBe('# T\n\n## Pending\n- https://a.example\n');
        expect(mockNotices).toEqual([SAVED]);
    });

    it('a "## Pending Integration" heading no longer swallows the write silently', async () => {
        const doc = '# T\n\n## Pending Integration\nkeep\n';
        const { asked } = await run(doc, ['https://a.example']);
        expect(asked).toContain('## Pending\n- https://a.example');
        expect(asked!.startsWith(doc)).toBe(true);
        expect(mockNotices).toEqual([SAVED]);
    });

    it('writes nothing and reports no success when there are no URLs', async () => {
        expect((await run('# T\n## Pending\n', [])).asked).toBe('# T\n## Pending\n');
        expect(mockNotices).toEqual([]);
    });

    it('writes in the note the window was opened in, and names it when another note is open by then', async () => {
        const { asked, other } = await run('# T\n\n## Pending', ['https://a.example'], true);
        expect(asked).toContain('- https://a.example');
        expect(other).toBe(OTHER);
        expect(mockNotices).toEqual(['Written in asked']);
    });
});
