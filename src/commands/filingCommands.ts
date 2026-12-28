import { Notice, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { actionIcon, actionName } from '../core/actionRegistry';
import { inAnyFolder } from '../core/protectedPaths';
import { noteFilingOn } from '../services/filing/filingGate';
import { recoverAdds } from '../services/filing/addToNote';
import { addMenuProvider } from '../ui/pluginMenu';
import { FileNoteModal } from '../ui/modals/FileNoteModal';

/** The inbox folders: where the page offers filing and where the note button shows. */
export function inInboxFolder(plugin: AIOrganiserPlugin, path: string): boolean {
    return inAnyFolder(path, plugin.settings.sweepInboxFolders);
}

/** Open the filing window for one note (the note button, the page and the command all come here). */
export function openFileNote(plugin: AIOrganiserPlugin, path: string, next?: () => void): void {
    if (!noteFilingOn(plugin.settings)) return;
    new FileNoteModal(plugin.app, plugin, path, next ? { next } : {}).open();
}

/** Registered only while filing is on at load (a load-time snapshot, like every feature): off adds nothing to the palette. */
export function registerFilingCommands(plugin: AIOrganiserPlugin): void {
    plugin.app.workspace.onLayoutReady(() => { void recoverAdds(plugin); });
    plugin.addCommand({
        id: 'file-note',
        name: actionName(plugin.t, 'file-note'),
        icon: actionIcon('file-note'),
        checkCallback: (checking) => {
            const file = plugin.app.workspace.getActiveFile();
            if (!(file instanceof TFile) || file.extension !== 'md' || !noteFilingOn(plugin.settings)) return false;
            if (checking) return true;
            if (!inInboxFolder(plugin, file.path)) { new Notice(plugin.t.filing.notInInbox, 6000); return true; }
            openFileNote(plugin, file.path);
            return true;
        },
    });
    // In the menu only where it runs: a Markdown note inside an inbox folder, while filing is on.
    addMenuProvider(plugin, (target) => {
        if ((target.kind !== 'file' && target.kind !== 'editor') || !target.file || target.file.extension !== 'md') return [];
        if (!noteFilingOn(plugin.settings) || !inInboxFolder(plugin, target.file.path)) return [];
        const path = target.file.path;
        return [{ id: 'file-note', title: actionName(plugin.t, 'file-note'), icon: actionIcon('file-note'), run: () => openFileNote(plugin, path) }];
    });
}
