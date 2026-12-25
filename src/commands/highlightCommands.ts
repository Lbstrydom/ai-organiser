/**
 * Highlight Commands
 * Commands for highlighting selected text with colors
 */

import { Editor, MarkdownView, MarkdownFileInfo, Notice } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { HighlightColorModal, HighlightColor, HIGHLIGHT_COLORS, NO_HIGHLIGHT } from '../ui/modals/HighlightColorModal';
import { viewOfEditor } from '../services/noteEdit/applyNoteEdit';
import { guardActiveNote } from '../utils/protectedGuard';

export function registerHighlightCommands(plugin: AIOrganiserPlugin): void {
    // Command: Highlight selection with color picker
    plugin.addCommand({
        id: 'highlight-selection',
        name: plugin.t.commands.highlightSelection || 'Highlight selection',
        icon: 'highlighter',
        editorCallback: (editor: Editor, _ctx: MarkdownView | MarkdownFileInfo) => {
            const selection = editor.getSelection();

            if (!selection || selection.trim().length === 0) {
                new Notice(plugin.t.messages.noSelection || 'Please select text to highlight');
                return;
            }

            new HighlightColorModal(plugin.app, plugin.t, holdSelection(plugin, editor)).open();
        }
    });

    // Quick highlight commands for each color (optional hotkey assignment)
    for (const color of HIGHLIGHT_COLORS) {
        plugin.addCommand({
            id: `highlight-${color.id}`,
            name: `${plugin.t.commands.highlightWith || 'Highlight with'} ${color.name}`,
            icon: 'highlighter',
            editorCallback: (editor: Editor, _ctx: MarkdownView | MarkdownFileInfo) => {
                const selection = editor.getSelection();

                if (!selection || selection.trim().length === 0) {
                    new Notice(plugin.t.messages.noSelection || 'Please select text to highlight');
                    return;
                }

                holdSelection(plugin, editor)(color);
            }
        });
    }

    // Command: Remove highlight from selection
    plugin.addCommand({
        id: 'remove-highlight',
        name: plugin.t.commands.removeHighlight || 'Remove highlight',
        icon: 'eraser',
        editorCallback: (editor: Editor, _ctx: MarkdownView | MarkdownFileInfo) => {
            const selection = editor.getSelection();

            if (!selection || selection.trim().length === 0) {
                new Notice(plugin.t.messages.noSelection || 'Please select text to remove highlight');
                return;
            }

            holdSelection(plugin, editor)(NO_HIGHLIGHT);
        }
    });

    // Context menu registration moved to src/ui/contextMenu.ts
}

/**
 * The selected text of one note. The colour window waits for a click, and a tab keeps its editor when another note is opened in it: the
 * selection is only replaced while it is still that text in that note, so nothing else is written over.
 */
export function holdSelection(plugin: AIOrganiserPlugin, editor: Editor): (color: HighlightColor) => void {
    const selection = editor.getSelection();
    const file = viewOfEditor(plugin.app, editor)?.file;
    // The place too: the same words can stand in the note twice
    const place = (): string => JSON.stringify([editor.getCursor('from'), editor.getCursor('to')]);
    const held = place();
    return (color) => {
        if (editor.getSelection() !== selection || place() !== held || viewOfEditor(plugin.app, editor)?.file !== file) {
            new Notice(plugin.t.messages.highlightTextChanged);
            return;
        }
        const plain = stripExistingHighlight(selection);
        if (!guardActiveNote(editor)) return;
        // A mark tag shows in both editing and reading
        editor.replaceSelection(color.id === 'clear' ? plain : `<mark class="ao-highlight ao-highlight-${color.id}">${plain}</mark>`);
    };
}

/**
 * Strip existing highlight markup from text
 */
export function stripExistingHighlight(text: string): string {
    // Remove our custom mark tags
    let cleaned = text.replace(/<mark[^>]*class="ao-highlight[^"]*"[^>]*>([\s\S]*?)<\/mark>/gi, '$1');

    // Also remove generic mark tags
    cleaned = cleaned.replace(/<mark[^>]*>([\s\S]*?)<\/mark>/gi, '$1');

    // Remove Obsidian's native highlight syntax ==text==
    cleaned = cleaned.replace(/==([\s\S]*?)==/g, '$1');

    return cleaned;
}
