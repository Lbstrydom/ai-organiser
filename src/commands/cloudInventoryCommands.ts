/**
 * Cloud folder inventory (F4): commands and the guided setup.
 *
 * The setup walks an ordinary user through four steps: choose the folders, set up the Google script
 * (a ready-to-paste copy that already contains the secret and the approved folder, and the permissions
 * file that limits it to file information), connect (a "Test connection" that says what to do when it
 * fails), and preview the list before anything is written. The secret is stored the moment the user copies the script, because deploying Google
 * code cannot be undone by cancelling; reopening the setup reuses the same secret.
 */
import { actionIcon, actionName } from '../core/actionRegistry';
import { logger } from '../utils/logger';
import { Notice, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { Result, ok, err } from '../core/result';
import { inventorySecretFor } from '../services/googleScript/sharedSecret';
import { PLUGIN_SECRET_IDS } from '../core/secretIds';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { DRIVE_FOLDER_ID_PATTERN, type CloudInventoryPair } from '../core/settings';
import { validateScriptUrl } from '../services/appsScriptClient';
import { parseDriveFolderInput } from '../services/cloudInventory/driveLinkParser';
import { buildInventoryScript } from '../services/cloudInventory/scriptTemplate';
import {
    approvedRoots,
    checkPair,
    hubNotePath,
    inventoryConfigKey,
    makeLister,
    planPair,
    renderLabels,
    refreshPair,
    testConnection,
    toTestResult,
    type RefreshDeps,
} from '../services/cloudInventory/cloudInventoryService';
import { fileTypeName, humanSize, sortedFiles } from '../services/cloudInventory/inventoryBlock';
import { listingKey, startListingJob, type ListingJob } from '../services/cloudInventory/listingJob';
import type { TreeListing } from '../services/cloudInventory/driveListClient';
import { buildScriptManifest } from '../services/googleScript/manifest';
import { ProgressReporter } from '../services/progress/progressReporter';
import { addCopyButton } from '../ui/modals/PermissionFileModal';
import { ConfirmationModal } from '../ui/modals/ConfirmationModal';
import { GuidedSetupModal } from '../ui/modals/GuidedSetupModal';
import { addFolderPicker } from '../ui/settings/components/FolderSuggest';

// ─── Secret ──────────────────────────────────────────────────────────────────

function randomSecret(): string {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The stored secret, or null when none exists yet. */
export async function getInventorySecret(plugin: AIOrganiserPlugin): Promise<string | null> {
    const found = await inventorySecretFor(plugin);
    // Callers treat a rejection as the storage failure it is, as they did before the shared secret existed.
    if (!found.ok) throw new Error(found.error);
    return found.value;
}

/** The stored secret, creating and storing a new one the first time. */
let secretInFlight: Promise<{ secret: string; created: boolean }> | null = null;
export function ensureInventorySecret(plugin: AIOrganiserPlugin): Promise<{ secret: string; created: boolean }> {
    // Single flight: two quick clicks must not each create (and the second overwrite) a secret.
    if (secretInFlight) return secretInFlight;
    secretInFlight = (async () => {
        const existing = await getInventorySecret(plugin);
        if (existing) return { secret: existing, created: false };
        const secret = randomSecret();
        await plugin.secretStorageService.setSecret(PLUGIN_SECRET_IDS.CLOUD_INVENTORY, secret);
        return { secret, created: true };
    })().finally(() => { secretInFlight = null; });
    return secretInFlight;
}

function newPairId(): string {
    return `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Run a detached task from a button or command; a thrown error becomes a notice, never an unhandled rejection. */
function detach(plugin: AIOrganiserPlugin, task: () => Promise<void>, onFail?: (message: string) => void): void {
    task().catch((e: unknown) => {
        logger.error('CloudInventory', 'Task failed', e);
        const message = formatGuidance(describeError(plugin.t, 'unknown'));
        if (onFail) onFail(message);
        else new Notice(message, 8000);
    });
}

// ─── Reading Drive ───────────────────────────────────────────────────────────

/** How many files the preview shows. */
const PREVIEW_ROWS = 20;

function countsLine(plugin: AIOrganiserPlugin, folders: number, files: number): string {
    return plugin.t.cloudInventory.readingProgress.replace('{folders}', String(folders)).replace('{files}', String(files));
}

/** Start reading one paired folder; the read can be watched and stopped. */
function readFolder(plugin: AIOrganiserPlugin, secret: string, pair: CloudInventoryPair, scriptUrl: string): ListingJob {
    return startListingJob(listingKey(scriptUrl, pair.driveFolderId), (signal, onProgress) =>
        makeLister(plugin, secret, signal, scriptUrl, onProgress)(pair));
}

/** The one progress notice, with Cancel, for a run that reads several folders. */
function startReading(plugin: AIOrganiserPlugin) {
    const stop = new AbortController();
    const reporter = new ProgressReporter<'reading'>({
        plugin,
        abortController: stop,
        initialPhase: { key: 'reading', params: { folders: 0, files: 0 } },
        resolvePhase: (p) => countsLine(plugin, Number(p.params?.folders ?? 0), Number(p.params?.files ?? 0)),
    });
    /** Follow a read in the notice, and stop it when Cancel is pressed. */
    const follow = async (job: ListingJob): Promise<TreeListing> => {
        const unwatch = job.watch((folders, files) => reporter.setPhase({ key: 'reading', params: { folders, files } }));
        const cancel = (): void => job.cancel();
        stop.signal.addEventListener('abort', cancel, { once: true });
        if (stop.signal.aborted) cancel();
        try {
            return await job.result;
        } finally {
            unwatch();
            stop.signal.removeEventListener('abort', cancel);
        }
    };
    return { follow, stopped: () => stop.signal.aborted, end: () => reporter.succeed() };
}

// ─── Refresh / check ─────────────────────────────────────────────────────────

function confirmAppend(plugin: AIOrganiserPlugin): (path: string) => Promise<boolean> {
    const c = plugin.t.cloudInventory;
    return (path) =>
        new Promise<boolean>((resolve) => {
            let answered = false;
            const modal = new ConfirmationModal(
                plugin.app,
                c.appendConfirmTitle,
                c.appendConfirmBody.replace('{path}', path),
                () => { answered = true; resolve(true); },
                plugin,
            );
            const close = modal.onClose.bind(modal);
            modal.onClose = () => { close(); if (!answered) resolve(false); };
            modal.open();
        });
}

async function buildDeps(plugin: AIOrganiserPlugin): Promise<Result<RefreshDeps & { secret: string }>> {
    let secret: string | null = null;
    try {
        secret = await getInventorySecret(plugin);
    } catch (e) {
        logger.error('CloudInventory', 'Secret storage unavailable', e);
    }
    if (!secret) return err('no-secret');
    const v = validateScriptUrl(plugin.settings.cloudInventoryScriptUrl);
    if (!v.ok) return err(v.error);
    return ok({ secret, list: makeLister(plugin, secret), confirmAppend: confirmAppend(plugin) });
}

/**
 * Refresh the pairs in `only` when given; otherwise the list note being viewed, or every pair.
 * `handed` is a read the setup's preview already started: it is used when it still stands for the folder, else stopped.
 */
export async function runRefresh(plugin: AIOrganiserPlugin, only?: readonly string[], handed?: ListingJob): Promise<boolean> {
    let adopted = false;
    try {
        return await refreshPairs(plugin, only, handed, () => { adopted = true; });
    } finally {
        if (!adopted) handed?.cancel();
    }
}

async function refreshPairs(plugin: AIOrganiserPlugin, only: readonly string[] | undefined, handed: ListingJob | undefined, adopt: () => void): Promise<boolean> {
    const c = plugin.t.cloudInventory;
    const pairs = plugin.settings.cloudInventoryPairs;
    if (pairs.length === 0) { new Notice(c.noPairsNotice, 6000); return false; }
    const deps = await buildDeps(plugin);
    if (!deps.ok) { new Notice(formatGuidance(describeError(plugin.t, deps.error)), 8000); return false; }
    let settled = true;
    // From inside a hub note, refresh just that note's pair; otherwise refresh all.
    const active = plugin.app.workspace.getActiveFile()?.path;
    const here = !only && active ? pairs.filter((p) => { const h = hubNotePath(p, plugin.settings.protectedFolders); return h.ok && h.value === active; }) : [];
    const targets = only ? pairs.filter((p) => only.includes(p.id)) : here.length > 0 ? here : pairs;
    const reading = startReading(plugin);
    const counts = { created: 0, updated: 0, unchanged: 0 };
    const seen = new Set<string>();
    try {
        for (const pair of targets) {
            if (reading.stopped()) break;
            // Pairs that share a Drive folder are listed once per refresh.
            if (seen.has(pair.driveFolderId + pair.id)) continue;
            seen.add(pair.driveFolderId + pair.id);
            const res = await refreshPair(plugin, pair, {
                confirmAppend: deps.value.confirmAppend,
                stopped: reading.stopped,
                list: () => {
                    const url = plugin.settings.cloudInventoryScriptUrl;
                    if (handed?.reusableFor(listingKey(url, pair.driveFolderId))) {
                        adopt();
                        return reading.follow(handed);
                    }
                    // Never two reads of this setup at once.
                    handed?.cancel();
                    return reading.follow(readFolder(plugin, deps.value.secret, pair, url));
                },
            });
            if (!res.ok) {
                settled = false;
                if (res.error === 'cancelled') break;
                new Notice(
                    res.error === 'marker-conflict'
                        ? c.conflictNotice.replace('{path}', (() => { const h = hubNotePath(pair, plugin.settings.protectedFolders); return h.ok ? h.value : pair.vaultFolder; })())
                        : `${c.refreshFailedFor.replace('{pair}', pair.label || pair.vaultFolder || pair.id)} ${formatGuidance(describeError(plugin.t, res.error))}`,
                    10000,
                );
                continue;
            }
            if (res.value.state === 'declined') settled = false;
            if (res.value.state === 'declined') new Notice(c.declinedNotice.replace('{path}', res.value.path), 5000);
            else counts[res.value.state]++;
            plugin.settings.cloudInventoryLastChecked[pair.id] = new Date().toISOString();
        }
    } finally {
        reading.end();
    }
    await plugin.saveSettings();
    // Stopped before anything was written: the progress notice has already said so.
    if (reading.stopped() && counts.created + counts.updated === 0) return false;
    new Notice(c.refreshDone.replace('{created}', String(counts.created)).replace('{updated}', String(counts.updated)).replace('{unchanged}', String(counts.unchanged)), 6000);
    return settled && !reading.stopped();
}

export async function runCheck(plugin: AIOrganiserPlugin): Promise<void> {
    const c = plugin.t.cloudInventory;
    const pairs = plugin.settings.cloudInventoryPairs;
    if (pairs.length === 0) { new Notice(c.noPairsNotice, 6000); return; }
    const deps = await buildDeps(plugin);
    if (!deps.ok) { new Notice(formatGuidance(describeError(plugin.t, deps.error)), 8000); return; }
    const reading = startReading(plugin);
    let changed = 0;
    let failed = 0;
    try {
        for (const pair of pairs) {
            if (reading.stopped()) break;
            const res = await checkPair(plugin, pair, {
                list: () => reading.follow(readFolder(plugin, deps.value.secret, pair, plugin.settings.cloudInventoryScriptUrl)),
            });
            if (!res.ok) {
                if (res.error === 'cancelled') break;
                failed++;
                new Notice(`${c.refreshFailedFor.replace('{pair}', pair.label || pair.vaultFolder || pair.id)} ${formatGuidance(describeError(plugin.t, res.error))}`, 10000);
                continue;
            }
            if (res.value.changed) changed++;
        }
    } finally {
        reading.end();
    }
    if (reading.stopped()) return;
    // A check that could not read some pairs cannot say they are unchanged.
    if (failed > 0) {
        new Notice(c.checkIncomplete.replace('{failed}', String(failed)).replace('{total}', String(pairs.length)).replace('{changed}', String(changed)), 8000);
        return;
    }
    new Notice(changed === 0 ? c.checkNoChange.replace('{total}', String(pairs.length)) : c.checkDone.replace('{changed}', String(changed)).replace('{total}', String(pairs.length)), 6000);
}

// ─── Guided setup ────────────────────────────────────────────────────────────

/** A box for a link: it wraps, so the whole link can be read in a narrow window too. */
function addLinkBox(el: HTMLElement, name: string, placeholder: string, value: string, onChange: (v: string) => void, desc?: string): void {
    const row = new Setting(el).setClass('ai-organiser-setup-wide').setName(name);
    if (desc) row.setDesc(desc);
    row.addTextArea((tx) => {
        tx.setPlaceholder(placeholder).setValue(value).onChange((v) => onChange(v.replace(/[\r\n]/g, '')));
        tx.inputEl.rows = 3;
        tx.inputEl.setAttribute('aria-label', name);
    });
}

/** The first files of a listing as a table; file names are set as text, never as markup. */
function renderPreviewTable(plugin: AIOrganiserPlugin, box: HTMLElement, listing: TreeListing): void {
    const c = plugin.t.cloudInventory;
    const files = sortedFiles(listing.files);
    if (files.length === 0) { box.createDiv({ text: c.blockEmpty }); return; }
    const words = renderLabels(plugin.t).types;
    const table = box.createEl('table');
    const head = table.createEl('thead').createEl('tr');
    for (const title of [c.columnName, c.columnType, c.columnSize, c.columnModified]) head.createEl('th', { text: title });
    const body = table.createEl('tbody');
    for (const f of files.slice(0, PREVIEW_ROWS)) {
        const row = body.createEl('tr');
        for (const text of [f.path ? `${f.path}/${f.name}` : f.name, fileTypeName(f.mimeType, f.name, words), humanSize(f.size), f.modifiedTime.slice(0, 10)]) {
            row.createEl('td', { text });
        }
    }
    if (files.length > PREVIEW_ROWS) box.createDiv({ text: c.previewMore.replace('{count}', String(files.length - PREVIEW_ROWS)) });
}

export function openCloudInventorySetup(plugin: AIOrganiserPlugin, onDone?: () => void): void {
    const t = plugin.t;
    const c = t.cloudInventory;
    const s = plugin.settings;
    const draft = {
        vaultFolder: '',
        driveInput: '',
        placement: 'beside' as 'beside' | 'inside',
        scriptUrl: s.cloudInventoryScriptUrl,
        driveFolderId: '',
        connection: null as ReturnType<typeof toTestResult> | null,
        connectionLine: c.notTested,
        createNow: true,
        /** The preview's read; Finish hands it to the first refresh */
        job: null as ListingJob | null,
        /** Counts up when a preview starts or its step is left, so a late start does nothing */
        previewRun: 0,
        /** Stops the preview's status line following its read */
        unwatch: null as (() => void) | null,
    };
    const stopFollowing = (): void => {
        draft.unwatch?.();
        draft.unwatch = null;
    };
    const stopPreview = (): void => {
        draft.previewRun++;
        stopFollowing();
        draft.job?.cancel();
    };
    const draftPair = (): CloudInventoryPair => ({
        id: 'draft',
        vaultFolder: draft.vaultFolder,
        driveFolderId: draft.driveFolderId,
        placement: draft.placement,
    });
    const roots = (): string[] => approvedRoots([...s.cloudInventoryPairs, ...(DRIVE_FOLDER_ID_PATTERN.test(draft.driveFolderId) ? [draftPair()] : [])]);

    new GuidedSetupModal(plugin.app, t, {
        title: c.wizardTitle,
        steps: [
            {
                id: 'pair',
                title: c.stepPair,
                validate: () => {
                    const parsed = parseDriveFolderInput(draft.driveInput);
                    if (!parsed.ok) return err(parsed.error);
                    draft.driveFolderId = parsed.value;
                    return ok(undefined);
                },
                render: (el) => {
                    const vault = new Setting(el).setClass('ai-organiser-setup-wide').setName(c.vaultFolderLabel).setDesc(c.vaultFolderHelp);
                    addFolderPicker(vault, plugin.app, () => draft.vaultFolder, (v) => { draft.vaultFolder = v.trim(); });
                    addLinkBox(el, c.driveLinkLabel, c.driveLinkPlaceholder, draft.driveInput, (v) => { draft.driveInput = v; });
                    new Setting(el).setName(c.placementLabel).addDropdown((d) => d
                        .addOption('beside', c.placementBeside)
                        .addOption('inside', c.placementInside)
                        .setValue(draft.placement)
                        .onChange((v) => { draft.placement = v === 'inside' ? 'inside' : 'beside'; }));
                },
            },
            {
                id: 'script',
                title: c.stepScript,
                render: (el) => {
                    el.createEl('p', { text: c.scriptIntro });
                    el.createEl('p', { text: c.scriptExisting });
                    let number = 0;
                    const step = (text: string): void => { el.createEl('p', { text: `${++number}. ${text}` }); };
                    step(c.scriptStep1);
                    step(c.scriptStep2);
                    addCopyButton(el, t, c.copyScript, c.scriptCopied, async () => {
                        const { secret, created } = await ensureInventorySecret(plugin);
                        if (created) new Notice(c.secretCreated, 8000);
                        return buildInventoryScript({ secret, rootFolderIds: roots() });
                    }, true);
                    step(c.permissionShow);
                    step(c.permissionPaste);
                    el.createEl('p', { text: c.permissionWhy });
                    addCopyButton(el, t, c.copyPermissions, c.permissionsCopied, () => buildScriptManifest({ drive: true }), true);
                    for (const line of [c.scriptStep3, c.scriptStep4, c.scriptStep5]) step(line);
                },
            },
            {
                id: 'connect',
                title: c.stepConnect,
                validate: () => {
                    const v = validateScriptUrl(draft.scriptUrl);
                    return v.ok ? ok(undefined) : err(v.error);
                },
                render: (el) => {
                    addLinkBox(el, c.scriptUrlName, c.scriptUrlName, draft.scriptUrl, (v) => { draft.scriptUrl = v.trim(); }, c.scriptUrlDesc);
                    const line = el.createDiv({ cls: 'setting-item-description', attr: { role: 'status' } });
                    line.setText(draft.connectionLine);
                    new Setting(el).addButton((b) => b.setButtonText(c.testConnection).onClick(() => {
                        detach(plugin, async () => {
                            line.setText(c.testing);
                            const secret = await getInventorySecret(plugin);
                            const urlOk = validateScriptUrl(draft.scriptUrl);
                            const key = inventoryConfigKey(draft.scriptUrl, [...s.cloudInventoryPairs, draftPair()]);
                            const fail = (code: string): void => {
                                draft.connection = toTestResult(key, null, new Date().toISOString());
                                draft.connectionLine = formatGuidance(describeError(t, code));
                                line.setText(draft.connectionLine);
                            };
                            if (!secret) return fail('no-secret');
                            if (!urlOk.ok) return fail(urlOk.error);
                            const res = await testConnection({ url: draft.scriptUrl, secret, roots: roots(), folderId: draft.driveFolderId });
                            if (!res.ok) return fail(res.error);
                            draft.connection = toTestResult(key, res.value, new Date().toISOString());
                            draft.connectionLine = res.value.folderName ? c.connected.replace('{folder}', res.value.folderName) : c.connectedNoFolder;
                            line.setText(draft.connectionLine);
                        }, (message) => { draft.connectionLine = message; line.setText(message); });
                    }));
                },
            },
            {
                id: 'preview',
                title: c.stepPreview,
                leave: () => {
                    // A finished read is kept for Finish; a running one is stopped.
                    stopPreview();
                },
                render: (el) => {
                    const where = hubNotePath(draftPair(), s.protectedFolders);
                    if (where.ok) el.createEl('p', { text: c.previewWhere.replace('{path}', where.value) });
                    const status = el.createDiv({ cls: 'setting-item-description', attr: { role: 'status' } });
                    const box = el.createDiv({ cls: 'ai-organiser-inventory-preview' });
                    let stopButton: HTMLElement | null = null;
                    const reading = (on: boolean): void => { stopButton?.toggleClass('is-hidden', !on); };
                    const say = (text: string): void => { status.setText(text); box.empty(); };
                    const fail = (code: string): void => say(formatGuidance(describeError(t, code)));
                    const show = async (job: ListingJob): Promise<void> => {
                        const listing = await job.result;
                        // Replaced by a newer preview: that one draws.
                        if (draft.job !== job) return;
                        reading(false);
                        if (listing.status === 'failed') {
                            if (listing.error === 'cancelled') say(c.readingStopped);
                            else fail(listing.error ?? 'script-drive-error');
                            return;
                        }
                        const planned = await planPair(plugin, draftPair(), listing, new Date().toISOString());
                        if (!planned.ok) { fail(planned.error); return; }
                        say(listing.status === 'truncated' ? c.blockTruncated : '');
                        renderPreviewTable(plugin, box, listing);
                    };
                    new Setting(el)
                        .addButton((b) => b.setButtonText(c.previewButton).onClick(() => {
                            detach(plugin, async () => {
                                stopPreview();
                                const run = draft.previewRun;
                                say(countsLine(plugin, 0, 0));
                                const secret = await getInventorySecret(plugin);
                                if (run !== draft.previewRun) return;
                                if (!secret) { fail('no-secret'); return; }
                                const job = readFolder(plugin, secret, draftPair(), draft.scriptUrl);
                                draft.job = job;
                                reading(true);
                                draft.unwatch = job.watch((folders, files) => { if (draft.job === job && job.state() === 'running') status.setText(countsLine(plugin, folders, files)); });
                                await show(job);
                            }, say);
                        }))
                        .addButton((b) => {
                            b.setButtonText(c.stopReading).onClick(() => { draft.job?.cancel(); reading(false); say(c.readingStopped); });
                            stopButton = b.buttonEl;
                            reading(false);
                        });
                    // Coming back to this step shows the read that is still good.
                    if (draft.job?.reusableFor(listingKey(draft.scriptUrl, draft.driveFolderId))) void show(draft.job);
                    new Setting(el).setName(c.createHub).addToggle((tg) => tg.setValue(draft.createNow).onChange((v) => { draft.createNow = v; }));
                },
            },
        ],
        onCancel: stopPreview,
        onFinish: async (): Promise<Result<void>> => {
            const pair: CloudInventoryPair = { ...draftPair(), id: newPairId() };
            const existing = s.cloudInventoryPairs.find((p) => p.driveFolderId === pair.driveFolderId && p.vaultFolder === pair.vaultFolder);
            if (!existing) s.cloudInventoryPairs = [...s.cloudInventoryPairs, pair];
            s.cloudInventoryScriptUrl = draft.scriptUrl;
            const finalKey = inventoryConfigKey(draft.scriptUrl, s.cloudInventoryPairs);
            // A test made in this wizard counts if it matches the final configuration; otherwise an earlier test
            // that still matches it stays (reviewing an unchanged setup must not make it look unverified).
            const fresh = draft.connection && draft.connection.configHash === finalKey ? draft.connection : null;
            s.cloudInventoryLastTest = fresh ?? (s.cloudInventoryLastTest?.configHash === finalKey ? s.cloudInventoryLastTest : null);
            s.featureSetupCompletedAt['cloud-inventory'] = new Date().toISOString();
            // The read leaves the window before anything is awaited, so closing the window does not stop it.
            const job = draft.job;
            draft.job = null;
            stopFollowing();
            let taken = false;
            try {
                await plugin.saveSettings();
                onDone?.();
                if (draft.createNow) {
                    const mine = s.cloudInventoryPairs.find((p) => p.driveFolderId === pair.driveFolderId && p.vaultFolder === pair.vaultFolder);
                    if (mine) {
                        taken = true;
                        detach(plugin, async () => { await runRefresh(plugin, [mine.id], job ?? undefined); });
                    }
                }
            } finally {
                if (!taken) job?.cancel();
            }
            return ok(undefined);
        },
    }).open();
}

export function registerCloudInventoryCommands(plugin: AIOrganiserPlugin): void {
    const t = plugin.t;
    plugin.addCommand({ id: 'refresh-cloud-inventories', name: actionName(t, 'refresh-cloud-inventories'), icon: actionIcon('refresh-cloud-inventories'), callback: () => { detach(plugin, async () => { await runRefresh(plugin); }); } });
    plugin.addCommand({ id: 'check-cloud-inventories', name: actionName(t, 'check-cloud-inventories'), icon: actionIcon('check-cloud-inventories'), callback: () => { detach(plugin, () => runCheck(plugin)); } });
    plugin.addCommand({ id: 'setup-cloud-inventory', name: actionName(t, 'setup-cloud-inventory'), icon: actionIcon('setup-cloud-inventory'), callback: () => openCloudInventorySetup(plugin) });
}
