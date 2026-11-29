/**
 * "Insert related notes" searches asynchronously, so it commits through the write seam
 * against the note and cursor captured when the command started.
 */

import { createTFile, MarkdownView } from './mocks/obsidian';

const search = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('../src/services/ragService', () => ({
    RAGService: class { getRelatedNotes = search.run; },
}));
vi.mock('../src/services/featureService', () => ({ isFeatureEnabled: () => true }));

import { registerInsertRelatedNotesCommand } from '../src/commands/chatCommands';

describe('insert-related-notes', () => {
    it('inserts a standalone block at the captured cursor, even if the cursor moved during the search', async () => {
        let content = 'Intro line\nSecond line';
        let cursor = 'Intro line'.length;
        const file = createTFile('a.md');
        const view = new MarkdownView();
        const editor = {
            getValue: () => content,
            getCursor: () => ({ line: 0, ch: cursor }),
            posToOffset: (p: { ch: number }) => p.ch,
            offsetToPos: (o: number) => o,
            getSelection: () => '',
            somethingSelected: () => false,
            replaceRange: (text: string, from: number, to: number = from) => {
                content = content.slice(0, from) + text + content.slice(to);
            },
        };
        Object.assign(view, { file, editor });
        search.run.mockImplementation(async () => {
            cursor = 0; // the user moves while the search runs
            return [{ document: { filePath: 'b.md', metadata: { title: 'B' } } }];
        });

        let command: { editorCallback: (e: unknown, v: unknown) => Promise<void> } | undefined;
        const plugin: any = {
            addCommand: (c: any) => { command = c; },
            vectorStore: {},
            embeddingService: {},
            settings: { autoEnsureNoteStructure: false, relatedNotesCount: 5 },
            app: {
                vault: { getAbstractFileByPath: () => file },
                workspace: { getLeavesOfType: () => [{ view }] },
            },
            t: { commands: {}, messages: { insertedRelatedNotes: '{count}', findingRelatedNotesDetailed: 'finding' } },
        };
        registerInsertRelatedNotesCommand(plugin);
        await command!.editorCallback(editor, view);

        expect(content).toBe('Intro line\n\n---\n\n## Related Notes\n\n- [[b.md|B]] (related)\n\nSecond line');
    });
});
