import { JOB_ICONS } from '../core/jobIcons';
import { actionName } from '../core/actionRegistry';
/**
 * Research Commands
 *
 * Registers the research-web command that opens the unified chat modal
 * in research mode.
 */

import type AIOrganiserPlugin from '../main';
import { UnifiedChatModal } from '../ui/modals/UnifiedChatModal';

export function registerResearchCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'research-web',
        name: actionName(plugin.t, 'research-web'),
        icon: JOB_ICONS.research,
        callback: () => {
            const activeEditor = plugin.app.workspace.activeEditor?.editor;
            const activeFile = plugin.app.workspace.getActiveFile();
            const content = activeEditor?.getValue() || undefined;
            const selection = activeEditor?.getSelection() || undefined;

            const modal = new UnifiedChatModal(plugin.app, plugin as unknown as import('../ui/chat/ChatModeHandler').ChatPluginContext, {
                noteContent: content,
                noteTitle: activeFile?.basename,
                editorSelection: selection,
                initialMode: 'research',
                // Research was chosen: no list of earlier chats in front of it
                startNew: true,
            });
            modal.open();
        },
    });
}
