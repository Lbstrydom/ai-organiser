/**
 * Protected folders (F1): wiring between the pure core (`core/protectedPaths.ts`) and Obsidian.
 *
 * - installs the live list for seams that never receive settings (tag / frontmatter writers);
 * - keeps protection attached to a folder when Obsidian renames or moves it;
 * - adds "Protect this folder" / "Stop protecting this folder" to the file explorer menu;
 * - validates that no plugin output folder ends up inside a protected folder;
 * - hosts the guided setup (choose folders → check and confirm).
 *
 * Nothing here registers a command-palette entry: with an empty list the feature is inert.
 */
import { ProtectFolderModal } from '../ui/modals/ProtectFolderModal';
import { holdsActive, registerHoldRelease } from '../services/protection/holdReleaseService';
import { pruneHolds, renameHolds } from '../core/folderHolds';
import { MarkdownView, Notice, TAbstractFile, TFolder, type WorkspaceLeaf } from 'obsidian';
import { addMenuProvider, type MenuContribution } from '../ui/pluginMenu';
import type AIOrganiserPlugin from '../main';
import { Result, ok, err } from '../core/result';
import {
    findOutputRootConflicts,
    normalisePath,
    resolveProtectedFolders,
    rewriteOnRename,
    setActiveProtection,
    type OutputRootConflict, hasRejectedEntries, isProtectionPaused, PROTECTION_UNREADABLE_ERROR } from '../core/protectedPaths';
import { feedsConfiguredPaths, getPluginManagedFolders, OUTPUT_ROOT_SETTING_KEYS } from '../core/settings';
import { GuidedSetupModal } from '../ui/modals/GuidedSetupModal';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { FolderListEditor, countNotesInFolder } from '../ui/setup/FolderListEditor';
import { logger } from '../utils/logger';
import { plural } from '../utils/plural';
import { installActiveNoteGuard } from '../utils/protectedGuard';
import { putBack } from '../core/settingsRollback';
import { ProtectedFolderBadge } from '../ui/explorer/protectedFolderBadge';

/** The explorer shield controller; lives between registerProtectedFolders and unregisterProtectedFolders. */
let badge: ProtectedFolderBadge | null = null;

/** Re-read the settings and repaint the explorer shields. A no-op until registered and while inert. */
export function refreshProtectedFolderBadge(): void {
    badge?.refresh();
}

/** Output folders (plugin-managed) that collide with the given protected list. */
export function outputConflicts(plugin: AIOrganiserPlugin, protectedFolders: readonly string[]): OutputRootConflict[] {
    // The Feeds folder and its destinations are always checked once one is set, valid or not: an overlap with a protected folder must be reported.
    const paths = [...new Set([...getPluginManagedFolders(plugin.settings), ...feedsConfiguredPaths(plugin.settings)])];
    const roots = paths.map((path, i) => ({ label: path || `output ${i + 1}`, path }));
    return findOutputRootConflicts(protectedFolders, roots);
}

/**
 * Save a new protected list. Refused (nothing changes) when a plugin output folder would end up
 * inside a protected folder or the other way round; the error text names the folder.
 */
let updateChain: Promise<unknown> = Promise.resolve();

/** Every writer of the protected list (settings, wizard, menu, folder renames) goes through this queue. */
function enqueueProtectionUpdate<T>(job: () => Promise<T>): Promise<T> {
    const run = updateChain.then(job);
    updateChain = run.catch(() => undefined);
    return run;
}

/**
 * Updates run one at a time, so a failed save can only roll back state that is still its own:
 * an overlapping update waits its turn instead of racing it. `alsoSet` changes other settings in
 * the SAME save (for example the setup-completed time), so the pair is stored together or not at all.
 */
/** The new list, or a function that derives it from the list that is current when the update runs. */
export type ProtectedListUpdate = readonly string[] | ((current: readonly string[]) => readonly string[]);

export function applyProtectedFolders(
    plugin: AIOrganiserPlugin,
    next: ProtectedListUpdate,
    alsoSet?: (settings: AIOrganiserPlugin['settings']) => void,
): Promise<Result<void>> {
    return enqueueProtectionUpdate(() => applyProtectedFoldersNow(plugin, next, alsoSet));
}

async function applyProtectedFoldersNow(
    plugin: AIOrganiserPlugin,
    next: ProtectedListUpdate,
    alsoSet?: (settings: AIOrganiserPlugin['settings']) => void,
): Promise<Result<void>> {
    // Derive from the state that is current NOW, so queued updates never overwrite each other.
    const list = resolveProtectedFolders(typeof next === 'function' ? next(plugin.settings.protectedFolders) : next);
    // Only a collision this update INTRODUCES is refused: one that was already there must not block an
    // unrelated change, such as removing a different folder from the list.
    const alreadyThere = new Set(outputConflicts(plugin, plugin.settings.protectedFolders).map((c) => c.path));
    const conflicts = outputConflicts(plugin, list).filter((c) => !alreadyThere.has(c.path));
    if (conflicts.length > 0) {
        return err(plugin.t.protectedFolders.outputRefused.replace('{label}', conflicts[0].label));
    }
    // Stage, persist, and put the previous list back if saving fails, so the live settings never
    // claim a protection that was not stored.
    const s = plugin.settings;
    const state = () => ({ protectedFolders: s.protectedFolders, folderHolds: s.folderHolds, protectedListUnreadable: s.protectedListUnreadable, protectedListRejected: s.protectedListRejected });
    const before = state();
    const completedBefore = { ...s.featureSetupCompletedAt };
    plugin.settings.protectedFolders = list;
    alsoSet?.(plugin.settings);
    // A folder that left the list, by any route, takes its hold with it.
    plugin.settings.folderHolds = pruneHolds(plugin.settings.protectedFolders, plugin.settings.folderHolds);
    const set = state();
    const completedSet = { ...s.featureSetupCompletedAt };
    try {
        await plugin.saveSettings();
    } catch (e) {
        putBack(s, set, before);
        for (const [id, at] of Object.entries(completedSet)) {
            if (at === completedBefore[id] || s.featureSetupCompletedAt[id] !== at) continue;
            if (completedBefore[id] === undefined) delete s.featureSetupCompletedAt[id]; else s.featureSetupCompletedAt[id] = completedBefore[id];
        }
        logger.error('Protected', 'Could not save protected folders', e);
        refreshProtectedFolderBadge();
        return err(formatGuidance(describeError(plugin.t, 'write-failed')));
    }
    refreshProtectedFolderBadge();
    return ok(undefined);
}

/**
 * The user's own answer to an unreadable protected list: the list they chose replaces it and clean-up
 * resumes. Only the two recovery actions call this; every other update leaves the pause in place.
 */
export function reconcileProtection(
    plugin: AIOrganiserPlugin,
    next: ProtectedListUpdate,
    alsoSet?: (settings: AIOrganiserPlugin['settings']) => void,
): Promise<Result<void>> {
    return applyProtectedFolders(plugin, next, (settings) => {
        settings.protectedListUnreadable = false;
        settings.protectedListRejected = null;
        alsoSet?.(settings);
    });
}

// ── Output-folder disjointness at every settings save ──────────────────────────────────────────
// The last state in which no NEW collision existed. A save that introduces a collision restores
// the output-folder settings from here, so the rule holds for output-folder edits as well as for
// protected-list edits. A collision that already existed when the plugin loaded is only warned
// about (the user may be mid-migration); it never grows.
let lastGoodOutputRoots: Record<string, unknown> = {};
let knownConflictPaths = new Set<string>();
let baselined = false;

function snapshotOutputRoots(settings: object): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of OUTPUT_ROOT_SETTING_KEYS) out[key] = (settings as Record<string, unknown>)[key];
    return out;
}

/**
 * Call at the start of every settings save. Returns true when a change was reverted because it
 * would have put a plugin output folder inside (or around) a protected folder.
 */
export function enforceOutputDisjointness(plugin: AIOrganiserPlugin): boolean {
    const conflicts = outputConflicts(plugin, plugin.settings.protectedFolders);
    if (!baselined) {
        // A save before registration (during load) establishes the starting state; nothing to revert.
        lastGoodOutputRoots = snapshotOutputRoots(plugin.settings);
        knownConflictPaths = new Set(conflicts.map((c) => c.path));
        baselined = true;
        return false;
    }
    const introduced = conflicts.filter((c) => !knownConflictPaths.has(c.path));
    if (introduced.length === 0) {
        lastGoodOutputRoots = snapshotOutputRoots(plugin.settings);
        knownConflictPaths = new Set(conflicts.map((c) => c.path));
        return false;
    }
    // A collision with unchanged output folders came from the PROTECTED list (for example Obsidian
    // moved a protected folder). Protection must keep following the folder, so that is accepted,
    // warned about, and remembered; only an output-folder edit is reverted.
    if (JSON.stringify(snapshotOutputRoots(plugin.settings)) === JSON.stringify(lastGoodOutputRoots)) {
        knownConflictPaths = new Set(conflicts.map((c) => c.path));
        new Notice(plugin.t.protectedFolders.outputOverlap.replace('{label}', introduced[0].label), 10000);
        return false;
    }
    Object.assign(plugin.settings, lastGoodOutputRoots);
    new Notice(plugin.t.protectedFolders.outputRefused.replace('{label}', introduced[0].label), 10000);
    plugin.settingTab?.display();
    return true;
}

/** Record the starting state and warn once about a collision that already exists. */
function warnAboutOverlap(plugin: AIOrganiserPlugin): void {
    const conflicts = outputConflicts(plugin, plugin.settings.protectedFolders);
    lastGoodOutputRoots = snapshotOutputRoots(plugin.settings);
    knownConflictPaths = new Set(conflicts.map((c) => c.path));
    baselined = true;
    for (const c of conflicts) {
        logger.warn('Protected', `Output folder "${c.label}" overlaps protected folder "${c.protectedFolder}"`);
        new Notice(plugin.t.protectedFolders.outputOverlap.replace('{label}', c.label), 10000);
    }
}

/** The guided setup: pick folders, then check and confirm. Settings are written once, at Finish. */
export function openProtectedFoldersSetup(plugin: AIOrganiserPlugin, onDone?: () => void): void {
    const t = plugin.t;
    let draft = [...plugin.settings.protectedFolders];
    new GuidedSetupModal(plugin.app, t, {
        title: t.protectedFolders.wizardTitle,
        steps: [
            {
                id: 'choose',
                title: t.protectedFolders.wizardChooseTitle,
                render: (el) => {
                    el.createEl('p', { text: t.protectedFolders.wizardChooseHelp });
                    new FolderListEditor({
                        app: plugin.app,
                        container: el,
                        t,
                        getFolders: () => draft,
                        emptyText: t.protectedFolders.empty,
                        onChange: (next) => { draft = [...next]; },
                    }).render();
                },
            },
            {
                id: 'confirm',
                title: t.protectedFolders.wizardConfirmTitle,
                render: (el) => {
                    if (draft.length === 0) {
                        el.createEl('p', { text: t.protectedFolders.wizardNothingChosen });
                        return;
                    }
                    const notes = draft.reduce((sum, f) => sum + countNotesInFolder(plugin.app, f), 0);
                    el.createEl('p', {
                        text: plural(t.protectedFolders.wizardConfirmSummary, notes),
                    });
                    const list = el.createEl('ul');
                    for (const f of draft) list.createEl('li', { text: f });
                },
            },
        ],
        onFinish: async () => {
            // The list and the completed-setup time are saved together, once.
            const unsettled = isProtectionPaused(plugin.settings) || hasRejectedEntries(plugin.settings);
            const write = unsettled && draft.length > 0 ? reconcileProtection : applyProtectedFolders;
            const res = await write(plugin, draft, (settings) => {
                settings.featureSetupCompletedAt['protected-folders'] = new Date().toISOString();
            });
            if (!res.ok) {
                new Notice(res.error, 8000);
                return err('output-overlap');
            }
            onDone?.();
            return ok(undefined);
        },
    }).open();
}

/** Right-click on a folder: protect it, or stop protecting it. Always shown in the section. */
function protectContribution(plugin: AIOrganiserPlugin, file: TAbstractFile): MenuContribution[] {
    if (!(file instanceof TFolder) || file.isRoot()) return [];
    const t = plugin.t.protectedFolders;
    const already = plugin.settings.protectedFolders.some((f) => normalisePath(f).toLowerCase() === normalisePath(file.path).toLowerCase());
    const change: MenuContribution[] = already && holdsActive(plugin) ? [{
        id: 'change-protection',
        title: t.changeAction,
        icon: 'calendar-clock',
        priority: 'cursor',
        run: () => { new ProtectFolderModal(plugin.app, plugin, file.path).open(); },
    }] : [];
    return [...change, {
        id: 'protect-folder',
        title: already ? (holdsActive(plugin) ? t.releaseAction : t.unprotectAction) : t.protectAction,
        icon: 'shield',
        priority: 'cursor',
        run: () => {
            void (async () => {
                if (already) {
                    const res = await applyProtectedFolders(plugin, (current) =>
                        current.filter((f) => normalisePath(f).toLowerCase() !== normalisePath(file.path).toLowerCase()));
                    new Notice(res.ok ? t.noLongerProtected.replace('{folder}', file.path) : res.error, res.ok ? 4000 : 8000);
                    return;
                }
                if (holdsActive(plugin)) {
                    new ProtectFolderModal(plugin.app, plugin, file.path).open();
                    return;
                }
                const res = await applyProtectedFolders(plugin, (current) => [...current, file.path]);
                if (!res.ok) {
                    new Notice(res.error, 8000);
                    return;
                }
                new Notice(
                    plural(t.nowProtected, countNotesInFolder(plugin.app, file.path)).replace('{folder}', file.path),
                    5000,
                );
            })();
        },
    }];
}

/** Install everything. Called once from onload, after settings are loaded. */
export function registerProtectedFolders(plugin: AIOrganiserPlugin): void {
    setActiveProtection(() => plugin.settings);
    installActiveNoteGuard(
        () => plugin.app.workspace.getActiveFile()?.path ?? null,
        () => plugin.t.messages.protectedNoteNotModified,
        (editor) => {
            for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
                const view = leaf.view;
                if (view instanceof MarkdownView && view.editor === editor) return view.file?.path ?? null;
            }
            return null;
        },
    );

    plugin.registerEvent(plugin.app.vault.on('rename', (file, oldPath) => {
        if (!(file instanceof TFolder)) return;
        // Protection must follow the folder, so the LIVE list is remapped immediately: there is no
        // window in which the moved folder is unprotected. Persisting waits its turn in the queue.
        const res = rewriteOnRename(plugin.settings.protectedFolders, oldPath, file.path);
        if (!res.changed) return;
        plugin.settings.protectedFolders = res.list;
        plugin.settings.folderHolds = renameHolds(plugin.settings.folderHolds, oldPath, file.path);
        refreshProtectedFolderBadge(); // the explorer row for the moved folder carries the shield with it
        new Notice(plugin.t.protectedFolders.followedRename.replace('{from}', oldPath).replace('{to}', file.path), 6000);
        void enqueueProtectionUpdate(async () => {
            try {
                await plugin.saveSettings();
            } catch (e) {
                // The live list stays remapped (safer than reverting to a path that no longer exists).
                logger.error('Protected', 'Could not save a renamed protected folder', e);
            }
        });
    }));

    registerHoldRelease(plugin);

    addMenuProvider(plugin, (target) => (target.kind === 'folder' ? protectContribution(plugin, target.folder) : []));

    badge?.dispose();
    badge = new ProtectedFolderBadge({
        getContainers: () => plugin.app.workspace.getLeavesOfType('file-explorer').map((leaf) => explorerContainer(leaf)),
        getState: () => ({ enabled: plugin.settings.showProtectedFolderShield, folders: plugin.settings.protectedFolders }),
        getTooltip: () => plugin.t.protectedFolders.badgeTooltip,
    });
    // An explorer opened late, reopened, or moved to another window shows up as a layout change.
    plugin.registerEvent(plugin.app.workspace.on('layout-change', () => refreshProtectedFolderBadge()));
    plugin.app.workspace.onLayoutReady(() => refreshProtectedFolderBadge());
    plugin.app.workspace.onLayoutReady(() => {
        if (isProtectionPaused(plugin.settings)) {
            new Notice(formatGuidance(describeError(plugin.t, PROTECTION_UNREADABLE_ERROR)), 15000);
        } else if (hasRejectedEntries(plugin.settings)) {
            new Notice(plugin.t.protectedFolders.partlyUnreadable, 12000);
        }
    });

    warnAboutOverlap(plugin);
}

/**
 * The element to watch for one explorer leaf. The leaf's own container outlives view swaps (a deferred
 * view loading replaces `leaf.view`), so prefer it; `view.containerEl` is the public fallback.
 */
function explorerContainer(leaf: WorkspaceLeaf): HTMLElement {
    const own = (leaf as unknown as { containerEl?: unknown }).containerEl;
    return typeof own === 'object' && own !== null && (own as Node).nodeType === 1 ? (own as HTMLElement) : leaf.view.containerEl;
}

/** Tear down the registry (onunload). */
export function unregisterProtectedFolders(): void {
    badge?.dispose();
    badge = null;
    baselined = false;
    setActiveProtection(null);
    installActiveNoteGuard(null, null);
}
