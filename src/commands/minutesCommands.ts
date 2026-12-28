import { jobNotice } from '../ui/components/jobNotice';
import { actionIcon, actionName } from '../core/actionRegistry';
import { Notice, Platform, type TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { logger } from '../utils/logger';
import { MinutesCreationModal } from '../ui/modals/MinutesCreationModal';
import { extractMinutesJsonFromNote, generateMinutesDocx } from '../services/export/minutesDocxGenerator';
import { sanitizeFileName } from '../utils/minutesUtils';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { getMinutesOutputFullPath } from '../core/settings';
import { isFeatureEnabled } from '../services/featureService';
import { isMeetingNote } from '../services/meetingPipeline/meetingClaim';
import { saveWordInVault, saveWordWithDialog } from '../ui/utils/saveWordFile';
import { currentNoteText } from './meetingWordExport';
import { openShareMeeting } from './shareMeetingCommand';

/** The minutes window for a recording that was clicked: about that file, not about the note that is open. */
export function openMinutesFor(plugin: AIOrganiserPlugin, recording: TFile): void {
    new MinutesCreationModal(plugin.app, plugin, undefined, { initialAudio: recording, withOpenNote: false }).open();
}

export function registerMinutesCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'create-meeting-minutes',
        name: actionName(plugin.t, 'create-meeting-minutes'),
        icon: actionIcon('create-meeting-minutes'),
        callback: () => {
            new MinutesCreationModal(plugin.app, plugin).open();
        }
    });

    plugin.addCommand({
        id: 'export-minutes-docx',
        name: actionName(plugin.t, 'export-minutes-docx'),
        icon: actionIcon('export-minutes-docx'),
        checkCallback: (checking: boolean) => {
            const file = plugin.app.workspace.getActiveFile();
            if (!file || file.extension !== 'md') return false;
            if (checking) return true;

            exportMinutesToDocx(plugin, file).catch(err => {
                logger.error('Minutes', 'Minutes DOCX export error:', err);
                new Notice(plugin.t.minutes.exportDocxFailed || 'Failed to export minutes');
            });
            return true;
        }
    });
}

export async function exportMinutesToDocx(plugin: AIOrganiserPlugin, file: TFile): Promise<void> {
    const content = await plugin.app.vault.cachedRead(file);
    const json = extractMinutesJsonFromNote(content);

    if (!json) {
        // A note from the meeting pipeline has no minutes data of this kind: its own window makes the file.
        if (isFeatureEnabled(plugin.settings, 'plaud-import') && isMeetingNote(await currentNoteText(plugin, file))) { await openShareMeeting(plugin, 'word', file); return; }
        new Notice(plugin.t.minutes.exportDocxNoMinutes || 'This note does not contain meeting minutes data');
        return;
    }

    const buffer = await generateMinutesDocx(json);
    const title = json.metadata?.title || file.basename;
    const date = json.metadata?.date || '';
    const baseName = sanitizeFileName(date ? `${date} ${title}` : title);

    // Default to the minutes note's own folder so the .docx lands next to
    // the .md (matches the "one folder per meeting" workflow). On desktop
    // the save dialog can resolve a vault-relative folder to an absolute
    // filesystem path via the adapter; falls back to undefined when that
    // isn't available, in which case the dialog opens at the OS default.
    const sourceFolder = (file.parent?.path && file.parent.path !== '/')
        ? file.parent.path
        : null;

    if (!Platform.isMobile) {
        // Desktop: system Save dialog
        const saved = await saveWordWithDialog(plugin.app, baseName, buffer, sourceFolder);
        if (!saved.ok) {
            new Notice(formatGuidance(describeError(plugin.t, saved.error)), 9000);
        } else if (saved.value.state === 'saved') {
            jobNotice('meetingNote', `${plugin.t.minutes.exportDocxSuccess || 'Minutes exported to Word'}: ${saved.value.path}`);
        } else {
            // User cancelled, or there is no such dialog here: save in the vault
            await saveDocxToVault(plugin, baseName, buffer, sourceFolder);
        }
    } else {
        // Mobile: save to vault
        await saveDocxToVault(plugin, baseName, buffer, sourceFolder);
    }
}

/**
 * Fallback: save DOCX into the vault. Defaults to the source note's parent
 * folder (one-folder-per-meeting workflow); falls back to the configured
 * minutes folder when the source folder is missing or at vault root.
 */
async function saveDocxToVault(plugin: AIOrganiserPlugin, baseName: string, buffer: ArrayBuffer, preferredFolder?: string | null): Promise<void> {
    const saved = await saveWordInVault(plugin.app, preferredFolder || getMinutesOutputFullPath(plugin.settings), baseName, buffer);
    if (!saved.ok) { new Notice(formatGuidance(describeError(plugin.t, saved.error)), 9000); return; }
    jobNotice('meetingNote', `${plugin.t.minutes.exportDocxSuccess || 'Minutes exported to Word'}: ${saved.value}`);
}
