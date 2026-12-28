/**
 * Import Plaud meetings: registered only while `plaud-import` is on. The importer runs on a desktop computer; on a phone the command
 * explains where it runs.
 */
import { upToDateText } from '../services/meetingPipeline/people/meetingNamesService';
import { leftOutOffer } from '../services/meetingPipeline/leftOutActions';
import { MeetingActionsReviewModal } from '../ui/modals/MeetingActionsReviewModal';
import { Notice, Platform, type TFile } from 'obsidian';
import { addMenuProvider } from '../ui/pluginMenu';
import { buildTeamCopy } from '../services/meetingPipeline/teamCopy';
import { isMeetingNote, meetingIdentityOf } from '../services/meetingPipeline/meetingClaim';
import { writeRichClipboard } from '../ui/utils/richClipboard';
import type AIOrganiserPlugin from '../main';
import { actionIcon, actionName } from '../core/actionRegistry';
import { describeError, formatGuidance, isGuidanceCode } from '../core/friendlyErrors';
import { openSettingsSection } from '../utils/noticeUtils';
import { openMeetingNames } from '../ui/modals/MeetingNamesModal';
import { openMeetingDocuments } from '../ui/modals/MeetingDocumentsModal';
import { addCallTranscriptOn, meetingDocumentsOn, noteChangesOn, partCoverageOn } from '../services/plaudImport/plaudGate';
import type { PartsOffer } from '../ui/modals/meetingPartsSection';
import { PartChoices } from '../services/meetingPipeline/noteChanges/partChoices';
import { applyNoteEdit } from '../services/noteEdit/applyNoteEdit';
import { err, ok } from '../core/result';
import { levelsLayoutOn } from '../services/meetingPipeline/meetingFunctions';
import { openMeetingNoteChanges, type RemakeOffer } from '../ui/modals/MeetingNoteChangesModal';
import type { NoteChangesService } from '../services/meetingPipeline/noteChanges/noteChangesService';
import { meetingDocuments } from '../services/meetingPipeline/meetingDocs/meetingDocumentsPorts';
import { noteChangesFor, noteChangesPorts } from '../services/meetingPipeline/noteChanges/noteChangesPorts';
import { AddTranscriptModal } from '../ui/modals/AddTranscriptModal';
import { SameCallModal } from '../ui/modals/SameCallModal';
import { ADD_CANCELLED, readTranscriptFile, type SourcePick } from '../services/meetingPipeline/addedSources';
import { ADDED_TOO_LARGE } from '../services/meetingPipeline/addedEvidence';
import type { SameCall } from '../services/meetingPipeline/callTranscripts';
import { madeFromTranscript, transcriptSources } from '../services/meetingPipeline/callPorts';
import type { TranscriptFileInfo } from '../services/meetingPipeline/transcriptImport';
import { PlaudPickerModal } from '../ui/modals/PlaudPickerModal';
import { TRANSCRIPT_EXTENSIONS } from '../services/meetingPipeline/meetingTranscriptParse';
import { plural } from '../utils/plural';
import { registerMeetingJoin } from './meetingJoinCommands';
import { currentNoteText } from './meetingWordExport';
import { openShareMeeting } from './shareMeetingCommand';
import { isoDay } from '../utils/smallHelpers';
import { pickAndRun, type PickOption } from '../ui/modals/PickActionModal';
import { LAYOUT_KEY, isStoredLayout } from '../services/meetingPipeline/meetingNoteFormat';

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
 * the transcript of a call can be added: that is done in the same window, which "Add to this meeting…" opens from the menu and which stays
 * reachable by its own command for the meetings that wait.
 */
const namesOn = (plugin: AIOrganiserPlugin): boolean => !!plugin.plaudImport && (plugin.plaudImport.names.wanted() || addCallTranscriptOn(plugin.settings));

/** Name the speakers of `file`; without one: of the waiting meetings, or of the open meeting note when nothing waits. */
export function nameMeetingSpeakers(plugin: AIOrganiserPlugin, file?: TFile): void {
    const names = plugin.plaudImport?.names;
    if (!names) { new Notice(formatGuidance(describeError(plugin.t, Platform.isMobile ? 'plaud-desktop-only' : 'plaud-needs-reload')), 9000); return; }
    const { waiting, toCheck } = names.counts();
    const target = file ?? (waiting + toCheck === 0 ? plugin.app.workspace.getActiveFile() : null);
    openMeetingNames(plugin, target ? names.speakersOf(target.path) : null);
}

/** Rewrite the summary and minutes blocks of the open meeting note from its transcript (reviewed; the person's Actions are kept). */
export async function regenerateMeetingSummary(plugin: AIOrganiserPlugin, clicked?: TFile, how: { reuse?: true; fresh?: true; kind?: 'levels' | 'info' } = {}): Promise<void> {
    const file = clicked ?? plugin.app.workspace.getActiveFile();
    const runtime = plugin.plaudImport;
    if (Platform.isMobile) { new Notice(plugin.t.meetingPipeline.regenerateOnComputer, 6000); return; }
    if (!file || !runtime) { new Notice(plugin.t.meetingPipeline.regenerateNotMeeting, 6000); return; }
    // With documents on, an earlier note's "documents" part is made the "Agenda check" first: each document goes into its own file, then the note
    // changes. When that fails the person is told and nothing else is changed, the summary included.
    if (meetingDocumentsOn(plugin.settings)) {
        const upgraded = await meetingDocuments(plugin).upgradeNote(file.path);
        if (!upgraded.ok) { new Notice(formatGuidance(describeError(plugin.t, isGuidanceCode(upgraded.error) ? upgraded.error : 'meeting-docs-agenda-check-not-updated')), 9000); return; }
    }
    // Today's remake is called exactly as before; only the parts window asks to reuse the reading, and Start fresh to carry nothing over
    const res = how.reuse || how.fresh || how.kind ? await runtime.processing.regenerate(file.path, undefined, how) : await runtime.processing.regenerate(file.path);
    if (!res.ok) {
        new Notice(formatGuidance(describeError(plugin.t, res.error)), 9000);
        // Two answers, or an answer for other speakers: the window is where that is settled.
        const meeting = NAMES_CODES.includes(res.error) ? runtime.names.speakersOf(file.path) : null;
        if (meeting !== null) openMeetingNames(plugin, meeting);
        return;
    }
    // Never "up to date" while something found was left out: the list opens
    if (res.value.leftOut) { new Notice(plural(plugin.t.noteChanges.leftOutNotice, res.value.leftOut), 9000); updateMeetingNote(plugin, file.path); return; }
    if (res.value.unchanged) { new Notice(upToDateText(plugin.t.meetingNames, res.value.unchanged), 8000); return; }
    new Notice([plural(plugin.t.meetingPipeline.regenerateDone, res.value.newActions), ...(res.value.named ? [plugin.t.meetingNames.namesInKeptActions] : []), ...(res.value.stayed ? [plural(plugin.t.meetingNames.actionsStayed, res.value.stayed)] : [])].join(' '), 8000);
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

/** A file from the system dialog. One that lies in the vault is a vault file; of any other only its name, date and content are used. */
async function makeNoteOfDiskFile(plugin: AIOrganiserPlugin, pick: { diskPath: string }, signal: AbortSignal): Promise<string | null> {
    if (!transcriptImportOn(plugin)) return 'meeting-transcript-off';
    const read = await readTranscriptFile(pick, transcriptSources(plugin), signal);
    if (signal.aborted) return ADD_CANCELLED;
    if (!read.ok) return read.error === ADDED_TOO_LARGE ? 'meeting-transcript-too-large' : read.error;
    const { name, vaultPath, mtime, bytes } = read.value.file;
    const inVault = vaultPath === undefined ? null : plugin.app.vault.getFileByPath(vaultPath);
    if (inVault) return makeNoteOf(plugin, infoOf(inVault), { vaultPath: inVault.path }, { signal });
    if (vaultPath !== undefined && plugin.plaudImport?.processing.transcriptSourceAllowed(vaultPath) !== true) return 'plaud-process-kept-out';
    const dot = name.lastIndexOf('.');
    return makeNoteOf(plugin, { path: '', basename: name.slice(0, dot), extension: name.slice(dot + 1), mtime: mtime ?? Date.now(), outside: { bytes } }, pick, { signal });
}

/** Files to choose from always; a box to paste in only while adding a transcript to a recording is on. */
function chooseForNewNote(plugin: AIOrganiserPlugin): void {
    const now = new Date();
    new AddTranscriptModal(plugin.app, plugin, {
        title: plugin.t.callTranscript.newNoteTitle,
        candidates: [],
        newNote: { day: isoDay(now), paste: addCallTranscriptOn(plugin.settings) },
        run: (pick, about, signal) => {
            if ('paste' in pick) return makeNoteOf(plugin, { path: '', basename: '', extension: 'txt', mtime: now.getTime(), pasted: { bytes: new TextEncoder().encode(pick.paste), title: about.title, recorded: about.day } }, pick, { signal });
            if ('diskPath' in pick) return makeNoteOfDiskFile(plugin, pick, signal);
            const file = 'vaultPath' in pick ? plugin.app.vault.getFileByPath(pick.vaultPath) : null;
            return file ? makeNoteOf(plugin, infoOf(file), pick, { signal }) : Promise.resolve('meeting-transcript-file-gone');
        },
    }).open();
}

/** The meeting whose note can take the transcript of the call itself: recorded, and not made from such a transcript. */
function recordedMeeting(plugin: AIOrganiserPlugin, file: TFile | null): string | null {
    if (file?.extension !== 'md' || !addCallTranscriptOn(plugin.settings)) return null;
    const fm = plugin.app.metadataCache?.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
    return fm?.['aio-note-type'] !== 'meeting' || madeFromTranscript(fm) ? null : plugin.plaudImport?.names.meetingOf(file.path) ?? null;
}

/** A meeting or voice note: the same identity test as the note's own button and the review window. */
function isMeetingFile(plugin: AIOrganiserPlugin, file: TFile): boolean {
    if (file.extension !== 'md') return false;
    const fm = plugin.app.metadataCache?.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
    return !!fm && meetingIdentityOf(fm) !== null;
}

/** What "Add to this meeting…" offers for this note: documents and the call's transcript, each only while its own setting is on. */
export function addOptions(plugin: AIOrganiserPlugin, file: TFile | null): PickOption[] {
    if (!file) return [];
    const t = plugin.t;
    const out: PickOption[] = [];
    if (meetingDocumentsOn(plugin.settings) && isMeetingFile(plugin, file)) {
        out.push({ label: t.meetingPipeline.addDocuments, desc: t.modals.commandPicker.descriptions.addMeetingDocuments, icon: 'paperclip', run: () => openMeetingDocuments(plugin, file.path) });
    }
    const meeting = recordedMeeting(plugin, file);
    if (meeting !== null) out.push({ label: t.meetingPipeline.addTranscript, desc: t.modals.commandPicker.descriptions.addCallTranscript, icon: 'captions', run: () => openMeetingNames(plugin, meeting, true) });
    return out;
}

/** One window for everything around a meeting; only where documents are off does the call's transcript open by itself. */
export function addToMeeting(plugin: AIOrganiserPlugin, file: TFile): void {
    const meeting = recordedMeeting(plugin, file);
    if (meetingDocumentsOn(plugin.settings) && isMeetingFile(plugin, file)) { openMeetingDocuments(plugin, file.path, meeting === null ? {} : { transcript: () => openMeetingNames(plugin, meeting, true) }); return; }
    pickAndRun(plugin.app, actionName(plugin.t, 'add-to-meeting'), addOptions(plugin, file));
}

/** The meeting note "Update this meeting note" works on, or null: only while it is on, for a meeting note with a transcript. */
function changesNote(plugin: AIOrganiserPlugin, file: TFile | null): string | null {
    if (file?.extension !== 'md' || !noteChangesOn(plugin.settings)) return null;
    const fm = plugin.app.metadataCache?.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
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
    const leftOut = leftOutOffer(noteChangesPorts(plugin, runtime), runtime.processing, notePath);
    openMeetingNoteChanges(plugin, service, notePath, remakeOfferFor(plugin, notePath, service), partCoverageOn(plugin.settings) ? partsOfferFor(plugin, notePath) : undefined, leftOut);
}

/**
 * Full or brief by part in the window: the choices are kept in the note through the write seam (protected folders refuse), then the
 * remake runs with the meeting's last reading when nothing else changed.
 */
export function partsOfferFor(plugin: AIOrganiserPlugin, notePath: string): PartsOffer | undefined {
    const runtime = plugin.plaudImport;
    if (!runtime) return undefined;
    const { processing, names } = runtime;
    const service = new PartChoices({
        readNote: (path) => processing.readText(path),
        meetingOf: (path) => names.meetingOf(path),
        readingParts: (meetingId) => processing.readingParts(meetingId),
        editNote: (path, baseline, recompute) => applyNoteEdit(plugin, {
            kind: 'composite', filePath: path, baseline,
            recompute: (current) => { const r = recompute(current); return r.ok ? ok({ content: r.value }) : err(r.error); },
        }, { review: false }),
    });
    return {
        service,
        remake: () => { const file = plugin.app.vault.getFileByPath(notePath); if (file) void regenerateMeetingSummary(plugin, file, { reuse: true }); },
    };
}

/** The remake the window offers: today's "Regenerate meeting summary" for this note, the same code with its review and names windows. */
export function remakeOfferFor(plugin: AIOrganiserPlugin, notePath: string, service: Pick<NoteChangesService, 'hasNotes'>): RemakeOffer {
    const file = plugin.app.vault.getFileByPath(notePath);
    // Only a note drawn from a stored brief keeps its earlier lines at a remake, so only there is starting fresh another way to remake
    const brief = file !== null && isStoredLayout(plugin.app.metadataCache?.getFileCache(file)?.frontmatter?.[LAYOUT_KEY]);
    const layout = file === null ? undefined : plugin.app.metadataCache?.getFileCache(file)?.frontmatter?.[LAYOUT_KEY];
    return {
        // The kind of meeting is offered only while the layouts in levels are wanted: a remake with them off leaves them
        ...((layout === 'levels' || layout === 'info') && levelsLayoutOn(plugin.settings) ? { kind: {
            current: layout,
            change: (kind: 'levels' | 'info') => { const f = plugin.app.vault.getFileByPath(notePath); if (f) void regenerateMeetingSummary(plugin, f, { reuse: true, kind }); },
        } } : {}),
        run: () => { const f = plugin.app.vault.getFileByPath(notePath); if (f) void regenerateMeetingSummary(plugin, f); },
        hasNotes: () => service.hasNotes(notePath),
        ...(brief ? { fresh: () => { const f = plugin.app.vault.getFileByPath(notePath); if (f) void regenerateMeetingSummary(plugin, f, { fresh: true }); } } : {}),
    };
}

/** Open the window that reviews the actions of every meeting and voice note; with `notePath`, at that note's meeting. */
export function reviewMeetingActions(plugin: AIOrganiserPlugin, notePath?: string): void {
    if (!plugin.meetingActions) return;
    new MeetingActionsReviewModal(plugin.app, plugin, plugin.meetingActions, notePath).open();
}

export function registerPlaudImportCommands(plugin: AIOrganiserPlugin): void {
    registerMeetingJoin(plugin);
    plugin.addCommand({
        id: 'copy-meeting-actions',
        name: actionName(plugin.t, 'copy-meeting-actions'),
        icon: actionIcon('copy-meeting-actions'),
        checkCallback: (checking) => {
            if (!plugin.app.workspace.getActiveFile()) return false;
            if (!checking) void copyMeetingActions(plugin);
            return true;
        },
    });
    plugin.addCommand({
        id: 'export-meeting-docx',
        name: actionName(plugin.t, 'export-meeting-docx'),
        icon: actionIcon('export-meeting-docx'),
        checkCallback: (checking) => {
            if (!plugin.app.workspace.getActiveFile()) return false;
            if (!checking) void openShareMeeting(plugin, 'word');
            return true;
        },
    });
    // Right-click on a meeting note, in the file list or in its text: review, copy and export, from the AI Organiser section.
    addMenuProvider(plugin, (target) => {
        const file = target.kind === 'file' || target.kind === 'editor' ? target.file : null;
        if (file?.extension !== 'md') return [];
        const fm = plugin.app.metadataCache?.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
        // The same identity test as the note's own button and the review window.
        if (!fm || meetingIdentityOf(fm) === null) return [];
        return [
            ...(plugin.meetingActions ? [{ id: 'review-meeting-actions', title: actionName(plugin.t, 'review-meeting-actions'), icon: actionIcon('review-meeting-actions'), run: () => reviewMeetingActions(plugin, file.path) }] : []),
            { id: 'share-meeting', title: actionName(plugin.t, 'share-meeting'), icon: actionIcon('share-meeting'), run: () => { void openShareMeeting(plugin, 'copy', file); } },
            // Where "Update this meeting note" is offered for this file, the remake is in it; elsewhere it stays as it was.
            ...(plugin.plaudImport && changesNote(plugin, file) === null ? [{ id: 'regenerate-meeting-summary', title: actionName(plugin.t, 'regenerate-meeting-summary'), icon: actionIcon('regenerate-meeting-summary'), run: () => regenerateMeetingSummary(plugin, file) }] : []),
        ];
    });
    // Only while its setting is on: off, there is no command and no menu item.
    plugin.addCommand({
        id: 'add-meeting-documents',
        name: actionName(plugin.t, 'add-meeting-documents'),
        icon: actionIcon('add-meeting-documents'),
        checkCallback: (checking) => {
            const file = plugin.app.workspace.getActiveFile();
            if (!meetingDocumentsOn(plugin.settings) || !file) return false;
            const fm = plugin.app.metadataCache?.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
            if (!fm || meetingIdentityOf(fm) === null) return false;
            if (!checking) openMeetingDocuments(plugin, file.path);
            return true;
        },
    });
    addMenuProvider(plugin, (target) => {
        const file = target.kind === 'file' || target.kind === 'editor' ? target.file : null;
        return addOptions(plugin, file).length === 0 || !file ? [] : [{ id: 'add-to-meeting', title: actionName(plugin.t, 'add-to-meeting'), icon: actionIcon('add-to-meeting'), run: () => addToMeeting(plugin, file) }];
    });
    plugin.addCommand({
        id: 'add-to-meeting',
        name: actionName(plugin.t, 'add-to-meeting'),
        icon: actionIcon('add-to-meeting'),
        checkCallback: (checking) => {
            const file = plugin.app.workspace.getActiveFile();
            if (!file || addOptions(plugin, file).length === 0) return false;
            if (!checking) addToMeeting(plugin, file);
            return true;
        },
    });
    plugin.addCommand({
        id: 'share-meeting',
        name: actionName(plugin.t, 'share-meeting'),
        icon: actionIcon('share-meeting'),
        checkCallback: (checking) => {
            const file = plugin.app.workspace.getActiveFile();
            if (!file || !isMeetingFile(plugin, file)) return false;
            if (!checking) void openShareMeeting(plugin, 'copy', file);
            return true;
        },
    });
    plugin.addCommand({
        id: 'add-call-transcript',
        name: actionName(plugin.t, 'add-call-transcript'),
        icon: actionIcon('add-call-transcript'),
        checkCallback: (checking) => {
            const meeting = recordedMeeting(plugin, plugin.app.workspace.getActiveFile());
            if (meeting === null) return false;
            if (!checking) openMeetingNames(plugin, meeting, true);
            return true;
        },
    });
    // Only while its setting is on: off, there is no command and no menu item.
    plugin.addCommand({
        id: 'update-meeting-note',
        name: actionName(plugin.t, 'update-meeting-note'),
        icon: actionIcon('update-meeting-note'),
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
        return path === null ? [] : [{ id: 'update-meeting-note', title: actionName(plugin.t, 'update-meeting-note'), icon: actionIcon('update-meeting-note'), run: () => updateMeetingNote(plugin, path) }];
    });
    plugin.addCommand({
        id: 'name-meeting-speakers',
        name: actionName(plugin.t, 'name-meeting-speakers'),
        icon: actionIcon('name-meeting-speakers'),
        checkCallback: (checking) => {
            if (!namesOn(plugin)) return false;
            if (!checking) nameMeetingSpeakers(plugin);
            return true;
        },
    });
    addMenuProvider(plugin, (target) => {
        const file = target.kind === 'file' || target.kind === 'editor' ? target.file : null;
        if (file?.extension !== 'md' || !namesOn(plugin)) return [];
        const fm = plugin.app.metadataCache?.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
        if (fm?.['aio-note-type'] !== 'meeting' || plugin.plaudImport?.names.meetingOf(file.path) == null) return [];
        return [{ id: 'name-meeting-speakers', title: actionName(plugin.t, 'name-meeting-speakers'), icon: actionIcon('name-meeting-speakers'), run: () => nameMeetingSpeakers(plugin, file) }];
    });
    plugin.addCommand({
        id: 'review-meeting-actions',
        name: actionName(plugin.t, 'review-meeting-actions'),
        icon: actionIcon('review-meeting-actions'),
        callback: () => reviewMeetingActions(plugin),
    });
    plugin.addCommand({
        id: 'regenerate-meeting-summary',
        name: actionName(plugin.t, 'regenerate-meeting-summary'),
        icon: actionIcon('regenerate-meeting-summary'),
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
        icon: actionIcon('check-plaud-recordings'),
        callback: () => { void checkPlaudRecordings(plugin); },
    });
    plugin.addCommand({
        id: 'import-plaud-meetings',
        name: actionName(plugin.t, 'import-plaud-meetings'),
        icon: actionIcon('import-plaud-meetings'),
        callback: () => { void importPlaudMeetings(plugin); },
    });
    // Only while its setting is on: off, there is no command and no menu item.
    plugin.addCommand({
        id: 'import-meeting-transcript',
        name: actionName(plugin.t, 'import-meeting-transcript'),
        icon: actionIcon('import-meeting-transcript'),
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
        return [{ id: 'import-meeting-transcript', title: actionName(plugin.t, 'import-meeting-transcript'), icon: actionIcon('import-meeting-transcript'), run: () => importMeetingTranscriptFile(plugin, file) }];
    });
    plugin.addCommand({
        id: 'open-plaud-import-settings',
        name: actionName(plugin.t, 'open-plaud-import-settings'),
        icon: actionIcon('open-plaud-import-settings'),
        callback: () => openSettingsSection(plugin, 'sub-plaud-import'),
    });
}
