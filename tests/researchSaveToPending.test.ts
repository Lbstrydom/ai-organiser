import { describe, it, expect } from 'vitest';
import { ResearchModeHandler } from '../src/ui/chat/ResearchModeHandler';
import { holdNote } from '../src/services/noteEdit/applyNoteEdit';
import { getTodayDate } from '../src/utils/noteStructure';
import { mockNotices, clearMockNotices } from './mocks/obsidian';
import { en } from '../src/i18n/en';
import { oneTab } from './helpers/oneTab';

type Harness = {
    selectedUrls: string[];
    actionSaveToPending(ctx: unknown, cb: unknown): Promise<void>;
};
const OTHER = '# Other\n';

async function run(doc: string, urls: string[], turned = false) {
    clearMockNotices();
    const d = oneTab(doc, OTHER, async () => ({}));
    const handler = Object.create(ResearchModeHandler.prototype) as Harness;
    handler.selectedUrls = urls;
    const into = holdNote(d.plugin.app, d.view);
    if (turned) d.turn();
    await handler.actionSaveToPending({ plugin: d.plugin, fullPlugin: d.plugin }, { getNote: () => into });
    return { asked: d.disk.get('asked.md')!, other: d.disk.get('other.md') };
}
const entry = (url: string) => `### Source: ${new URL(url).hostname} (${getTodayDate()})\n> From: ${url}`;

describe('ResearchModeHandler.actionSaveToPending', () => {
    it('keeps the addresses for later in their order, and reports it', async () => {
        const { asked } = await run('# T\n', ['https://a.example', 'https://b.example']);
        expect(asked).toBe(`# T\n\n---\n\n## Kept for later\n\n${entry('https://a.example')}\n\n${entry('https://b.example')}\n`);
        expect(mockNotices).toHaveLength(1);
    });
    it('uses the section of an older note under its old name', async () => {
        const doc = '# T\n\n## Pending Integration\n\nkeep\n';
        const { asked } = await run(doc, ['https://a.example']);
        expect(asked).toBe(`${doc}\n${entry('https://a.example')}\n`);
    });
    it('leaves a heading "## Pending" of the person alone', async () => {
        const doc = '# T\n\n## Pending\n\nAsk about the date.\n';
        expect((await run(doc, ['https://a.example'])).asked.startsWith(doc)).toBe(true);
    });
    it('writes nothing when there is nothing new, and says that they are kept already', async () => {
        const doc = `# T\n\n## Kept for later\n\n${entry('https://a.example')}\n`;
        for (const urls of [[], ['https://a.example']]) {
            expect((await run(doc, urls)).asked).toBe(doc);
            expect(mockNotices).toEqual(urls.length ? [en.modals.unifiedChat.alreadyKept] : []);
        }
    });
    it('writes in the note the window was opened in, and names it when another note is open by then', async () => {
        const { asked, other } = await run('# T\n', ['https://a.example'], true);
        expect(asked).toContain('> From: https://a.example');
        expect(other).toBe(OTHER);
        expect(mockNotices).toEqual(['Written in asked']);
    });
});
