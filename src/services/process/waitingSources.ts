/**
 * The readers behind the waiting store: one pass over the metadata cache for meetings, the owners' own state for the rest. Nothing
 * here starts a provider call or a Google call, claims a role, or reads a vault file: opening the page only looks.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { getCaptureController } from '../../commands/captureInboxCommands';
import { isInsideOrEqual, normalisePath, resolveProtectedFolders } from '../../core/protectedPaths';
import { ok } from '../../core/result';
import { isFeatureEnabled } from '../featureService';
import { handbackActive } from '../aiWorkspaces/handbackService';
import { plaudImportActive, meetingNamesActive } from '../plaudImport/plaudGate';
import { isUnderWay } from '../meetingPipeline/processingJournal';
import { meetingGuardPolicy } from '../meetingPipeline/meetingPolicy';
import { queueCounts } from '../captureInbox/captureQueueModel';
import { captureItems, handbackItems, heldItems, newHandbackItems, projectProcess, type ProcessAdapter } from './processProjection';
import { collectMeetingNotes, meetingItems, recordingItems } from './waitingModel';
import type { WaitingRead } from './waitingStore';

/** The review's own folder guard, by path only (tags, properties and terms need the text, which the page never reads). */
function pathExcluder(plugin: AIOrganiserPlugin): (path: string) => boolean {
    const policy = meetingGuardPolicy(plugin);
    const protectedFolders = resolveProtectedFolders(policy.protectedFolders);
    const excluded = policy.excludedFolders.map(normalisePath).filter(Boolean);
    return (path) => {
        const norm = normalisePath(path);
        return protectedFolders.some((f) => isInsideOrEqual(norm, f)) || excluded.some((f) => isInsideOrEqual(norm, f));
    };
}

/** Notes in the inbox folders whose headings include a Handoff section (from the metadata cache: no file is read). */
function inboxHandbacks(plugin: AIOrganiserPlugin): Array<{ path: string }> {
    const folders = plugin.settings.sweepInboxFolders.map(normalisePath).filter(Boolean);
    if (folders.length === 0) return [];
    const { vault, metadataCache } = plugin.app;
    return vault.getMarkdownFiles()
        .filter((f) => folders.some((folder) => isInsideOrEqual(normalisePath(f.path), folder)))
        .filter((f) => (metadataCache.getFileCache(f)?.headings ?? []).some((h) => h.level <= 3 && h.heading.trim().toLowerCase() === 'handoff'))
        .map((f) => ({ path: f.path }));
}

export async function readWaiting(plugin: AIOrganiserPlugin): Promise<WaitingRead> {
    const s = plugin.settings;
    const t = plugin.t;
    const runtime = plugin.plaudImport;
    const plaud = plaudImportActive(s) && runtime !== null;
    const status = plaud ? runtime.checkStatus() : null;
    const signedOut = plaud && s.plaudAutoCheck && status?.code === 'plaud-signed-out';
    const newRecordings = plaud && s.plaudAutoCheck && !signedOut ? status?.newCount ?? 0 : 0;
    const processing = plaud ? runtime.processing.entries().filter((e) => isUnderWay(e)).length : 0;
    const ctl = isFeatureEnabled(s, 'capture-inbox') ? getCaptureController(plugin) : null;

    const adapters: ProcessAdapter[] = [];
    if (plaud) adapters.push({ group: 'recordings', read: () => ok(recordingItems({ newCount: newRecordings, signedOut, text: { newRecordings: t.process.recordingsNew, signedOut: t.process.recordingsSignedOut } })) });
    if (plaud) {
        adapters.push({
            group: 'meetings',
            read: () => {
                const names = runtime.names;
                const excluded = pathExcluder(plugin);
                // A meeting whose note sits where the review does not look is left out of both sources.
                const namesRows = (names && (meetingNamesActive(s) || names.isStarted()) ? names.list() : []).filter((r) => r.notePath === null || !excluded(r.notePath));
                const { vault, metadataCache } = plugin.app;
                const notes = collectMeetingNotes(
                    vault.getMarkdownFiles().map((file) => ({ path: file.path, basename: file.basename, ctime: file.stat.ctime, file })),
                    (f) => metadataCache.getFileCache(f.file)?.frontmatter as Record<string, unknown> | undefined,
                    excluded,
                );
                return ok(meetingItems({ notes, names: namesRows, text: { states: t.meetingNames.states, actionsWaiting: t.process.meetingActionsWaiting, sharedId: t.process.meetingSharedId } }));
            },
        });
    }
    if (ctl) adapters.push({ group: 'captures', read: () => ok(captureItems(ctl.store.get(), Date.now(), ctl.stabilityMs())) });
    if (handbackActive(plugin)) adapters.push({ group: 'handbacks', read: () => ok([...handbackItems(s.aiHandbacks, (p) => plugin.app.vault.getAbstractFileByPath(p) instanceof TFile), ...newHandbackItems(inboxHandbacks(plugin), s.aiHandbacks)]) });
    // Held rows are about the Google export and their Retry is its command, so the group exists only while that export does.
    if (isFeatureEnabled(s, 'google-tasks-export')) adapters.push({ group: 'held', read: () => ok(heldItems(s.sweepApprovals)) });

    return { groups: await projectProcess(adapters), newRecordings, processing, reading: ctl ? queueCounts(ctl.store.get()).waiting : 0, signedOut };
}
