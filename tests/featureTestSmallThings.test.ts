// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { installObsidianDomShims } from './helpers/obsidianDom';

vi.mock('obsidian', async (original) => ({ ...(await import('./helpers/domObsidian')).domObsidian(await original<object>()), MarkdownRenderer: { render: () => Promise.resolve() } }));
vi.mock('../src/services/tts/narrationVoice', () => ({ resolveNarrationVoice: () => Promise.resolve({ ok: false, error: 'no voice' }) }));
installObsidianDomShims();
import { getCurrentNoteFolder } from '../src/commands/canvasCommands';
import { AudioNarrationSettingsSection } from '../src/ui/settings/AudioNarrationSettingsSection';
import { RelatedNotesView } from '../src/ui/views/RelatedNotesView';
import { FolderScopePickerModal } from '../src/ui/modals/FolderScopePickerModal';
import { MermaidChatModal } from '../src/ui/modals/MermaidChatModal';

describe('small things the feature test found', () => {
    it('a note at the vault root starts the board in the plugin folder, which can be chosen', () => {
        const plugin = { app: { workspace: { getActiveFile: () => ({ parent: { path: '/' } }) } }, settings: { pluginFolder: 'AI-Organiser', outputRootFolder: '', canvasOutputFolder: 'Canvas' } };
        expect(getCurrentNoteFolder(plugin as never)).toBe('AI-Organiser/Canvas');
    });

    it('a drawn diagram takes the "no diagram" line away', () => {
        const pane = document.createElement('div');
        const label = pane.appendChild(document.createElement('div'));
        label.className = 'ai-organiser-mermaid-preview-label';
        const preview = pane.appendChild(document.createElement('div'));
        const render = (MermaidChatModal.prototype as unknown as { renderPreview(this: unknown, code: string): void }).renderPreview;
        render.call({ previewEl: preview, historyIndex: 0, showSyntaxCheck: async () => {}, plugin: { t: { modals: { mermaidChat: { rawCodeToggle: 'Code' } } } } }, 'graph TD; a-->b');
        expect(pane.querySelector('.ai-organiser-mermaid-preview-label')).toBeNull();
        expect(preview.querySelector('.ai-organiser-mermaid-render')).not.toBeNull();
    });
});

describe('found when the fixes were tried', () => {
    it('a kept-out note says why in the sidebar, also while it shows one folder', () => {
        const render = (RelatedNotesView.prototype as unknown as { renderResults(this: unknown): void }).renderResults;
        const said: string[] = [];
        const view = {
            resultContainer: document.createElement('div'), hidePreviewPopup: () => {},
            state: { results: [], folderScope: 'Kept', currentFilePath: 'Kept/a.md' },
            plugin: { settings: { pluginFolder: 'AI-Organiser', indexExcludedFolders: ['Kept'] }, t: { messages: { relatedKeptOut: 'kept out' } } },
            renderEmptyState: (m: string) => { said.push(m); }, renderScopedEmptyState: () => { said.push('scoped'); },
        };
        view.resultContainer.empty = () => {};
        render.call(view);
        expect(said).toEqual(['kept out']);
    });

    it('the voice test writes its answer beside the button too', async () => {
        const run = (AudioNarrationSettingsSection.prototype as unknown as { runVoiceTest(this: unknown, btn: unknown, row: unknown): Promise<void> }).runVoiceTest;
        const shown: string[] = [];
        await run.call({ plugin: { t: { settings: { audioNarration: {} } } } }, { setDisabled: () => {} }, { setDesc: (d: string) => { shown.push(d); } });
        expect(shown).toEqual(['no voice']);
    });

    it('a board folder that does not exist yet can be saved to, and is made then', async () => {
        const made: string[] = [];
        const chosen: string[] = [];
        const app = { vault: {
            getAllLoadedFiles: () => [], getAllFolders: () => [], getRoot: () => ({ path: '/', children: [] }),
            getAbstractFileByPath: () => null, createFolder: (p: string) => { made.push(p); return Promise.resolve(); },
            adapter: { exists: () => Promise.resolve(false), mkdir: (p: string) => { made.push(p); return Promise.resolve(); } },
        } };
        const picker = new FolderScopePickerModal(app as never, { t: { modals: {} }, settings: {} } as never, { defaultFolder: 'AI-Organiser/Canvas', allowNewFolder: true, allowSkip: false, confirmButtonText: 'Save', onSelect: (f) => { chosen.push(f ?? ''); } });
        picker.onOpen();
        const save = Array.from(picker.contentEl.querySelectorAll('button')).find((b) => b.textContent === 'Save')!;
        expect(save.disabled).toBe(false);
        save.click();
        save.click();
        await vi.waitFor(() => expect(chosen).toEqual(['AI-Organiser/Canvas']));
        expect(made).toContain('AI-Organiser/Canvas');
    });
});
