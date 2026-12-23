/**
 * The plugin's own link, `obsidian://ai-organiser-note`, that a meeting task carries while filing is on. It only reads and opens: a well-formed
 * id, exactly one note with that `aio-meeting-id` opens; none tries the path in the link; several opens nothing and says so.
 * Registered once at load and live only while the Plaud import is on.
 */
import { Notice, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { plaudImportActive } from '../plaudImport/plaudGate';
import { notPeopleFile } from '../../core/peopleFiles';
import { followNoteMove } from './followMove';
import { refreshActionButtons } from '../../ui/meetingActionsButton';
import { noteRenamed } from './renameLog';
import { NAMES_LINK_ACTION } from '../meetingPipeline/namesWaitingBlock';
import { logger } from '../../utils/logger';
import { NOTE_LINK_ACTION, parseNoteLink, resolveNoteLink } from './noteLink';

export function registerNoteLinkHandler(plugin: AIOrganiserPlugin): void {
    plugin.registerObsidianProtocolHandler(NOTE_LINK_ACTION, (params) => {
        if (!plaudImportActive(plugin.settings)) return;
        const link = parseNoteLink(params);
        const t = plugin.t.meetingPipeline;
        if (!link) { new Notice(t.noteLinkInvalid, 8000); return; }
        const { vault, metadataCache, workspace } = plugin.app;
        const notes = vault.getMarkdownFiles().filter(notPeopleFile).flatMap((f) => {
            const fm = metadataCache.getFileCache(f)?.frontmatter;
            // A project's first step links its project note by the project's own id; one note can carry both
            const ids = [fm?.['aio-meeting-id'], fm?.['aio-role'] === 'project' ? fm['aio-id'] : undefined];
            return [...new Set(ids)].flatMap((id) => (typeof id === 'string' ? [{ path: f.path, meetingId: id }] : []));
        });
        const target = resolveNoteLink(link, notes, (p) => vault.getAbstractFileByPath(p) instanceof TFile);
        if (target.kind === 'several') { new Notice(t.noteLinkSeveral, 10000); return; }
        if (target.kind === 'missing') { new Notice(t.noteLinkMissing, 8000); return; }
        // The note itself, never a link text: opening a path that is not there would create a note.
        const found = vault.getAbstractFileByPath(target.path);
        if (found instanceof TFile) void workspace.getLeaf().openFile(found); else new Notice(t.noteLinkMissing, 8000);
    });
}

/**
 * The link in the "Name the speakers" line of a recording that waits (`obsidian://ai-organiser-name-speakers?vault=…&meeting=…`): opens the
 * naming window for that one meeting's note. It only opens a window; an id the names service does not know opens nothing.
 */
export function registerNamesLinkHandler(plugin: AIOrganiserPlugin): void {
    plugin.registerObsidianProtocolHandler(NAMES_LINK_ACTION, (params) => {
        if (!plaudImportActive(plugin.settings) || !plugin.settings.meetingNamesFirst) return;
        const names = plugin.plaudImport?.names;
        const path = typeof params.meeting === 'string' ? names?.notePathOf(params.meeting) : null;
        const file = path ? plugin.app.vault.getAbstractFileByPath(path) : null;
        if (!(file instanceof TFile) || names?.meetingOf(file.path) !== params.meeting) { new Notice(plugin.t.meetingPipeline.noteLinkMissing, 8000); return; }
        void import('../../commands/plaudImportCommands').then((m) => { m.nameMeetingSpeakers(plugin, file); }).catch((e: unknown) => { logger.warn('MeetingPipeline', 'The naming window could not be opened', e); new Notice(plugin.t.meetingPipeline.noteLinkMissing, 8000); });
    });
}

/** Counts every rename of a note, so a filing's Undo can tell that the note was moved again. Cheap and always on. */
export function registerRenameLog(plugin: AIOrganiserPlugin): void {
    plugin.registerEvent(plugin.app.vault.on('rename', (file) => { if (file instanceof TFile) { noteRenamed(file); if (file.extension === 'md') refreshActionButtons(plugin.app); } }));
}

/**
 * A meeting note the person renamed or moved by hand: the meeting records follow it, with the inbox sweep off too. Only while the import is
 * on, and only a markdown file; a record that does not name the old path is left as it is.
 */
export function registerFollowRenames(plugin: AIOrganiserPlugin): void {
    plugin.registerEvent(plugin.app.vault.on('rename', (file, oldPath) => {
        if (!(file instanceof TFile) || file.extension !== 'md' || !plaudImportActive(plugin.settings)) return;
        void followNoteMove(plugin, oldPath, file.path);
    }));
}
