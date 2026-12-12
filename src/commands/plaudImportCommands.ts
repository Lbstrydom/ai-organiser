/**
 * Import Plaud meetings: registered only while `plaud-import` is on. The importer runs on a desktop computer; on a phone the command
 * explains where it runs.
 */
import { MeetingActionsReviewModal } from '../ui/modals/MeetingActionsReviewModal';
import { Notice, Platform } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { actionName } from '../core/actionRegistry';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { openSettingsSection } from '../utils/noticeUtils';
import { PlaudPickerModal } from '../ui/modals/PlaudPickerModal';
import { plural } from '../utils/plural';

/** Open the picker. Shared by the command and the settings button. */
export function importPlaudMeetings(plugin: AIOrganiserPlugin): Promise<void> {
    const runtime = plugin.plaudImport;
    if (!runtime) {
        new Notice(formatGuidance(describeError(plugin.t, Platform.isMobile ? 'plaud-desktop-only' : 'plaud-needs-reload')), 9000);
        return Promise.resolve();
    }
    new PlaudPickerModal(plugin.app, plugin, runtime).open();
    return Promise.resolve();
}

/** A manual look for new recordings: lists only, never imports. The result is a notice and the sticky status. */
export async function checkPlaudRecordings(plugin: AIOrganiserPlugin): Promise<void> {
    const runtime = plugin.plaudImport;
    if (!runtime) {
        new Notice(formatGuidance(describeError(plugin.t, Platform.isMobile ? 'plaud-desktop-only' : 'plaud-needs-reload')), 9000);
        return;
    }
    const res = await runtime.checkNow();
    if (!res.ok) { new Notice(formatGuidance(describeError(plugin.t, res.error)), 9000); return; }
    new Notice(plural(plugin.t.meetingPipeline.statusNewRecordings, res.value), 6000);
}

/** Rewrite the summary and minutes blocks of the open meeting note from its transcript (reviewed; the person's Actions are kept). */
export async function regenerateMeetingSummary(plugin: AIOrganiserPlugin): Promise<void> {
    const file = plugin.app.workspace.getActiveFile();
    const runtime = plugin.plaudImport;
    if (!file || !runtime) { new Notice(plugin.t.meetingPipeline.regenerateNotMeeting, 6000); return; }
    const res = await runtime.processing.regenerate(file.path);
    if (!res.ok) { new Notice(formatGuidance(describeError(plugin.t, res.error)), 9000); return; }
    new Notice(plural(plugin.t.meetingPipeline.regenerateDone, res.value.newActions), 8000);
}

/** Open the window that reviews the actions of every meeting and voice note. */
export function reviewMeetingActions(plugin: AIOrganiserPlugin): void {
    const runtime = plugin.plaudImport;
    if (!runtime) return;
    new MeetingActionsReviewModal(plugin.app, plugin, runtime.actions).open();
}

export function registerPlaudImportCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'review-meeting-actions',
        name: actionName(plugin.t, 'review-meeting-actions'),
        icon: 'list-checks',
        callback: () => reviewMeetingActions(plugin),
    });
    plugin.addCommand({
        id: 'regenerate-meeting-summary',
        name: actionName(plugin.t, 'regenerate-meeting-summary'),
        icon: 'refresh-ccw',
        checkCallback: (checking) => {
            if (!plugin.app.workspace.getActiveFile()) return false;
            if (!checking) void regenerateMeetingSummary(plugin);
            return true;
        },
    });
    plugin.addCommand({
        id: 'check-plaud-recordings',
        name: actionName(plugin.t, 'check-plaud-recordings'),
        icon: 'refresh-cw',
        callback: () => { void checkPlaudRecordings(plugin); },
    });
    plugin.addCommand({
        id: 'import-plaud-meetings',
        name: actionName(plugin.t, 'import-plaud-meetings'),
        icon: 'mic',
        callback: () => { void importPlaudMeetings(plugin); },
    });
    plugin.addCommand({
        id: 'open-plaud-import-settings',
        name: actionName(plugin.t, 'open-plaud-import-settings'),
        icon: 'settings',
        callback: () => openSettingsSection(plugin, 'integrations', 'sub-plaud-import'),
    });
}
