/** What was chosen opens: research is not asked about again, and earlier chats stay one press away. */
import { describe, expect, it, vi } from 'vitest';

const opened: Record<string, unknown>[] = [];
vi.mock('obsidian', async () => await import('./mocks/obsidian'));
vi.mock('../src/ui/modals/UnifiedChatModal', async (original) => ({
    ...await original<typeof import('../src/ui/modals/UnifiedChatModal')>(),
    UnifiedChatModal: class {
        constructor(_app: unknown, _plugin: unknown, options: Record<string, unknown>) { opened.push(options); }
        open(): void { }
    },
}));

import { registerResearchCommands } from '../src/commands/researchCommands';
import { earlierChatsOptions } from '../src/ui/modals/UnifiedChatModal';
import { en } from '../src/i18n/en';

describe('straight to what you chose', () => {
    it('opens research without the list of earlier chats', () => {
        let run = () => { };
        const plugin = {
            t: en,
            app: { workspace: { activeEditor: undefined, getActiveFile: () => null } },
            addCommand: (command: { callback: () => void }) => { run = command.callback; },
        };
        registerResearchCommands(plugin as unknown as Parameters<typeof registerResearchCommands>[0]);
        run();
        expect(opened).toMatchObject([{ initialMode: 'research', startNew: true }]);
    });

    it('asks for the list with nothing that would skip it, keeping the note and the kind of talk', () => {
        expect(earlierChatsOptions({ initialMode: 'research', startNew: true, only: true, noteTitle: 'N' }))
            .toEqual({ initialMode: 'research', startNew: false, only: false, noteTitle: 'N' });
        expect(earlierChatsOptions({ initialMode: 'presentation' }).initialMode).toBeUndefined();
    });
});
