/**
 * Copy the combined Google script: one deployment for Google Tasks and (when the Drive inventory is on) the inventory, with one
 * secret. The standalone scripts and their wizards are untouched; this is only for a user who chooses to combine.
 *
 * The one secret is the Tasks secret. Nothing is copied or overwritten: the inventory client uses the Tasks secret only while its
 * URL is the same deployment as the Tasks URL (`inventorySecretFor`), so an inventory that still points at its own script keeps
 * its own secret until the person changes the URL. Registered only while `google-tasks-export` is on.
 */
import { actionIcon, actionName } from '../core/actionRegistry';
import { Notice, Platform } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { PLUGIN_SECRET_IDS } from '../core/secretIds';
import { validateScriptUrl } from '../services/appsScriptClient';
import { isFeatureEnabled } from '../services/featureService';
import { buildCombinedScript, type CombinedScriptConfig } from '../services/googleScript/combinedScript';
import { LIST_CONFIG_CAPABILITY } from '../services/googleScript/tasksModuleV3';
import { approvedRoots } from '../services/cloudInventory/cloudInventoryService';
import { pingTasksScript } from '../services/inboxSweep/tasksExportService';
import { allLists } from '../services/inboxSweep/tasksRouting';
import { selectTasksScript } from '../services/inboxSweep/tasksScriptSelect';
import { ensureTasksSecret } from '../services/inboxSweep/tasksConnection';
import { logger } from '../utils/logger';
import { buildScriptManifest } from '../services/googleScript/manifest';
import { PermissionFileModal } from '../ui/modals/PermissionFileModal';

function inventoryPart(plugin: AIOrganiserPlugin): Pick<CombinedScriptConfig, 'inventory'> {
    const roots = isFeatureEnabled(plugin.settings, 'cloud-inventory') ? approvedRoots(plugin.settings.cloudInventoryPairs) : [];
    return roots.length > 0 ? { inventory: { rootFolderIds: roots } } : {};
}

/** A script with the Drive list needs its permissions file too, or Google asks for full control of Drive. */
function offerPermissionFile(plugin: AIOrganiserPlugin, script: string, inventory: Pick<CombinedScriptConfig, 'inventory'>): void {
    if (!inventory.inventory) return;
    new PermissionFileModal(plugin.app, plugin.t, { script, manifest: buildScriptManifest({ tasks: true, drive: true }) }).open();
}

/** Copy the automatic-lists script (Tasks module v3). The same text for every user apart from the secret; the same secret is kept, so the link and receipts survive a paste-over. */
export async function copyAutomaticScript(plugin: AIOrganiserPlugin, notice: string): Promise<void> {
    try {
        const stored = await ensureTasksSecret(plugin);
        if (!stored.ok) { new Notice(formatGuidance(describeError(plugin.t, stored.error)), 10000); return; }
        const inventory = inventoryPart(plugin);
        const script = buildCombinedScript({ secret: stored.value.secret, tasks: { automatic: true }, ...inventory });
        await navigator.clipboard.writeText(script);
        new Notice(notice, 12000);
        offerPermissionFile(plugin, script, inventory);
    } catch (e) {
        logger.error('GoogleScript', 'Could not copy the automatic lists script', e);
        new Notice(formatGuidance(describeError(plugin.t, 'unknown')), 9000);
    }
}

/**
 * `mainListId`: the list the setup window has just chosen but not yet saved; it goes first so the script approves it as the main list.
 * `redeploy`: the person is replacing a deployed script, so the notice says to paste over it and keep the link, not to start a new project.
 */
export async function copyCombinedScript(plugin: AIOrganiserPlugin, mainListId?: string, redeploy = false): Promise<void> {
    const t = plugin.t.googleScript;
    const s = plugin.settings;
    // Someone on automatic lists keeps them: a locked script pasted over would quietly undo the switch.
    if (s.tasksAutoLists) { await copyAutomaticScript(plugin, t.copiedRedeploy); return; }
    try {
        const saved = allLists(s);
        const lists = mainListId ? [{ id: mainListId }, ...saved.filter((l) => l.id !== mainListId)] : saved;
        const main = lists[0]?.id ?? '';
        const inventory = inventoryPart(plugin);
        const stored = await ensureTasksSecret(plugin);
        if (!stored.ok) { new Notice(formatGuidance(describeError(plugin.t, stored.error)), 10000); return; }
        const script = buildCombinedScript({
            secret: stored.value.secret,
            tasks: { approvedListId: main || null, approvedListIds: lists.map((l) => l.id) },
            ...inventory,
        });
        await navigator.clipboard.writeText(script);
        const copied = redeploy ? t.copiedRedeploy : inventory.inventory ? t.copiedBoth : t.copiedTasks;
        // A script with no list deploys fine and creates nothing, which is easy to mistake for a failed deploy.
        new Notice(main ? copied : `${t.noListYet} ${copied}`, 12000);
        offerPermissionFile(plugin, script, inventory);
    } catch (e) {
        logger.error('GoogleScript', 'Could not copy the combined script', e);
        new Notice(formatGuidance(describeError(plugin.t, 'unknown')), 9000);
    }
}

/**
 * "Copy script" under Your lists: asks the deployed script what it is, so a combined deployment is never handed the standalone script.
 * A standalone deployment gets the same bytes and the same notice as before. No link means nothing is deployed yet, so nothing is asked.
 * If the check fails the copy still happens, because a broken deployment is often why someone is here, and the notice names the risk.
 * Mobile skips the check: a clipboard write after a slow network wait may no longer count as part of the tap.
 */
export async function copyScriptForDeployment(plugin: AIOrganiserPlugin, mainListId: string): Promise<void> {
    const t = plugin.t;
    const s = plugin.settings;
    const secret = await plugin.secretStorageService.getSecret(PLUGIN_SECRET_IDS.GOOGLE_TASKS);
    if (!secret) { new Notice(formatGuidance(describeError(t, 'tasks-no-secret')), 10000); return; }
    const url = validateScriptUrl(s.tasksScriptUrl);
    let notice = t.googleTasks.scriptCopied;
    if (url.ok) {
        const ping = Platform.isMobile ? null : await pingTasksScript({ url: url.value, secret });
        if (ping?.ok && ping.value.capabilities?.includes(LIST_CONFIG_CAPABILITY)) { await copyAutomaticScript(plugin, t.googleScript.copiedRedeploy); return; }
        if (ping?.ok && ping.value.combined === true) { await copyCombinedScript(plugin, mainListId, true); return; }
        if (!ping?.ok) notice = t.googleTasks.scriptCopiedUnchecked;
    }
    await navigator.clipboard.writeText(selectTasksScript(s, secret, mainListId).text);
    new Notice(notice, 8000);
}

export function registerGoogleScriptCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'copy-combined-google-script',
        name: actionName(plugin.t, 'copy-combined-google-script'),
        icon: actionIcon('copy-combined-google-script'),
        callback: () => { void copyCombinedScript(plugin); },
    });
}
