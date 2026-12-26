// @vitest-environment happy-dom
/** The window behind "Earlier chats" says so, shows the recent ones and puts the keyboard on the first. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import { ChatResumePickerModal } from '../src/ui/modals/ChatResumePickerModal';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { en } from '../src/i18n/en';

installObsidianDomShims();

const chat = (title: string) => ({ title, filePath: `Chats/${title}.md`, mode: 'free', messageCount: 2, updatedAt: new Date(0).toISOString() });

describe('earlier chats', () => {
    it('are shown, not folded away', async () => {
        vi.useFakeTimers();
        const modal = new ChatResumePickerModal(
            {} as never, { listRecent: async () => [chat('One'), chat('Two')] } as never,
            { listProjects: async () => [{ id: 'p', name: 'A project' }], countConversations: async () => 1 } as never,
            {} as never, en.modals.unifiedChat, false, true,
        );
        Object.assign(modal, { contentEl: document.createElement('div'), titleEl: document.createElement('div') });
        document.body.append(modal.contentEl);

        await modal.onOpen();
        vi.runAllTimers();
        vi.useRealTimers();
        expect(modal.titleEl.textContent).toBe(en.modals.unifiedChat.earlierChats);
        const section = (document.activeElement as HTMLElement).closest('details')!;
        expect(section.open).toBe(true);
        expect(document.activeElement!.textContent).toContain('One');
    });
});
