/**
 * What the filing window knows about one note, gathered from the metadata cache and the plugin's settings (no note is read): the folders it may
 * go to, the archive, the project's folder, and where earlier meetings were filed. The window hands the result to `planFiling`.
 */
import { listedFolder } from './listedFolders';
import { waitsForDecision } from '../meetingPipeline/reviewModel';
import type { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { normalisePath, isInsideOrEqual } from '../../core/protectedPaths';
import { normaliseParaRoots } from '../projects/paraRoots';
import { getProjectService } from '../projects/projectService';
import { filingFoldersFor, pluginArchiveFolder } from '../inboxSweep/sweepFiling';
import { isPeopleFile } from '../../core/peopleFiles';
import type { PlanInput } from './filingChoices';
import { isPluginOwned, pluginOwnedFolders } from './otherFolders';
import { actionsForWrite } from '../meetingPipeline/meetingActions';
import { isMeetingNote } from '../meetingPipeline/meetingClaim';

const MAX_EARLIER = 300;

export function planInputFor(plugin: AIOrganiserPlugin, file: TFile, now: number = Date.now()): PlanInput {
    const { vault, metadataCache } = plugin.app;
    const fm = metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
    const roots = normaliseParaRoots(plugin.settings.paraRoots);
    // The plugin's own folders are never suggested, nor counted as where earlier meetings were filed.
    const owned = pluginOwnedFolders(plugin);
    const folders = filingFoldersFor(plugin).filter((f) => !isPluginOwned(f, owned) && listedFolder(plugin.settings)(f));
    const archiveRoot = roots.find((r) => r.kind === 'archive');
    const archive = archiveRoot ? normalisePath(archiveRoot.path) : pluginArchiveFolder(plugin.settings);
    const service = getProjectService(plugin);
    const resolved = service?.resolveSourceProject(file.path);
    const project = resolved?.kind === 'project' ? service?.resolveProject(resolved.aioId) : undefined;
    const projectFolder = project?.ok ? normalisePath(project.value.folder) : null;
    const inbox = plugin.settings.sweepInboxFolders.map(normalisePath).filter(Boolean);
    // Earlier meetings: notes with a meeting id that now sit in a folder the window may offer.
    const earlier = vault.getMarkdownFiles()
        .filter((f) => !isPeopleFile(f.path) && metadataCache.getFileCache(f)?.frontmatter?.['aio-meeting-id'] !== undefined)
        .map((f) => ({ title: f.basename, folder: f.path.slice(0, Math.max(0, f.path.lastIndexOf('/'))), mtime: f.stat.mtime }))
        .filter((e) => folders.includes(e.folder) && !inbox.some((i) => isInsideOrEqual(e.folder, i)))
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, MAX_EARLIER);
    return {
        title: file.basename, created: file.stat.ctime, later: fm?.['aio-later'], now,
        projectFolder, earlier, folders, archive,
        undecidedActions: fm?.['aio-actions'] === 'pending',
        haveRoots: roots.some((r) => r.kind !== 'inbox'),
    };
}

/** What a meeting still has open, for two lines of the window. */
export interface Standing {
    /** Actions with no decision yet */
    undecided: number;
    /** Google tasks were made for it and their links carry its path (only with the note-link setting on) */
    sentTasks: boolean;
    /** The note could not be read: the window says so */
    unknown?: true;
}

const NONE: Standing = { undecided: 0, sentTasks: false };

/** Read the note and the actions record. What could not be read (the note, its actions or the decisions) is `unknown` and said; the lines are help, never a gate (the core decides). */
export async function standingFor(plugin: AIOrganiserPlugin, file: TFile): Promise<Standing> {
    const service = plugin.meetingActions;
    if (!service) return NONE;
    let text: string;
    try { text = await plugin.app.vault.cachedRead(file); } catch { return { ...NONE, unknown: true }; }
    const identity = isMeetingNote(text);
    if (!identity) return NONE;
    // Asked of what was handed over, not of the lines: a task keeps its link after its action has left the note
    const sentTasks = linksByPath(plugin.settings.sweepApprovals ?? [], file.path);
    const parsed = actionsForWrite(text, plugin.settings.meetingMyNames ?? [], identity.kind === 'voice');
    if (!parsed.ok) return { undecided: 0, sentTasks, unknown: true };
    const lines = parsed.value.lines.filter((l) => l.blockId);
    if (lines.length === 0) return { undecided: 0, sentTasks };
    const status = await service.lineStatuses(identity.meetingId, lines);
    if (!status.ok) return { undecided: 0, sentTasks, unknown: true };
    let undecided = 0;
    for (const l of lines) {
        const st = status.value.get(l.blockId!);
        // The count the review window shows as "to review": another person's action is not in it.
        if (waitsForDecision(l) && !st?.final) undecided++;
    }
    return { undecided, sentTasks };
}

/**
 * Whether a task that was handed over carries a link to this note by its path: only such a link stops working when the note moves. A link
 * made while filing was on goes by the meeting's id and is found anywhere. What is no longer on record is not warned about.
 */
export function linksByPath(approvals: ReadonlyArray<{ tasks: ReadonlyArray<{ state?: string; attemptedAt?: number; wire?: { notes: string } }> }>, path: string): boolean {
    const end = `&file=${encodeURIComponent(path)}`;
    return approvals.some((a) => a.tasks.some((t) => (t.state === 'exported' || t.attemptedAt !== undefined) && t.wire?.notes.split('\n').some((line) => line.startsWith('obsidian://open?') && line.endsWith(end))));
}
