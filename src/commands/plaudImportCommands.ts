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
import { addCallTranscriptOn, meetingDocumentsOn, noteChangesOn } from '../services/plaudImport/plaudGate';
import { openMeetingNoteChanges, type RemakeOffer } from '../ui/modals/MeetingNoteChangesModal';
import type { NoteChangesService } from '../services/meetingPipeline/noteChanges/noteChangesService';
import { noteChangesFor } from '../services/meetingPipeline/noteChanges/noteChangesPorts';
import { AddTranscriptModal } from '../ui/modals/AddTranscriptModal';
import { SameCallModal } from '../ui/modals/SameCallModal';
import type { SourcePick } from '../services/meetingPipeline/addedSources';
import type { SameCall } from '../services/meetingPipeline/callTranscripts';
import { madeFromTranscript } from '../services/meetingPipeline/callPorts';
import type { TranscriptFileInfo } from '../services/meetingPipeline/transcriptImport';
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

const NAMES_CODES: readonly string[] = ['meeting-transcript-added-stale', 'meeting-names-answer-changed', 'meeting-names-answer-missing', 'meeting-names-transcript-changed'];

/**
 * "Ask who was there" is on, a meeting still waits, or people were named before: only then is there a command and a menu item. Also while
 * the transcript of a call can be added: that is done in the same window, and the right-click menu has no room for an item of its own.
 */
const namesOn = (plugin: AIOrganiserPlugin): boolean => !!plugin.plaudImport && (plugin.plaudImport.names.wanted() || addCallTranscriptOn(plugin.settings));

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
    new Notice([plural(plugin.t.meetingPipeline.regenerateDone, res.value.newActions), ...(res.value.stayed ? [plural(plugin.t.meetingNames.actionsStayed, res.value.stayed)] : [])].join(' '), 8000);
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
    const code = await makeNoteOf(plugin, infoOf(file), { vaultPath: file.path });
    if (code !== null) new Notice(formatGuidance(describeError(plugin.t, code)), 9000);
}

const infoOf = (file: TFile): TranscriptFileInfo => ({ path: file.path, basename: file.basename, extension: file.extension, mtime: file.stat.mtime, size: file.stat.size });

/** Null when the note was made and opened, or the person is asked because the call already has one; else the code of what stood in the way. */
async function makeNoteOf(plugin: AIOrganiserPlugin, info: TranscriptFileInfo, pick: SourcePick, how: { separate?: boolean; signal?: AbortSignal } = {}): Promise<string | null> {
    const runtime = plugin.plaudImport;
    if (!runtime) return 'plaud-needs-reload';
    const found: SameCall[] = [];
    const res = await runtime.processing.importTranscript(info, { ...how, found: (s) => { found.push(s); } });
    if (!res.ok) {
        const same = found[0];
        if (!same || same.code !== res.error) return res.error;
        if (how.signal?.aborted) return null;
        new SameCallModal(plugin.app, plugin, same, {
            add: () => openMeetingNames(plugin, same.meetingId, pick),
            separate: () => { void makeNoteOf(plugin, info, pick, { separate: true }).then((code) => { if (code !== null) new Notice(formatGuidance(describeError(plugin.t, code)), 9000); }); },
        }).open();
        return null;
    }
    new Notice(plural(plugin.t.meetingPipeline.transcriptImportDone, res.value.lines), 6000);
    await plugin.app.workspace.openLinkText(res.value.notePath, '', false);
    return null;
}

/** With pasting, while adding a transcript to a recording is on; else the list of files, as it always was. */
function chooseForNewNote(plugin: AIOrganiserPlugin): void {
    if (!addCallTranscriptOn(plugin.settings)) { new MeetingTranscriptChooserModal(plugin.app, plugin, (file) => { void importMeetingTranscriptFile(plugin, file); }).open(); return; }
    const now = new Date();
    new AddTranscriptModal(plugin.app, plugin, {
        title: actionName(plugin.t, 'import-meeting-transcript'),
        candidates: [],
        newNote: { day: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}` },
        run: (pick, about, signal) => {
            if ('paste' in pick) return makeNoteOf(plugin, { path: '', basename: '', extension: 'txt', mtime: now.getTime(), pasted: { bytes: new TextEncoder().encode(pick.paste), title: about.title, recorded: about.day } }, pick, { signal });
            const file = 'vaultPath' in pick ? plugin.app.vault.getFileByPath(pick.vaultPath) : null;
            return file ? makeNoteOf(plugin, infoOf(file), pick, { signal }) : Promise.resolve('meeting-transcript-file-gone');
        },
    }).open();
}

/** The meeting whose note can take the transcript of the call itself: recorded, and not made from such a transcript. */
function recordedMeeting(plugin: AIOrganiserPlugin, file: TFile | null): string | null {
    if (file?.extension !== 'md' || !addCallTranscriptOn(plugin.settings)) return null;
    const fm = plugin.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
    return fm?.['aio-note-type'] !== 'meeting' || madeFromTranscript(fm) ? null : plugin.plaudImport?.names.meetingOf(file.path) ?? null;
}

/** The meeting note "Update this meeting note" works on, or null: only while it is on, for a meeting note with a transcript. */
function changesNote(plugin: AIOrganiserPlugin, file: TFile | null): string | null {
    if (file?.extension !== 'md' || !noteChangesOn(plugin.settings)) return null;
    const fm = plugin.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
    if (!fm || fm['aio-note-type'] !== 'meeting' || meetingIdentityOf(fm) === null) return null;
    return plugin.plaudImport?.names.meetingOf(file.path) ? file.path : null;
}

/**
 * Open "Update this meeting note": the box for what changed, and the remake of its summary from the recording (today's remake, the same
 * code, started only by a button).
 */
export function updateMeetingNote(plugin: AIOrganiserPlugin, notePath: string): void {
    const runtime = plugin.plaudImport;
    if (!runtime) return;
    const service = noteChangesFor(plugin, runtime);
    openMeetingNoteChanges(plugin, service, notePath, remakeOfferFor(plugin, notePath, service));
}

/** The remake the window offers: today's "Regenerate meeting summary" for this note, the same code with its review and names windows. */
export function remakeOfferFor(plugin: AIOrganiserPlugin, notePath: string, service: Pick<NoteChangesService, 'hasNotes'>): RemakeOffer {
    return {
        run: () => { const file = plugin.app.vault.getFileByPath(notePath); if (file) void regenerateMeetingSummary(plugin, file); },
        hasNotes: () => service.hasNotes(notePath),
    };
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
            // Where "Update this meeting note" is offered for this file, the remake is in it; elsewhere it stays as it was.
            ...(plugin.plaudImport && changesNote(plugin, file) === null ? [{ id: 'regenerate-meeting-summary', title: actionName(plugin.t, 'regenerate-meeting-summary'), icon: 'refresh-ccw', priority: 'cursor' as const, run: () => regenerateMeetingSummary(plugin, file) }] : []),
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
        id: 'add-call-transcript',
        name: actionName(plugin.t, 'add-call-transcript'),
        icon: 'captions',
        checkCallback: (checking) => {
            const meeting = recordedMeeting(plugin, plugin.app.workspace.getActiveFile());
            if (meeting === null) return false;
            if (!checking) openMeetingNames(plugin, meeting, true);
            return true;
        },
    });
    addMenuProvider(plugin, (target) => {
        const meeting = recordedMeeting(plugin, target.kind === 'file' || target.kind === 'editor' ? target.file : null);
        return meeting === null ? [] : [{ id: 'add-call-transcript', title: actionName(plugin.t, 'add-call-transcript'), icon: 'captions', priority: 'cursor' as const, run: () => openMeetingNames(plugin, meeting, true) }];
    });
    // Only while its setting is on: off, there is no command and no menu item.
    plugin.addCommand({
        id: 'update-meeting-note',
        name: actionName(plugin.t, 'update-meeting-note'),
        icon: 'message-square-text',
        checkCallback: (checking) => {
            const path = changesNote(plugin, plugin.app.workspace.getActiveFile());
            if (path === null) return false;
            if (!checking) updateMeetingNote(plugin, path);
            return true;
        },
    });
    // The former id stays registered so nothing that names it breaks, but it is never offered: "Update this meeting note" is the one
    // thing to click while the box is on, and off there is no box to open.
    plugin.addCommand({
        id: 'tell-note-changes',
        name: plugin.t.commands.tellNoteChanges,
        icon: 'message-square-text',
        checkCallback: () => false,
    });
    addMenuProvider(plugin, (target) => {
        const path = changesNote(plugin, target.kind === 'file' || target.kind === 'editor' ? target.file : null);
        return path === null ? [] : [{ id: 'update-meeting-note', title: actionName(plugin.t, 'update-meeting-note'), icon: 'message-square-text', priority: 'cursor' as const, run: () => updateMeetingNote(plugin, path) }];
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
            const active = plugin.app.workspace.getActiveFile();
            // Where "Update this meeting note" is offered for the open note, the remake is in it: one thing to click.
            if (!active || changesNote(plugin, active) !== null) return false;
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
            if (!checking) chooseForNewNote(plugin);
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
