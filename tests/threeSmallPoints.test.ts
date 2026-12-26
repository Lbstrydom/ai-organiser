// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
vi.mock('obsidian', async (original) => ({ ...(await import('./helpers/domObsidian')).domObsidian(await original<object>()) }));
import { readMinutesAnswer } from '../src/services/minutesService';
import { FolderScopePickerModal } from '../src/ui/modals/FolderScopePickerModal';
import { RelatedNotesView } from '../src/ui/views/RelatedNotesView';
import { mockNotices, clearMockNotices } from './mocks/obsidian';
import { en } from '../src/i18n/en';
import { installObsidianDomShims } from './helpers/obsidianDom';

installObsidianDomShims();

describe('three small points', () => {
    it('a minutes answer that is not JSON gives the code that has guidance, not the raw error', () => {
        expect(() => readMinutesAnswer('Sorry, I cannot help with that.')).toThrow(/^minutes-answer-unreadable$/);
        expect(() => readMinutesAnswer('{"broken": ')).toThrow(/^minutes-answer-unreadable$/);
    });

    it('a board folder that cannot be made says so and what to do, and the window stays', async () => {
        clearMockNotices();
        const chosen = vi.fn();
        const fail = () => Promise.reject(new Error('EPERM'));
        const app = { vault: { getAllLoadedFiles: () => [], getAllFolders: () => [], getRoot: () => ({ path: '/', children: [] }), getAbstractFileByPath: () => null, createFolder: fail, adapter: { exists: () => Promise.resolve(false), mkdir: fail } } };
        const picker = new FolderScopePickerModal(app as never, { t: en, settings: {} } as never, { defaultFolder: 'AI-Organiser/Canvas', allowNewFolder: true, allowSkip: false, confirmButtonText: 'Save', onSelect: chosen });
        picker.onOpen();
        const save = Array.from(picker.contentEl.querySelectorAll('button')).find((b) => b.textContent === 'Save')!;
        save.click();
        await vi.waitFor(() => expect(mockNotices.length).toBe(1));
        expect(String(mockNotices[0])).not.toContain('EPERM');
        expect(chosen).not.toHaveBeenCalled();
        expect(save.disabled).toBe(false);
    });

    it('the sidebar does not ask to open a note while one is open', () => {
        const render = (RelatedNotesView.prototype as unknown as { renderEmptyState(this: unknown, m?: string): void }).renderEmptyState;
        const view = { resultContainer: document.createElement('div'), plugin: { t: en } };
        render.call(view, en.messages.relatedKeptOut);
        expect(view.resultContainer.textContent).toBe(en.messages.relatedKeptOut);
    });
});
