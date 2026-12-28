import { actionIcon, actionName } from '../core/actionRegistry';
import { Notice, type TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { ExportModal } from '../ui/modals/ExportModal';

/** The export window with this note chosen. */
export function openExport(plugin: AIOrganiserPlugin, file: TFile): void {
    new ExportModal(plugin.app, plugin, [file]).open();
}

export function registerExportCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'export-note',
        name: actionName(plugin.t, 'export-note'),
        icon: actionIcon('export-note'),
        callback: () => {
            const activeFile = plugin.app.workspace.getActiveFile();
            const initialNotes = activeFile ? [activeFile] : [];

            if (initialNotes.length === 0) {
                new Notice(plugin.t.messages.openNoteFirst || 'Please open a note first');
            }

            const modal = new ExportModal(plugin.app, plugin, initialNotes);
            modal.open();
        },
    });
}
