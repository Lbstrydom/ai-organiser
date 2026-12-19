/** The waiting-page command: opens "What's waiting for me" in a tab. Registered only while a feature that feeds it is on. */
import { actionName } from '../core/actionRegistry';
import type AIOrganiserPlugin from '../main';
import { PROCESS_VIEW_TYPE } from '../ui/views/ProcessView';
import { logger } from '../utils/logger';

/** Show the page: the open one when there is one, a new tab otherwise. Also what the status item does. */
export function openWaitingPage(plugin: AIOrganiserPlugin): void {
    const { workspace } = plugin.app;
    const existing = workspace.getLeavesOfType(PROCESS_VIEW_TYPE)[0];
    if (existing) { void workspace.revealLeaf(existing).catch((e: unknown) => logger.error('Process', 'Could not show the waiting page', e)); return; }
    void workspace.getLeaf('tab').setViewState({ type: PROCESS_VIEW_TYPE, active: true })
        .catch((e: unknown) => logger.error('Process', 'Could not open the waiting page', e));
}

export function registerProcessCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'open-process',
        name: actionName(plugin.t, 'open-process'),
        icon: 'list-todo',
        callback: () => openWaitingPage(plugin),
    });
}
