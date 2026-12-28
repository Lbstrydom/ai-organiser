/** The waiting-page command: opens "What's waiting for me" in a tab. Registered only while a feature that feeds it is on. */
import { actionIcon, actionName } from '../core/actionRegistry';
import type AIOrganiserPlugin from '../main';
import { PROCESS_VIEW_TYPE, ProcessView } from '../ui/views/ProcessView';
import { isFeatureEnabled } from '../services/featureService';
import { uncoverWorkspace } from '../ui/utils/uncoverWorkspace';
import { logger } from '../utils/logger';

/** Show the page: the open one when there is one, a new tab otherwise. Also what the status item does. `at: 'inbox'` brings the inbox strip into view. */
export function openWaitingPage(plugin: AIOrganiserPlugin, at?: 'inbox' | 'review' | 'meetings'): void {
    const { workspace } = plugin.app;
    uncoverWorkspace(plugin.app);
    const showInbox = (leaf: { view: unknown }): void => {
        if (at === 'inbox' && leaf.view instanceof ProcessView) leaf.view.showInbox();
        if (at === 'meetings' && leaf.view instanceof ProcessView) leaf.view.showMeetings();
        if (at === 'review' && leaf.view instanceof ProcessView) leaf.view.startReview();
    };
    const existing = workspace.getLeavesOfType(PROCESS_VIEW_TYPE)[0];
    void (async () => {
        if (existing) { await workspace.revealLeaf(existing); showInbox(existing); return; }
        const leaf = workspace.getLeaf('tab');
        await leaf.setViewState({ type: PROCESS_VIEW_TYPE, active: true });
        showInbox(leaf);
    })().catch((e: unknown) => logger.error('Process', 'Could not open the waiting page', e));
}

export function registerProcessCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'open-process',
        name: actionName(plugin.t, 'open-process'),
        icon: actionIcon('open-process'),
        callback: () => openWaitingPage(plugin),
    });
    // "Process my inbox": the page at its inbox strip. With no inbox folder chosen yet, the job's checklist comes first.
    // The action needs the capture inbox or the sweep: with only the importer or workspaces on there is no inbox to process.
    if (!isFeatureEnabled(plugin.settings, 'capture-inbox') && !isFeatureEnabled(plugin.settings, 'inbox-sweep')) return;
    plugin.addCommand({
        id: 'process-inbox',
        name: actionName(plugin.t, 'process-inbox'),
        icon: actionIcon('process-inbox'),
        callback: () => {
            if (plugin.settings.sweepInboxFolders.length === 0) { plugin.openJob('process-inbox'); return; }
            openWaitingPage(plugin, 'inbox');
        },
    });
}
