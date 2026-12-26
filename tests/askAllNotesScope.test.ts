// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { VaultModeHandler } from '../src/ui/chat/VaultModeHandler';
import { RAGService } from '../src/services/ragService';
import { en } from '../src/i18n/en';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { installObsidianDomShims } from './helpers/obsidianDom';

vi.mock('obsidian', async (orig) => (await import('./helpers/domObsidian')).domObsidian(await orig() as object));
installObsidianDomShims();

const picked: { folder: string | null } = { folder: null };
vi.mock('../src/ui/modals/FolderScopePickerModal', () => ({
    FolderScopePickerModal: class {
        constructor(_app: unknown, _plugin: unknown, private readonly options: { onSelect(folder: string | null): void }) {}
        open(): void { this.options.onSelect(picked.folder); }
    },
}));

const asked: Array<string | undefined> = [];
function open(found = 5) {
    asked.length = 0;
    vi.spyOn(RAGService.prototype, 'retrieveContext').mockImplementation(async (_q, _f, options) => {
        asked.push(options?.folderScope ?? undefined);
        return { totalChunks: options?.folderScope ? found : 5, sources: ['a.md'], formattedContext: 'words', items: [] } as never;
    });
    const plugin = { t: en, settings: structuredClone(DEFAULT_SETTINGS), vectorStore: { getMetadata: async () => ({ totalDocuments: 9 }) }, embeddingService: {}, visualRetrieval: null };
    const ctx = { plugin, fullPlugin: { ...plugin, vectorStoreService: null }, app: {}, options: { noteFile: { parent: { path: '0 Inbox/Test' } } }, vaultDocCount: 9, vaultIndexVersion: '1', hasEmbeddingService: true, semanticSearchEnabled: true };
    const handler = new VaultModeHandler();
    const panel = document.createElement('div');
    document.body.appendChild(panel);
    handler.renderContextPanel(panel, ctx as never);
    const choose = (folder: string | null) => { picked.folder = folder; panel.querySelector<HTMLButtonElement>('.ai-organiser-chat-scope-btn')!.click(); };
    const button = () => Array.from(panel.querySelectorAll('button')).find((b) => b.textContent === en.modals.unifiedChat.searchEntireVaultButton);
    return { handler, panel, ctx, choose, button, ask: () => handler.buildPrompt('which?', '', ctx as never) };
}
afterEach(() => { vi.restoreAllMocks(); document.body.textContent = ''; });

describe('Ask all my notes', () => {
    it('starts on the entire vault, whatever note is open', async () => {
        const { ask, panel } = open();
        await ask();
        expect(asked).toEqual([undefined]);
        expect(panel.textContent).toContain(en.modals.unifiedChat.scopeEntireVault);
    });

    it('keeps a chosen folder, also when the panel is drawn again', async () => {
        const { ask, handler, panel, ctx, choose } = open();
        choose('Projects');
        panel.textContent = '';
        handler.renderContextPanel(panel, ctx as never);
        await ask();
        expect(asked).toEqual(['Projects']);
    });

    it('offers the entire vault when a chosen folder gives little', async () => {
        const { ask, choose, button } = open(1);
        choose('Projects');
        const result = await ask();
        expect(result.systemNotice).toBe(en.modals.unifiedChat.littleInFolder.replace('{folder}', 'Projects'));
        button()!.click();
        await ask();
        expect(asked).toEqual(['Projects', undefined]);
        expect(button()).toBeUndefined();
    });

    it('offers nothing when the folder gives enough', async () => {
        const { ask, choose, button } = open(5);
        choose('Projects');
        expect((await ask()).systemNotice).toBeUndefined();
        expect(button()).toBeUndefined();
    });
});
