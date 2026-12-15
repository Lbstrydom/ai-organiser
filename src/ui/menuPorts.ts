/**
 * The live side of the cascading menu: facts about the clicked file, and whether and how an
 * action can run on it. The decisions themselves are in `menuPlan.ts`.
 *
 * The open file has one source, `workspace.getActiveFile()`. While another leaf has focus (the
 * file list), Obsidian still names that file but has no active editor, so a command that needs
 * the note's view would say "open a note". Here such a command is judged on the note's own view,
 * and that view gets the focus before the command runs.
 */
import type { App, TFile, WorkspaceLeaf } from 'obsidian';
import { getNewsletterOutputFullPath, type AIOrganiserSettings } from '../core/settings';
import type { ActionDef } from '../core/actionRegistry';
import { acceptsTarget } from '../services/actionRunner';
import type { ContextRole } from '../core/contextResolver';
import type { MenuFact } from '../core/menuGroups';
import { isFeatureEnabled } from '../services/featureService';
import { HANDOFF_HEADING } from '../services/aiWorkspaces/handoffGrammar';
import { isStorylineNote } from '../services/chat/storylineNote';
import { meetingIdentityOf } from '../services/meetingPipeline/meetingClaim';
import { isReadSignalEnabled } from '../services/newsletter/newsletterMemoryPolicy';
import { digestBucketForPath } from '../services/newsletter/newsletterService';
import { parseEpisodeFrontmatter } from '../services/newsletter/catchUp/catchUpCoverage';
import type { MenuContribution, MenuPorts } from './menuPlan';
import type { MenuTarget } from './pluginMenu';

interface NoteView { file?: TFile | null; editor?: { getValue: () => string }; getMode?: () => string }

/** The leaf that shows the open file, when it is the last one used. */
function openLeaf(app: App): WorkspaceLeaf | null {
    const file = app.workspace.getActiveFile();
    const leaf = app.workspace.getMostRecentLeaf();
    return file && leaf && (leaf.view as unknown as NoteView).file === file ? leaf : null;
}

/** Give the open note the focus when another leaf (the file list) has it. */
export function focusOpenNote(app: App): void {
    if (app.workspace.activeEditor) return;
    const leaf = openLeaf(app);
    if (leaf) app.workspace.setActiveLeaf(leaf, { focus: true });
}

interface RegisteredCommand {
    callback?: unknown;
    checkCallback?: (checking: boolean) => unknown;
    editorCallback?: unknown;
    editorCheckCallback?: unknown;
}

/**
 * Can this command run now? The only reader of Obsidian's undocumented command manager here, and
 * it fails closed: an unregistered command (a feature turned on without a reload), an unknown
 * shape or a throwing check is "no". The item is then missing from the menu and still in the picker.
 */
export function commandReady(app: App, id: string): boolean {
    const manager = (app as unknown as { commands?: { commands?: Record<string, RegisteredCommand | undefined> } }).commands;
    const command = manager?.commands?.[`ai-organiser:${id}`];
    if (!command) return false;
    try {
        if (command.editorCallback && !app.workspace.activeEditor) {
            const view = openLeaf(app)?.view as unknown as NoteView | undefined;
            return view?.getMode?.() === 'source';
        }
        if (typeof command.checkCallback === 'function') return !!command.checkCallback(true);
        return typeof command.callback === 'function' && !command.editorCallback && !command.editorCheckCallback;
    } catch {
        return false;
    }
}

/** What the clicked file is, by the same tests the commands use. */
export function menuFactsOf(app: App, settings: AIOrganiserSettings, file: TFile, roles: readonly ContextRole[]): Set<MenuFact> {
    const facts = new Set<MenuFact>();
    if (roles.includes('audio')) facts.add('audio');
    if (file.extension.toLowerCase() === 'mp3') facts.add('mp3');
    if (file.extension.toLowerCase() !== 'md') return facts;
    facts.add('note');
    facts.add(roles.includes('project') ? 'project' : 'adoptable');
    if (roles.includes('minutes')) facts.add('minutes');
    const cache = app.metadataCache.getFileCache(file);
    const frontmatter = (cache?.frontmatter ?? {}) as Record<string, unknown>;
    if (meetingIdentityOf(frontmatter) !== null) facts.add('meeting');
    if (parseEpisodeFrontmatter(frontmatter, file.path) !== null) facts.add('episode');
    if (isFeatureEnabled(settings, 'newsletter') && isReadSignalEnabled(settings)
        && digestBucketForPath(getNewsletterOutputFullPath(settings), file.path) !== null) facts.add('brief');
    if (cache?.headings?.some((h) => h.level <= 3 && h.heading.trim().toLowerCase() === HANDOFF_HEADING.toLowerCase())) facts.add('handback');
    const view = app.workspace.getActiveFile() === file ? openLeaf(app)?.view as unknown as NoteView | undefined : undefined;
    const text = view?.editor?.getValue() ?? '';
    if (/https?:\/\//.test(text)) facts.add('web-links');
    if (isStorylineNote(text)) facts.add('storyline');
    return facts;
}

/** What the ports need from the plugin itself. */
export interface MenuHost {
    readonly app: App;
    readonly settings: AIOrganiserSettings;
    /** Feature on, right platform, and what the vault itself must have. */
    offered: (def: ActionDef) => boolean;
    label: (id: string) => string;
    rolesOf: (file: TFile) => readonly ContextRole[];
    runOnFile: (id: string, file: TFile) => void;
    /** Runs on the open note only while it is still `file` (and the selection unchanged). */
    runOnOpen: (id: string, file: TFile, selection?: string) => void;
    runCommand: (id: string) => void;
    /** Say that what was offered no longer fits. */
    stale: () => void;
}

/** The live ports for one target; `null` is the ribbon with no file open. */
export function menuPortsFor(host: MenuHost, target: MenuTarget | null, contributions: readonly MenuContribution[]): MenuPorts {
    const { app } = host;
    const file = target?.kind === 'file' || target?.kind === 'editor' ? target.file : null;
    const selection = target?.kind === 'editor' ? target.selection : undefined;
    return {
        kind: target?.kind ?? 'none',
        facts: file ? menuFactsOf(app, host.settings, file, host.rolesOf(file)) : new Set(),
        isOpenFile: file !== null && app.workspace.getActiveFile() === file,
        contributions,
        offered: host.offered,
        commandReady: (id) => commandReady(app, id),
        acceptsFile: (id) => acceptsTarget(id, 'file'),
        label: (def) => host.label(def.id),
        runOnFile: (id) => { if (file) host.runOnFile(id, file); },
        runOnOpen: (id) => {
            if (!file) return;
            if (app.workspace.getActiveFile() === file) focusOpenNote(app);
            host.runOnOpen(id, file, selection);
        },
        runCommand: (id, nothingOpen) => {
            if (nothingOpen && app.workspace.getActiveFile()) { host.stale(); return; }
            host.runCommand(id);
        },
    };
}
