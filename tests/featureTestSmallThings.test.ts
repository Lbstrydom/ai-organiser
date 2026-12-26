// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { getCurrentNoteFolder } from '../src/commands/canvasCommands';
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
        try { render.call({ previewEl: preview }, 'graph TD; a-->b'); } catch { /* only the line matters; the rest needs the app */ }
        expect(pane.querySelector('.ai-organiser-mermaid-preview-label')).toBeNull();
    });
});
