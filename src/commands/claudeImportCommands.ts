/**
 * Import from Claude: registered only while `claude-import` is on. The import itself runs on a desktop computer; on a phone
 * the command explains where it runs.
 */
import type AIOrganiserPlugin from '../main';
import { actionIcon, actionName } from '../core/actionRegistry';
import { openSettingsSection } from '../utils/noticeUtils';
import { ClaudeImportResultModal } from '../ui/modals/ClaudeImportResultModal';
import { logger } from '../utils/logger';
import { showGuidance } from '../ui/utils/guidanceNotice';

/** Run now and show what happened. Shared by the command and the settings button. */
export async function importFromClaudeNow(plugin: AIOrganiserPlugin): Promise<void> {
    const runtime = plugin.claudeImport;
    if (!runtime) { showGuidance(plugin, 'claude-import-desktop-only'); return; }
    try {
        const res = await runtime.run('manual');
        if (!res.ok) { showGuidance(plugin, res.error); return; }
        new ClaudeImportResultModal(plugin.app, plugin, runtime, res.value).open();
    } catch (e) {
        logger.error('ClaudeImport', 'Import from Claude failed', e);
        showGuidance(plugin, 'claude-import-failed');
    }
}

export function registerClaudeImportCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'import-from-claude',
        name: actionName(plugin.t, 'import-from-claude'),
        icon: actionIcon('import-from-claude'),
        callback: () => { void importFromClaudeNow(plugin); },
    });
    plugin.addCommand({
        id: 'open-claude-import-settings',
        name: actionName(plugin.t, 'open-claude-import-settings'),
        icon: actionIcon('open-claude-import-settings'),
        callback: () => openSettingsSection(plugin, 'sub-claude-import'),
    });
}
