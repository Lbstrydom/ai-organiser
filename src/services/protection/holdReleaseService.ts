/**
 * Acts on releasable holds (feature `folder-holds`): releases folders whose date has passed or whose
 * project is finished, and answers the "still needed?" review. Every change goes through the protected
 * folder queue and re-checks the hold's revision there, so an action taken on stale information does nothing.
 */
import { Notice } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { applyProtectedFolders } from '../../commands/protectedFolderCommands';
import {
    holdKey, isDueForReview, newHold, normaliseFolderHolds, readableDate, releaseReason, type FolderHold, type ReleaseReason,
} from '../../core/folderHolds';
import { isProtectionPaused, resolveProtectedFolders } from '../../core/protectedPaths';
import { Result, err, ok } from '../../core/result';
import { isFeatureEnabled } from '../featureService';
import { getProjectService } from '../projects/projectService';
import { logger } from '../../utils/logger';

export const holdsActive = (plugin: AIOrganiserPlugin): boolean => isFeatureEnabled(plugin.settings, 'folder-holds');

export interface HeldFolder {
    folder: string;
    hold: FolderHold | null;
}

/** Every protected folder with its hold, if it has one. */
export function heldFolders(plugin: AIOrganiserPlugin): HeldFolder[] {
    return resolveProtectedFolders(plugin.settings).map((folder) => ({ folder, hold: plugin.settings.folderHolds[holdKey(folder)] ?? null }));
}

export function foldersDueForReview(plugin: AIOrganiserPlugin, now: Date = new Date()): Array<{ folder: string; hold: FolderHold }> {
    if (!holdsActive(plugin) || isProtectionPaused(plugin.settings)) return [];
    return heldFolders(plugin).filter((h): h is { folder: string; hold: FolderHold } => h.hold !== null && isDueForReview(h.hold, now));
}

/** The linked project's note name, or a plain stand-in when it cannot be resolved. */
export function holdProjectName(plugin: AIOrganiserPlugin, projectId: string): string {
    const found = getProjectService(plugin)?.resolveProject(projectId);
    return found?.ok ? found.value.notePath.replace(/^.*\//, '').replace(/\.md$/i, '') : plugin.t.protectedFolders.unknownProject;
}

/** When the folder is released, in words. With two conditions the first one reached releases it. */
export function holdEndText(plugin: AIOrganiserPlugin, hold: { until?: string; projectId?: string } | null, whenNone: string): string {
    const t = plugin.t.protectedFolders;
    const date = hold?.until ? t.endsOnDate.replace('{date}', () => readableDate(hold.until!)) : '';
    const project = hold?.projectId ? t.endsWithProject.replace('{project}', () => holdProjectName(plugin, hold.projectId!)) : '';
    if (date && project) return t.endsEither.replace('{first}', () => date).replace('{second}', () => project);
    return date || project || whenNone;
}

/**
 * Protect a folder with an optional end. Protecting an already protected folder replaces its end, keeps
 * the day it started and counts as a review. A change passes `seen`, the revision it was shown ('' for a
 * folder with no hold): if the hold or the folder has changed since, nothing is written.
 */
export async function protectWithHold(
    plugin: AIOrganiserPlugin, folder: string, end: { until?: string; projectId?: string }, now: Date = new Date(), seen?: string,
): Promise<Result<void>> {
    const key = holdKey(folder);
    let stale = false;
    const res = await applyProtectedFolders(
        plugin,
        (current) => {
            const listed = current.some((f) => holdKey(f) === key);
            stale = seen !== undefined && (!listed || (plugin.settings.folderHolds[key]?.revision ?? '') !== seen);
            return listed || stale ? current : [...current, folder];
        },
        (settings) => {
            if (stale) return;
            const before = settings.folderHolds[key];
            const next = newHold(now, end);
            settings.folderHolds = {
                ...settings.folderHolds,
                [key]: before ? { ...next, createdAt: before.createdAt, reviewedAt: now.toISOString() } : next,
            };
        },
    );
    return res.ok && stale ? err(plugin.t.protectedFolders.holdChanged) : res;
}

/**
 * Release a folder only if its hold is still the one the caller saw. `ok(false)` when it has changed.
 * `stillAllowed` is asked inside the queue, so anything that changed while the update waited counts.
 */
async function releaseIfUnchanged(plugin: AIOrganiserPlugin, folder: string, revision: string, stillAllowed: () => boolean = () => true): Promise<Result<boolean>> {
    const key = holdKey(folder);
    let matched = false;
    const res = await applyProtectedFolders(plugin, (current) => {
        matched = plugin.settings.folderHolds[key]?.revision === revision && stillAllowed();
        return matched ? current.filter((f) => holdKey(f) !== key) : current;
    });
    return res.ok ? ok(matched) : err(res.error);
}

/** "Keep": restart the review clock. `ok(false)` when the hold has changed since it was shown. */
export async function keepHold(plugin: AIOrganiserPlugin, folder: string, revision: string, now: Date = new Date()): Promise<Result<boolean>> {
    const key = holdKey(folder);
    let matched = false;
    const res = await applyProtectedFolders(plugin, (current) => current, (settings) => {
        const hold = settings.folderHolds[key];
        matched = hold?.revision === revision;
        if (matched) settings.folderHolds = { ...settings.folderHolds, [key]: { ...hold, revision: crypto.randomUUID(), reviewedAt: now.toISOString() } };
    });
    return res.ok ? ok(matched) : err(res.error);
}

export const releaseReviewed = (plugin: AIOrganiserPlugin, folder: string, revision: string): Promise<Result<boolean>> =>
    releaseIfUnchanged(plugin, folder, revision);

interface StoredProtection {
    protectedFolders?: unknown;
    folderHolds?: unknown;
    protectedListUnreadable?: unknown;
    protectedListRejected?: unknown;
}

/** The protected folders, hold revisions and recovery state as one comparable string. */
function protectionSnapshot(source: StoredProtection | null): string {
    const folders = resolveProtectedFolders(source as Parameters<typeof resolveProtectedFolders>[0]).map(holdKey).sort();
    const holds = Object.entries(normaliseFolderHolds(source?.folderHolds)).map(([key, hold]) => [key, hold.revision]).sort();
    return JSON.stringify([folders, holds, source?.protectedListUnreadable === true, Boolean(source?.protectedListRejected)]);
}

/**
 * False when the stored protection differs from memory in any way (another device added, removed or changed
 * a hold) or cannot be read. An automatic pass then writes nothing: any save would put the older copy back.
 */
async function storedProtectionAgrees(plugin: AIOrganiserPlugin): Promise<boolean> {
    try {
        const stored = await plugin.loadData() as StoredProtection | null;
        return protectionSnapshot(stored) === protectionSnapshot(plugin.settings);
    } catch (e) {
        logger.warn('Protected', 'Could not re-read the stored holds; keeping them', e);
        return false;
    }
}

/** Start the review clock for protected folders that have no metadata yet. */
async function stampMissing(plugin: AIOrganiserPlugin, now: Date): Promise<void> {
    if (heldFolders(plugin).every((h) => h.hold !== null)) return;
    const res = await applyProtectedFolders(plugin, (current) => current, (settings) => {
        const next = { ...settings.folderHolds };
        for (const folder of resolveProtectedFolders(settings)) next[holdKey(folder)] ??= newHold(now);
        settings.folderHolds = next;
    });
    if (!res.ok) logger.warn('Protected', 'Could not start the review clock', res.error);
}

export interface Released { folder: string; reason: ReleaseReason }

let running: Promise<Released[]> | null = null;

/** Release every hold that is over. Single-flight; does nothing while off or while the list is unreadable. */
export function evaluateHolds(plugin: AIOrganiserPlugin, now: Date = new Date()): Promise<Released[]> {
    running ??= evaluateNow(plugin, now).finally(() => { running = null; });
    return running;
}

async function evaluateNow(plugin: AIOrganiserPlugin, now: Date): Promise<Released[]> {
    const released: Released[] = [];
    if (!holdsActive(plugin) || isProtectionPaused(plugin.settings)) return released;
    try {
        if (!await storedProtectionAgrees(plugin)) return released;
        await stampMissing(plugin, now);
        const held = heldFolders(plugin);
        const projects = held.some((h) => h.hold?.projectId) ? getProjectService(plugin) : null;
        const statusOf = (projectId: string): string | undefined => {
            const found = projects?.resolveProject(projectId);
            return found?.ok ? found.value.status : undefined;
        };
        for (const { folder, hold } of held) {
            const reason = hold ? releaseReason(hold, now, statusOf) : null;
            if (!hold || !reason) continue;
            const res = await releaseIfUnchanged(plugin, folder, hold.revision,
                () => holdsActive(plugin) && !isProtectionPaused(plugin.settings) && releaseReason(hold, now, statusOf) !== null);
            if (!res.ok || !res.value) continue;
            released.push({ folder, reason });
            const t = plugin.t.protectedFolders;
            new Notice((reason === 'date' ? t.releasedByDate : t.releasedByProject).replace('{folder}', folder), 10000);
        }
    } catch (e) {
        logger.error('Protected', 'Could not check folder holds', e);
    }
    return released;
}

/** Hourly, at startup and shortly after a note's properties change (a project may have been marked done). */
export function registerHoldRelease(plugin: AIOrganiserPlugin): void {
    let timer: number | null = null;
    const soon = (): void => {
        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(() => { timer = null; void evaluateHolds(plugin); }, 3000);
    };
    plugin.registerInterval(window.setInterval(() => { void evaluateHolds(plugin); }, 3_600_000));
    plugin.registerEvent(plugin.app.metadataCache.on('changed', () => {
        if (holdsActive(plugin) && Object.values(plugin.settings.folderHolds).some((h) => h.projectId)) soon();
    }));
    plugin.register(() => { if (timer !== null) window.clearTimeout(timer); });
    plugin.app.workspace.onLayoutReady(soon);
}
