/**
 * Context Menu Handler
 * Centralized right-click context menu registration for all plugin items.
 * Contributes the editor's right-click items to the one AI Organiser section
 * (src/ui/pluginMenu.ts): selection items (Highlight, Ask AI, Translate, Keep for later) and
 * cursor items (Digitise on an image line, Edit diagram in a mermaid fence, Quick peek on a source).
 */

import { actionIcon } from '../core/actionRegistry';
import { JOB_ICONS } from '../core/jobIcons';
import { type App, Editor, MarkdownView, TFile } from 'obsidian';
import { addMenuProvider, type MenuContribution } from './pluginMenu';
import type AIOrganiserPlugin from '../main';
import { HighlightColorModal, NO_HIGHLIGHT } from '../ui/modals/HighlightColorModal';
import { holdSelection, stripExistingHighlight } from '../commands/highlightCommands';
import { translateSelectionFromMenu } from '../commands/translateCommands';
import { openChatWithSelection } from '../commands/chatCommands';
import { keepForLater } from '../commands/integrationCommands';
import { quickPeekFromSelection } from '../commands/quickPeekCommands';
import { digitiseClickedImage, linesEmbedding } from '../commands/digitisationCommands';
import { cursorInsideMermaidFence } from '../utils/mermaidUtils';
import { detectEmbeddedContent, getQuickPeekSources } from '../utils/embeddedContentDetector';
import { isFeatureEnabled } from '../services/featureService';

/** Image extensions for embed detection (without dots) */
const IMAGE_EXTS = new Set(['png','jpg','jpeg','gif','webp','bmp','svg','heic','heif','tiff','tif','avif']);

/** Check if a line contains an image embed (![[file.ext]] or ![](file.ext)) */
export function lineHasImageEmbed(line: string): boolean {
    // Wiki-link: ![[anything.ext]]
    const wiki = /!\[\[(.+?)\]\]/.exec(line);
    if (wiki) {
        const ext = wiki[1].split('.').pop()?.toLowerCase();
        if (ext && IMAGE_EXTS.has(ext)) return true;
    }
    // Markdown: ![...](path.ext)
    const md = /!\[.*?\]\(([^)]+)\)/.exec(line);
    if (md) {
        const ext = md[1].split('.').pop()?.toLowerCase();
        if (ext && IMAGE_EXTS.has(ext)) return true;
    }
    return false;
}

/**
 * Check if cursor line contains an image embed
 */
export function cursorOnImageEmbed(editor: Editor): boolean {
    const cursor = editor.getCursor();
    const line = editor.getLine(cursor.line);
    return lineHasImageEmbed(line);
}

// ── Editor contributions to the AI Organiser section ─────────────────────────

const runCommand = (plugin: AIOrganiserPlugin, id: string): void => {
    (plugin.app as App & { commands: { executeCommandById: (id: string) => void } }).commands.executeCommandById(`ai-organiser:${id}`);
};

/** Quick peek: the sources inside the selection, or on the cursor line when nothing is selected. */
function quickPeekContribution(plugin: AIOrganiserPlugin, editor: Editor, file: TFile | null, hasSelection: boolean): MenuContribution[] {
    if (!isFeatureEnabled(plugin.settings, 'quick-peek')) return [];
    // editor lines are 0-based; detected lineNumbers are 1-based → add 1
    const from = editor.getCursor('from').line + 1;
    const to = editor.getCursor('to').line + 1;
    const cursorLine = editor.getCursor().line + 1;
    const [first, last] = hasSelection ? [from, to] : [cursorLine, cursorLine];
    // Only the lines in question are searched: a right-click in a very long note opens at once
    const lines = Array.from({ length: last - first + 1 }, (_, i) => editor.getLine(first - 1 + i)).join('\n');
    const sources = getQuickPeekSources(detectEmbeddedContent(plugin.app, lines, file ?? undefined)).map((src) => ({ ...src, lineNumber: src.lineNumber + first - 1 }));
    if (sources.length === 0) return [];
    return [{ id: 'quick-peek', title: plugin.t.contextMenu.quickPeek, icon: actionIcon('quick-peek'), run: () => quickPeekFromSelection(plugin, editor, sources) }];
}

/**
 * Everything the editor right-click offers, as contributions. All of it is specific to the
 * selection or the cursor. It only offers: which of it are rows, and where, is decided in `noteKind.ts` and `planTop`.
 * Each item gates inline by its owning feature (Gemini-G2).
 */
export function editorContributions(plugin: AIOrganiserPlugin, editor: Editor, file: TFile | null): MenuContribution[] {
    const out: MenuContribution[] = [];
    const selection = editor.getSelection();
    const hasSelection = !!selection && selection.trim().length > 0;
    const t = plugin.t;
    if (hasSelection) {
        if (isFeatureEnabled(plugin.settings, 'smart-note')) {
            const held = holdSelection(plugin, editor);
            out.push({ id: 'highlight-selection', title: t.commands.highlightSelection || 'Highlight', icon: 'highlighter', run: () => { new HighlightColorModal(plugin.app, plugin.t, held).open(); } });
            if (selection.length <= 5000) {
                if (stripExistingHighlight(selection) !== selection) {
                    out.push({ id: 'remove-highlight', title: t.commands.removeHighlight || 'Remove highlight', icon: 'eraser', run: () => held(NO_HIGHLIGHT) });
                }
            }
        }
        out.push({ id: 'ask-ai-selection', title: t.contextMenu.askAI || 'Ask AI', icon: JOB_ICONS.chat, run: () => { openChatWithSelection(plugin, editor); } });
        if (isFeatureEnabled(plugin.settings, 'translate')) {
            out.push({ id: 'translate-selection', title: t.contextMenu.translate || 'Translate', icon: 'languages', run: () => { translateSelectionFromMenu(plugin, editor); } });
        }
        if (isFeatureEnabled(plugin.settings, 'smart-note')) {
            out.push({ id: 'add-to-pending-integration', title: t.contextMenu.addToPending, icon: actionIcon('add-to-pending-integration'), run: () => keepForLater(plugin, { file, editor }) });
        }
    }
    if (cursorOnImageEmbed(editor) && isFeatureEnabled(plugin.settings, 'digitisation')) {
        out.push({ id: 'digitise-image', title: t.contextMenu.digitise || 'AI: digitise', icon: actionIcon('digitise-image'), run: () => runCommand(plugin, 'digitise-image') });
    }
    if (cursorInsideMermaidFence(editor, editor.getCursor().line) && isFeatureEnabled(plugin.settings, 'mermaid-chat')) {
        out.push({ id: 'edit-mermaid-diagram', title: t.contextMenu.editDiagram || 'AI: edit diagram', icon: actionIcon('edit-mermaid-diagram'), run: () => runCommand(plugin, 'edit-mermaid-diagram') });
    }
    out.push(...quickPeekContribution(plugin, editor, file, hasSelection));
    return out;
}

/**
 * A picture right-clicked inside a note. Obsidian reports that as a click on the image FILE before it reports the editor, and the
 * section is rendered for the first report, so Digitise is offered here as well. Only for a picture in the note being edited: the
 * result is inserted there, which Reading view and a click in the file list do not allow.
 */
export function imageContributions(plugin: AIOrganiserPlugin, image: TFile): MenuContribution[] {
    if (!IMAGE_EXTS.has(image.extension.toLowerCase()) || !isFeatureEnabled(plugin.settings, 'digitisation')) return [];
    const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
    if (view?.getMode() !== 'source' || linesEmbedding(plugin, view, image).length === 0) return [];
    return [{ id: 'digitise-image', title: plugin.t.contextMenu.digitise || 'AI: digitise', icon: actionIcon('digitise-image'), run: () => digitiseClickedImage(plugin, view, image) }];
}

/**
 * Register the editor's contributions. Unconditional (cross-cutting); each item gates by its
 * feature. The menu itself is rendered once by src/ui/pluginMenu.ts.
 */
export function registerContextMenu(plugin: AIOrganiserPlugin): void {
    addMenuProvider(plugin, (target) => {
        if (target.kind === 'editor') return editorContributions(plugin, target.editor, target.file);
        return target.kind === 'file' && target.link ? imageContributions(plugin, target.file) : [];
    });
}
