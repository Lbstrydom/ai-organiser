/**
 * The live side of the cascading menu: facts about the clicked file, and whether and how an
 * action can run on it. The decisions themselves are in `menuPlan.ts`.
 *
 * The open file has one source, `workspace.getActiveFile()`. While another leaf has focus (the
 * file list), Obsidian still names that file but has no active editor, so a command that needs
 * the note's view would say "open a note". Here such a command is judged on the note's own view,
 * and that view gets the focus before the command runs.
 */
import { inInbox } from '../core/inboxScope';
import { actionsToReview } from '../services/meetingPipeline/reviewModel';
import type { App, CachedMetadata, TFile, WorkspaceLeaf } from 'obsidian';
import { getNewsletterOutputFullPath, type AIOrganiserSettings } from '../core/settings';
import type { ActionDef } from '../core/actionRegistry';
import type { ContextRole } from '../core/contextResolver';
import type { MenuFact } from '../core/menuGroups';
import { isFeatureEnabled } from '../services/featureService';
import { isPeopleFile } from '../core/peopleFiles';
import { inAnyFolder } from '../core/protectedPaths';
import { hasHandoffHeading } from '../services/filing/inboxScan';
import { FOR_MEETING_KEY } from '../services/meetingPipeline/join/placeholders';
import { meetingIdentityOf } from '../services/meetingPipeline/meetingClaim';
import { raiseAvailable } from '../services/rhythm/raiseChoices';
import type { NoteTextMarks } from '../services/textMarks';
import { isReadSignalEnabled } from '../services/newsletter/newsletterMemoryPolicy';
import { digestBucketForPath } from '../services/newsletter/newsletterService';
import { parseEpisodeFrontmatter } from '../services/newsletter/catchUp/catchUpCoverage';
import type { MenuContribution, MenuPorts, Missing } from './menuPlan';
import type { MenuTarget } from './pluginMenu';

interface NoteView { file?: TFile | null; getMode?: () => string }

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

/** The registered command, when all it needs is its note: one that asks more questions first (a check of its own) is judged on the open note only. */
function plainCommand(app: App, id: string): RegisteredCommand | null {
    const manager = (app as unknown as { commands?: { commands?: Record<string, RegisteredCommand | undefined> } }).commands;
    const command = manager?.commands?.[`ai-organiser:${id}`];
    return command && (typeof command.editorCallback === 'function' || (typeof command.callback === 'function' && !command.checkCallback && !command.editorCheckCallback)) ? command : null;
}
export const canOpenFor = (app: App, id: string): boolean => plainCommand(app, id) !== null;
/** The command works only while its note is being edited. */
export const needsEditing = (app: App, id: string): boolean => typeof plainCommand(app, id)?.editorCallback === 'function';

/** What the metadata cache and the path do not say. */
export interface NoteKnowledge {
    /** Remembered from when the note was opened or changed (src/services/textMarks.ts); null while not known. */
    readonly marks: NoteTextMarks | null;
    /** Its speakers still have to be named, on this computer. */
    readonly namesWaiting: boolean;
}
const NOTHING_KNOWN: NoteKnowledge = { marks: null, namesWaiting: false };

/** A note without text: nothing in it, or its properties and at most a title. While Obsidian has not read it, only an empty file counts. */
export function isEmptyNote(file: TFile, cache: CachedMetadata | null): boolean {
    if (file.stat?.size === 0) return true;
    if (!cache) return false;
    const parts = (cache.sections ?? []).filter((s) => s.type !== 'yaml');
    // Only spaces: Obsidian has read it and found no section, which a note with any text always has
    return parts.length === 0 || (parts.length === 1 && parts[0].type === 'heading');
}

/** A folder's one fact: it is an inbox folder, or stands in one. */
export const folderFactsOf = (settings: AIOrganiserSettings, path: string): Set<MenuFact> =>
    new Set<MenuFact>(inInbox(settings, path) ? ['inbox'] : []);

/** What the clicked file is, by the same tests the commands use. No file is read here: a menu opens at once, whatever the note's length. */
export function menuFactsOf(app: App, settings: AIOrganiserSettings, file: TFile, roles: readonly ContextRole[], known: NoteKnowledge = NOTHING_KNOWN): Set<MenuFact> {
    const facts = new Set<MenuFact>();
    if (roles.includes('audio')) facts.add('audio');
    if (file.extension.toLowerCase() === 'mp3') facts.add('mp3');
    if (roles.includes('image')) facts.add('picture');
    if (roles.includes('pdf')) facts.add('pdf');
    if (roles.includes('canvas')) facts.add('canvas');
    if (file.extension.toLowerCase() !== 'md') return facts;
    facts.add('note');
    facts.add(roles.includes('project') ? 'project' : 'adoptable');
    if (roles.includes('minutes')) facts.add('minutes');
    if (inInbox(settings, file.path)) facts.add('inbox');
    const cache = app.metadataCache.getFileCache(file);
    const frontmatter = (cache?.frontmatter ?? {}) as Record<string, unknown>;
    if (meetingIdentityOf(frontmatter) !== null) {
        facts.add('meeting');
        if (known.namesWaiting) facts.add('names-waiting');
        if (actionsToReview(frontmatter)) facts.add('actions-pending');
    }
    if (frontmatter[FOR_MEETING_KEY] === true) facts.add('coming-meeting');
    if (parseEpisodeFrontmatter(frontmatter, file.path) !== null) facts.add('episode');
    if (isFeatureEnabled(settings, 'newsletter') && isReadSignalEnabled(settings)
        && digestBucketForPath(getNewsletterOutputFullPath(settings), file.path) !== null) facts.add('brief');
    if (hasHandoffHeading(cache?.headings)) facts.add('handback');
    if (raiseAvailable(settings) && !isPeopleFile(file.path) && inAnyFolder(file.path, [settings.peopleNotesFolder])) facts.add('person');
    if (isEmptyNote(file, cache)) facts.add('empty');
    if (known.marks?.webLinks) facts.add('web-links');
    if (known.marks?.sources) facts.add('sources');
    if (known.marks?.storyline) facts.add('storyline');
    if (known.marks?.mostlyLink) facts.add('mostly-link');
    if (known.marks?.video) facts.add('video');
    return facts;
}

/** What the ports need from the plugin itself. */
export interface MenuHost {
    readonly app: App;
    readonly settings: AIOrganiserSettings;
    /** Feature on, right platform, and what the vault itself must have. */
    offered: (def: ActionDef, facts: ReadonlySet<MenuFact>) => boolean;
    missing: (id: string, facts: ReadonlySet<MenuFact>) => Missing | null;
    onComputer: (id: string) => boolean;
    /** The name in the menu; null when it has none of its own there. */
    rowName: (id: string, facts: ReadonlySet<MenuFact>, target: MenuTarget | null) => string | null;
    label: (id: string) => string;
    rolesOf: (file: TFile) => readonly ContextRole[];
    knowledgeOf: (file: TFile) => NoteKnowledge;
    readonly touch: boolean;
    /** The action has a handler of its own that takes this file. */
    acceptsFile: (id: string, file: TFile) => boolean;
    runOnFile: (id: string, file: TFile) => void;
    /** Runs on the open note only while it is still `file` (and the selection unchanged). */
    runOnOpen: (id: string, file: TFile, selection?: string) => void;
    runOpening: (id: string, file: TFile) => void;
    runCommand: (id: string) => void;
    /** Say that what was offered no longer fits. */
    stale: () => void;
}

/** The live ports for one target; `null` is the ribbon with no file open. */
export function menuPortsFor(host: MenuHost, target: MenuTarget | null, contributions: readonly MenuContribution[]): MenuPorts {
    const { app } = host;
    const file = target?.kind === 'file' || target?.kind === 'editor' ? target.file : null;
    const selection = target?.kind === 'editor' ? target.selection : undefined;
    const facts = file ? menuFactsOf(app, host.settings, file, host.rolesOf(file), host.knowledgeOf(file))
        : target?.kind === 'folder' ? folderFactsOf(host.settings, target.folder.path) : new Set<MenuFact>();
    return {
        kind: target?.kind ?? 'none',
        facts,
        marked: (selection ?? '').trim() !== '',
        touch: host.touch,
        isOpenFile: file !== null && app.workspace.getActiveFile() === file,
        contributions,
        offered: (def) => host.offered(def, facts),
        missing: (id) => host.missing(id, facts),
        onComputer: host.onComputer,
        rowName: (id) => host.rowName(id, facts, target),
        commandReady: (id) => commandReady(app, id),
        acceptsFile: (id) => file !== null && host.acceptsFile(id, file),
        label: (def) => host.rowName(def.id, facts, target) ?? host.label(def.id),
        runOnFile: (id) => { if (file) host.runOnFile(id, file); },
        canOpenFor: (id) => canOpenFor(app, id),
        runOpening: (id) => { if (file) host.runOpening(id, file); },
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
