/**
 * Import Plaud meetings: registered only while `plaud-import` is on. The importer runs on a desktop computer; on a phone the command
 * explains where it runs.
 */
import { MeetingActionsReviewModal } from '../ui/modals/MeetingActionsReviewModal';
import { Notice, Platform, type TFile } from 'obsidian';
import { addMenuProvider } from '../ui/pluginMenu';
import { buildTeamCopy } from '../services/meetingPipeline/teamCopy';
import { isMeetingNote, meetingIdentityOf } from '../services/meetingPipeline/meetingClaim';
import { writeRichClipboard } from '../ui/utils/richClipboard';
import type AIOrganiserPlugin from '../main';
import { actionName } from '../core/actionRegistry';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { openSettingsSection } from '../utils/noticeUtils';
import { openMeetingNames } from '../ui/modals/MeetingNamesModal';
import { openMeetingDocuments } from '../ui/modals/MeetingDocumentsModal';
import { meetingDocumentsOn } from '../services/plaudImport/plaudGate';
import { PlaudPickerModal } from '../ui/modals/PlaudPickerModal';
import { MeetingTranscriptChooserModal } from '../ui/modals/MeetingTranscriptChooserModal';
import { TRANSCRIPT_EXTENSIONS } from '../services/meetingPipeline/meetingTranscriptParse';
import { plural } from '../utils/plural';
import { currentNoteText, exportMeetingToWord } from './meetingWordExport';

/** Open the picker. Shared by the command and the settings button. */
export function importPlaudMeetings(plugin: AIOrganiserPlugin): Promise<void> {
    const runtime = plugin.plaudImport;
    if (!runtime) {
        new Notice(formatGuidance(describeError(plugin.t, Platform.isMobile ? 'plaud-desktop-only' : 'plaud-needs-reload')), 9000);
        return Promise.resolve();
    }
    new PlaudPickerModal(plugin.app, plugin, runtime).open();
    return Promise.resolve();
}

/** A manual look for new recordings: lists only, never imports. The result is a notice and the sticky status. */
export async function checkPlaudRecordings(plugin: AIOrganiserPlugin): Promise<void> {
    const runtime = plugin.plaudImport;
    if (!runtime) {
        new Notice(formatGuidance(describeError(plugin.t, Platform.isMobile ? 'plaud-desktop-only' : 'plaud-needs-reload')), 9000);
        return;
    }
    const res = await runtime.checkNow();
    if (!res.ok) { new Notice(formatGuidance(describeError(plugin.t, res.error)), 9000); return; }
    new Notice(plural(plugin.t.meetingPipeline.statusNewRecordings, res.value), 6000);
}

const NAMES_CODES: readonly string[] = ['meeting-names-answer-changed', 'meeting-names-answer-missing', 'meeting-names-transcript-changed'];

/** "Ask who was there" is on, a meeting still waits, or people were named before: only then is there a command and a menu item. */
const namesOn = (plugin: AIOrganiserPlugin): boolean => plugin.plaudImport?.names.wanted() === true;

/** Name the speakers of `file`; without one: of the waiting meetings, or of the open meeting note when nothing waits. */
export function nameMeetingSpeakers(plugin: AIOrganiserPlugin, file?: TFile): void {
    const names = plugin.plaudImport?.names;
    if (!names) { new Notice(formatGuidance(describeError(plugin.t, Platform.isMobile ? 'plaud-desktop-only' : 'plaud-needs-reload')), 9000); return; }
    const { waiting, toCheck } = names.counts();
    const target = file ?? (waiting + toCheck === 0 ? plugin.app.workspace.getActiveFile() : null);
    openMeetingNames(plugin, target ? names.meetingOf(target.path) : null);
}

/** Rewrite the summary and minutes blocks of the open meeting note from its transcript (reviewed; the person's Actions are kept). */
export async function regenerateMeetingSummary(plugin: AIOrganiserPlugin, clicked?: TFile): Promise<void> {
    const file = clicked ?? plugin.app.workspace.getActiveFile();
    const runtime = plugin.plaudImport;
    if (!file || !runtime) { new Notice(plugin.t.meetingPipeline.regenerateNotMeeting, 6000); return; }
    const res = await runtime.processing.regenerate(file.path);
    if (!res.ok) {
        new Notice(formatGuidance(describeError(plugin.t, res.error)), 9000);
        // Two answers, or an answer for other speakers: the window is where that is settled.
        const meeting = NAMES_CODES.includes(res.error) ? runtime.names.meetingOf(file.path) : null;
        if (meeting !== null) openMeetingNames(plugin, meeting);
        return;
    }
    new Notice(plural(plugin.t.meetingPipeline.regenerateDone, res.value.newActions), 8000);
}

/** Copy the active meeting note's actions, grouped by person, as rich text plus plain text. Reads the editor (unsaved edits included); writes nothing. */
export async function copyMeetingActions(plugin: AIOrganiserPlugin, file?: TFile): Promise<void> {
    const t = plugin.t.meetingPipeline;
    const target = file ?? plugin.app.workspace.getActiveFile();
    if (!target) { new Notice(t.copyNotMeeting, 6000); return; }
    const text = await currentNoteText(plugin, target);
    const identity = isMeetingNote(text);
    if (!identity) { new Notice(t.copyNotMeeting, 6000); return; }
    const names = plugin.settings.meetingMyNames.filter((n) => n.trim() !== '');
    const copy = buildTeamCopy(text, names, identity.kind === 'voice');
    if (copy.count === 0) { new Notice(t.copyNone, 5000); return; }
    const written = await writeRichClipboard(copy);
    if (written === 'failed') new Notice(t.copyFailed, 8000);
    else new Notice(plural(written === 'rich' ? t.copyDone : t.copyPlainOnly, copy.count), 4000);
}

/** Transcript import is on and can run here (desktop, the pipeline enabled, its own setting on). */
const transcriptImportOn = (plugin: AIOrganiserPlugin): boolean => plugin.plaudImport?.processing.transcriptImportOn() === true;

/** Make a meeting note from one exported transcript, then open it. Every refusal is a guidance notice; nothing is written on one. */
export async function importMeetingTranscriptFile(plugin: AIOrganiserPlugin, file: TFile): Promise<void> {
    const runtime = plugin.plaudImport;
    if (!runtime) { new Notice(formatGuidance(describeError(plugin.t, Platform.isMobile ? 'plaud-desktop-only' : 'plaud-needs-reload')), 9000); return; }
    const res = await runtime.processing.importTranscript({ path: file.path, basename: file.basename, extension: file.extension, mtime: file.stat.mtime, size: file.stat.size });
    if (!res.ok) { new Notice(formatGuidance(describeError(plugin.t, res.error)), 9000); return; }
    new Notice(plural(plugin.t.meetingPipeline.transcriptImportDone, res.value.lines), 6000);
    await plugin.app.workspace.openLinkText(res.value.notePath, '', false);
}

/** Open the window that reviews the actions of every meeting and voice note; with `notePath`, at that note's meeting. */
export function reviewMeetingActions(plugin: AIOrganiserPlugin, notePath?: string): void {
    const runtime = plugin.plaudImport;
    if (!runtime) return;
    new MeetingActionsReviewModal(plugin.app, plugin, runtime.actions, notePath).open();
}

export function registerPlaudImportCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'copy-meeting-actions',
        name: actionName(plugin.t, 'copy-meeting-actions'),
        icon: 'clipboard-copy',
        checkCallback: (checking) => {
            if (!plugin.app.workspace.getActiveFile()) return false;
            if (!checking) void copyMeetingActions(plugin);
            return true;
        },
    });
    plugin.addCommand({
        id: 'export-meeting-docx',
        name: actionName(plugin.t, 'export-meeting-docx'),
        icon: 'file-output',
        checkCallback: (checking) => {
            if (!plugin.app.workspace.getActiveFile()) return false;
            if (!checking) void exportMeetingToWord(plugin);
            return true;
        },
    });
    // Right-click on a meeting note, in the file list or in its text: review, copy and export, from the AI Organiser section.
    addMenuProvider(plugin, (target) => {
        const file = target.kind === 'file' || target.kind === 'editor' ? target.file : null;
        if (file?.extension !== 'md') return [];
        const fm = plugin.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
        // The same identity test as the note's own button and the review window.
        if (!fm || meetingIdentityOf(fm) === null) return [];
        return [
            ...(plugin.plaudImport ? [{ id: 'review-meeting-actions', title: actionName(plugin.t, 'review-meeting-actions'), icon: 'list-checks', priority: 'cursor' as const, run: () => reviewMeetingActions(plugin, file.path) }] : []),
            { id: 'copy-meeting-actions', title: actionName(plugin.t, 'copy-meeting-actions'), icon: 'clipboard-copy', priority: 'cursor' as const, run: () => copyMeetingActions(plugin, file) },
            { id: 'export-meeting-docx', title: actionName(plugin.t, 'export-meeting-docx'), icon: 'file-output', priority: 'cursor' as const, run: () => exportMeetingToWord(plugin, file) },
            ...(plugin.plaudImport ? [{ id: 'regenerate-meeting-summary', title: actionName(plugin.t, 'regenerate-meeting-summary'), icon: 'refresh-ccw', priority: 'cursor' as const, run: () => regenerateMeetingSummary(plugin, file) }] : []),
        ];
    });
    // Only while its setting is on: off, there is no command and no menu item.
    plugin.addCommand({
        id: 'add-meeting-documents',
        name: actionName(plugin.t, 'add-meeting-documents'),
        icon: 'paperclip',
        checkCallback: (checking) => {
            const file = plugin.app.workspace.getActiveFile();
            if (!meetingDocumentsOn(plugin.settings) || !file) return false;
            const fm = plugin.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
            if (!fm || meetingIdentityOf(fm) === null) return false;
            if (!checking) openMeetingDocuments(plugin, file.path);
            return true;
        },
    });
    addMenuProvider(plugin, (target) => {
        const file = target.kind === 'file' || target.kind === 'editor' ? target.file : null;
        if (file?.extension !== 'md' || !meetingDocumentsOn(plugin.settings)) return [];
        const fm = plugin.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
        if (!fm || meetingIdentityOf(fm) === null) return [];
        return [{ id: 'add-meeting-documents', title: actionName(plugin.t, 'add-meeting-documents'), icon: 'paperclip', priority: 'cursor' as const, run: () => openMeetingDocuments(plugin, file.path) }];
    });
    plugin.addCommand({
        id: 'name-meeting-speakers',
        name: actionName(plugin.t, 'name-meeting-speakers'),
        icon: 'users',
        checkCallback: (checking) => {
            if (!namesOn(plugin)) return false;
            if (!checking) nameMeetingSpeakers(plugin);
            return true;
        },
    });
    addMenuProvider(plugin, (target) => {
        const file = target.kind === 'file' || target.kind === 'editor' ? target.file : null;
        if (file?.extension !== 'md' || !namesOn(plugin)) return [];
        const fm = plugin.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
        if (fm?.['aio-note-type'] !== 'meeting' || plugin.plaudImport?.names.meetingOf(file.path) == null) return [];
        return [{ id: 'name-meeting-speakers', title: actionName(plugin.t, 'name-meeting-speakers'), icon: 'users', priority: 'cursor' as const, run: () => nameMeetingSpeakers(plugin, file) }];
    });
    plugin.addCommand({
        id: 'review-meeting-actions',
        name: actionName(plugin.t, 'review-meeting-actions'),
        icon: 'list-checks',
        callback: () => reviewMeetingActions(plugin),
    });
    plugin.addCommand({
        id: 'regenerate-meeting-summary',
        name: actionName(plugin.t, 'regenerate-meeting-summary'),
        icon: 'refresh-ccw',
        checkCallback: (checking) => {
            if (!plugin.app.workspace.getActiveFile()) return false;
            if (!checking) void regenerateMeetingSummary(plugin);
            return true;
        },
    });
    plugin.addCommand({
        id: 'check-plaud-recordings',
        name: actionName(plugin.t, 'check-plaud-recordings'),
        icon: 'refresh-cw',
        callback: () => { void checkPlaudRecordings(plugin); },
    });
    plugin.addCommand({
        id: 'import-plaud-meetings',
        name: actionName(plugin.t, 'import-plaud-meetings'),
        icon: 'mic',
        callback: () => { void importPlaudMeetings(plugin); },
    });
    // Only while its setting is on: off, there is no command and no menu item.
    plugin.addCommand({
        id: 'import-meeting-transcript',
        name: actionName(plugin.t, 'import-meeting-transcript'),
        icon: 'file-text',
        checkCallback: (checking) => {
            if (!transcriptImportOn(plugin)) return false;
            if (!checking) new MeetingTranscriptChooserModal(plugin.app, plugin, (file) => { void importMeetingTranscriptFile(plugin, file); }).open();
            return true;
        },
    });
    addMenuProvider(plugin, (target) => {
        if (target.kind !== 'file' || !TRANSCRIPT_EXTENSIONS.includes(target.file.extension.toLowerCase()) || !transcriptImportOn(plugin)) return [];
        if (plugin.plaudImport?.processing.transcriptSourceAllowed(target.file.path) !== true) return [];
        const file = target.file;
        return [{ id: 'import-meeting-transcript', title: actionName(plugin.t, 'import-meeting-transcript'), icon: 'file-text', priority: 'cursor' as const, run: () => importMeetingTranscriptFile(plugin, file) }];
    });
    plugin.addCommand({
        id: 'open-plaud-import-settings',
        name: actionName(plugin.t, 'open-plaud-import-settings'),
        icon: 'settings',
        callback: () => openSettingsSection(plugin, 'integrations', 'sub-plaud-import'),
    });
}
