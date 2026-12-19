import { Notice, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { actionName } from '../core/actionRegistry';
import { isInsideOrEqual, normalisePath } from '../core/protectedPaths';
import { noteFilingOn } from '../services/filing/filingGate';
import { FileNoteModal } from '../ui/modals/FileNoteModal';

/** The inbox folders: where the page offers filing and where the note button shows. */
export function inInboxFolder(plugin: AIOrganiserPlugin, path: string): boolean {
    return plugin.settings.sweepInboxFolders.map(normalisePath).filter(Boolean).some((f) => isInsideOrEqual(normalisePath(path), f));
}

/** Open the filing window for one note (the note button, the page and the command all come here). */
export function openFileNote(plugin: AIOrganiserPlugin, path: string, next?: () => void): void {
    if (!noteFilingOn(plugin.settings)) return;
    new FileNoteModal(plugin.app, plugin, path, next ? { next } : {}).open();
}

/** Registered only while filing is on at load (a load-time snapshot, like every feature): off adds nothing to the palette. */
export function registerFilingCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'file-note',
        name: actionName(plugin.t, 'file-note'),
        icon: 'folder-input',
        checkCallback: (checking) => {
            const file = plugin.app.workspace.getActiveFile();
            if (!(file instanceof TFile) || file.extension !== 'md' || !noteFilingOn(plugin.settings)) return false;
            if (checking) return true;
            if (!inInboxFolder(plugin, file.path)) { new Notice(plugin.t.filing.notInInbox, 6000); return true; }
            openFileNote(plugin, file.path);
            return true;
        },
    });
}
