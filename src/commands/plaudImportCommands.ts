/**
 * Import Plaud meetings: registered only while `plaud-import` is on. The importer runs on a desktop computer; on a phone the command
 * explains where it runs.
 */
import { Notice, Platform } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { actionName } from '../core/actionRegistry';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { openSettingsSection } from '../utils/noticeUtils';
import { PlaudPickerModal } from '../ui/modals/PlaudPickerModal';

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

export function registerPlaudImportCommands(plugin: AIOrganiserPlugin): void {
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
