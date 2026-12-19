/**
 * What the filing window knows about one note, gathered from the metadata cache and the plugin's settings (no note is read): the folders it may
 * go to, the archive, the project's folder, and where earlier meetings were filed. The window hands the result to `planFiling`.
 */
import type { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { normalisePath, isInsideOrEqual } from '../../core/protectedPaths';
import { normaliseParaRoots } from '../projects/paraRoots';
import { getProjectService } from '../projects/projectService';
import { filingFoldersFor, pluginArchiveFolder } from '../inboxSweep/sweepFiling';
import { isPeopleFile } from '../../core/peopleFiles';
import type { PlanInput } from './filingChoices';

const MAX_EARLIER = 300;

export function planInputFor(plugin: AIOrganiserPlugin, file: TFile, now: number = Date.now()): PlanInput {
    const { vault, metadataCache } = plugin.app;
    const fm = metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
    const roots = normaliseParaRoots(plugin.settings.paraRoots);
    const folders = filingFoldersFor(plugin);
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
