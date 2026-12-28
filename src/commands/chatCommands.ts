/**
 * Chat Commands
 * Single unified chat command + related notes insertion
 */

import { toModelText } from '../utils/excalidrawContent';
import { actionIcon, actionName } from '../core/actionRegistry';
import { Editor, Notice, TFile } from 'obsidian';
import AIOrganiserPlugin from '../main';
import { RAGService } from '../services/ragService';
import { applyNoteEdit, captureSnapshotFromEditor } from '../services/noteEdit/applyNoteEdit';
import { NoteMutation } from '../services/noteEdit/noteMutation';
import { isEmptyNote } from '../ui/menuPorts';
import { UnifiedChatModal } from '../ui/modals/UnifiedChatModal';
import { isStorylineNote } from '../services/chat/storylineNote';
import { getActivePresentationTarget } from '../ui/chat/presentation/presentationCommandRegistry';
import { SlidePickerModal, parseSlideEntries } from '../ui/modals/SlidePickerModal';
import { isFeatureEnabled } from '../services/featureService';

function notify(message: string, duration?: number): Notice {
    return new Notice(message, duration);
}

/**
 * Open UnifiedChatModal with the current editor selection locked.
 * Called from the right-click context menu.
 */
export function openChatWithSelection(plugin: AIOrganiserPlugin, editor: Editor): void {
    const activeFile = plugin.app.workspace.getActiveFile();
    const content = editor.getValue() || undefined;
    const selection = editor.getSelection() || undefined;

    const modal = new UnifiedChatModal(plugin.app, plugin, {
        noteContent: content,
        noteTitle: activeFile?.basename,
        editorSelection: selection,
    });
    modal.open();
}

/**
 * Open UnifiedChatModal with whatever context is available from the active
 * editor, auto-selecting the best mode. Shared by the `chat-with-ai` command
 * and the dedicated Chat ribbon icon (R5 menu audit 2026-04-21).
 */
export function openAIChat(plugin: AIOrganiserPlugin, aboutNote = false): void {
    const activeEditor = plugin.app.workspace.activeEditor?.editor;
    const activeFile = plugin.app.workspace.getActiveFile();
    const content = activeEditor?.getValue() || undefined;
    const selection = activeEditor?.getSelection() || undefined;
    // The menu calls a note with only properties or a title empty, and does not promise a talk about it
    const hasText = !!content?.trim() && !!activeFile && !isEmptyNote(activeFile, plugin.app.metadataCache.getFileCache(activeFile));

    const modal = new UnifiedChatModal(plugin.app, plugin, {
        noteContent: content,
        noteTitle: activeFile?.basename,
        editorSelection: selection,
        // Without a mode the window picks the best one, which may be the whole vault
        ...(aboutNote && hasText ? { initialMode: 'note' as const, startNew: true } : {}),
    });
    modal.open();
}

/** "Ask about this note" in the menu: a new talk about the open note. The command and the icon still offer the earlier ones. */
export const askAboutOpenNote = (plugin: AIOrganiserPlugin): void => openAIChat(plugin, true);

/** Ask over the whole vault. Never another kind of talk in its place: the window says what is missing. */
export const askAllNotes = (plugin: AIOrganiserPlugin): void => {
    if (!isFeatureEnabled(plugin.settings, 'chat')) { new Notice(plugin.t.pluginMenu.window.notNow, 6000); return; }
    new UnifiedChatModal(plugin.app, plugin, { initialMode: 'vault', startNew: true, only: true }).open();
};

/** Ask about a file that is no note: a chat with that file attached. The open note is not taken along. */
export function askAboutFile(plugin: AIOrganiserPlugin, file: TFile): void {
    new UnifiedChatModal(plugin.app, plugin, { initialMode: 'free', attachFile: file }).open();
}

/**
 * Register chat commands. `chat-with-ai` is the ONLY core command here; the
 * presentation + related-notes commands are extracted into their own
 * feature-keyed register-fns (FT-9b) so they don't leak into the native palette
 * when `presentation` / `semantic-search` are disabled.
 */
export function registerChatCommands(plugin: AIOrganiserPlugin): void {
    // Unified chat command — auto-selects best mode based on context
    plugin.addCommand({
        id: 'chat-with-ai',
        name: actionName(plugin.t, 'chat-with-ai'),
        icon: actionIcon('chat-with-ai'),
        callback: () => openAIChat(plugin),
    });
}

/**
 * Presentation commands — EXTRACTED from registerChatCommands (FT-9b) so the
 * `presentation` feature owns its own register-fn and gates independently. The
 * plan's §4 modelled presentation as "no addCommand (chat mode only)", but live
 * code registers `presentation-chat` + `select-presentation-slide`; left inside
 * the core chat registrar they would still appear in the native palette when
 * `presentation` is off. Same mechanical extraction pattern as mermaid.
 */
export function registerPresentationCommands(plugin: AIOrganiserPlugin): void {
    // Presentation chat — opens UnifiedChatModal in presentation mode
    plugin.addCommand({
        id: 'presentation-chat',
        name: actionName(plugin.t, 'presentation-chat'),
        icon: actionIcon('presentation-chat'),
        callback: () => {
            const activeEditor = plugin.app.workspace.activeEditor?.editor;
            const activeFile = plugin.app.workspace.getActiveFile();
            const content = activeEditor?.getValue() || undefined;

            const modal = new UnifiedChatModal(plugin.app, plugin, {
                noteContent: content,
                noteTitle: activeFile?.basename,
                initialMode: 'presentation',
            });
            modal.open();
        }
    });

    // Slide-picker command — keyboard-reachable scope selection for the
    // presentation builder. Falls back to a notice when no deck is loaded
    // (audit Gemini-r7-G2).
    plugin.addCommand({
        // No default hotkey — Obsidian bot rule `obsidianmd/commands/no-default-hotkeys`.
        // Users can bind one in Settings → Hotkeys if they want fast access.
        id: 'select-presentation-slide',
        name: plugin.t.modals.unifiedChat.slideSelectorCommand,
        icon: 'list-tree',
        callback: () => {
            const handler = getActivePresentationTarget();
            const html = handler?.getDeckHtml();
            if (!handler || !html) {
                notify(plugin.t.modals.unifiedChat.slidePreviewEmpty);
                return;
            }
            const entries = parseSlideEntries(html);
            if (entries.length === 0) {
                notify(plugin.t.modals.unifiedChat.slidePreviewEmpty);
                return;
            }
            new SlidePickerModal(plugin.app, plugin, entries, (entry) => {
                handler.selectSlideFromCommand(entry.slideIndex);
            }).open();
        },
    });

    // B3 — rebuild a deck from a saved consultant storyline note, even after the
    // chat modal was closed (the in-memory gate is gone, but the .md persists).
    plugin.addCommand({
        id: 'build-presentation-from-storyline',
        name: actionName(plugin.t, 'build-presentation-from-storyline'),
        icon: actionIcon('build-presentation-from-storyline'),
        callback: () => { void handleBuildFromStoryline(plugin); },
    });
}

/** Contained handler for `build-presentation-from-storyline` — never rejects, so
 *  the sync command callback can `void` it (Obsidian doesn't observe the promise). */
async function handleBuildFromStoryline(plugin: AIOrganiserPlugin): Promise<void> {
    try {
        const file = plugin.app.workspace.getActiveFile();
        // Guard the extension too (Gemini gate): never read a large binary
        // (PDF/video) into a UTF-8 string — a storyline is always markdown.
        if (!(file instanceof TFile) || file.extension !== 'md') {
            notify(plugin.t.modals.unifiedChat.storylineNoteRequired);
            return;
        }
        const content = await plugin.app.vault.read(file);
        if (!isStorylineNote(content)) {
            notify(plugin.t.modals.unifiedChat.storylineNoteRequired);
            return;
        }
        new UnifiedChatModal(plugin.app, plugin, {
            initialMode: 'presentation',
            buildStorylineNotePath: file.path,
        }).open();
    } catch (e) {
        notify(plugin.t.modals.unifiedChat.buildFromStorylineFailed.replace('{error}', e instanceof Error ? e.message : String(e)));
    }
}

/**
 * Insert-related-notes — EXTRACTED from registerChatCommands (FT-9b) so the
 * `semantic-search` feature owns it and it gates out of the native palette when
 * semantic search is off (it requires the vector store regardless).
 */
export function registerInsertRelatedNotesCommand(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({ id: 'ask-all-notes', name: actionName(plugin.t, 'ask-all-notes'), icon: actionIcon('ask-all-notes'), callback: () => askAllNotes(plugin) });

    // Find and insert related notes
    plugin.addCommand({
        id: 'insert-related-notes',
        name: actionName(plugin.t, 'insert-related-notes'),
        icon: actionIcon('insert-related-notes'),
        editorCallback: async (editor, view) => {
            // FT-11 sweep: gate on the feature predicate (absorbs enableSemanticSearch).
            if (!plugin.vectorStore || !isFeatureEnabled(plugin.settings, 'semantic-search')) {
                notify(plugin.t.messages.semanticSearchNotEnabledDetailed);
                return;
            }

            const file = view.file;
            if (!file) return;

            // Captured before the search: the insert lands where the command was run.
            const snap = captureSnapshotFromEditor(plugin.app, editor);
            if (!snap) {
                notify(plugin.t.messages.openNote);
                return;
            }

            try {
                const content = snap.baseline;
                const ragService = new RAGService(
                    plugin.vectorStore,
                    plugin.settings,
                    plugin.embeddingService
                );

                const statusNotice = new Notice(plugin.t.messages.findingRelatedNotesDetailed, 0);
                const related = await ragService.getRelatedNotes(file, toModelText(content, file.path), plugin.settings.relatedNotesCount || 15)
                    .finally(() => statusNotice.hide());

                if (related.length === 0) {
                    new Notice(plugin.t.messages.noRelatedNotes);
                    return;
                }

                // Format related notes
                const relatedSection = [
                    '---\n',
                    '## Related Notes\n',
                    ...related.map(r =>
                        `- [[${r.document.filePath}|${r.document.metadata.title}]] (related)`
                    ),
                ].join('\n');

                const written = await applyNoteEdit(plugin, {
                    kind: 'composite',
                    filePath: snap.filePath,
                    baseline: snap.baseline,
                    recompute: new NoteMutation()
                        .insertBlockAtAnchor(snap.cursorAnchor, relatedSection)
                        .tidyHeadings()
                        .build(),
                }, { review: false });
                if (written.ok) {
                    new Notice(plugin.t.messages.insertedRelatedNotes.replace('{count}', String(related.length)));
                }
            } catch (error) {
                notify(plugin.t.messages.semanticSearchDisabled + ': ' + (error instanceof Error ? error.message : String(error)));
            }
        }
    });
}
