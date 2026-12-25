/**
 * A note for a call: started with one press, and done with one press. "Done" marks the note, so that it waits for its meeting, and says what of
 * it is on this device. On a computer that has a recording the note fits, the person says at once which meeting it is, and the documents window
 * opens with the note in it.
 */
import { MarkdownView, Notice, Platform, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { actionName } from '../core/actionRegistry';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { answerForMeeting } from '../services/meetingPipeline/join/placeholderAnswer';
import { normalisePath } from '../core/protectedPaths';
import { answerText } from '../services/meetingPipeline/join/answerText';
import { forMeeting } from '../services/meetingPipeline/join/placeholders';
import { createPlaudVaultPort } from '../services/plaudImport/plaudWriter';
import { doneSays } from '../ui/components/joinWords';
import { isoDay, pad2 } from '../utils/smallHelpers';
import { canBePlaceholder, filesOf, forgetHeld, recentMeetings, readPlaceholders } from '../services/meetingPipeline/join/meetingHold';
import { meetingDocumentsOn, meetingJoinOn } from '../services/plaudImport/plaudGate';
import { uncoverWorkspace } from '../ui/utils/uncoverWorkspace';
import { openMeetingDocuments } from '../ui/modals/MeetingDocumentsModal';
import { PickActionModal, type PickOption } from '../ui/modals/PickActionModal';
import { addHeaderAction } from '../ui/headerAction';
import { isEmptyNote } from '../ui/menuPorts';
import { addMenuProvider } from '../ui/pluginMenu';

/** Write the person's answer and say it. */
export async function sayBelongs(plugin: AIOrganiserPlugin, path: string, belongs: boolean): Promise<void> {
    const file = plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) { new Notice(plugin.t.process.noteMissing, 6000); return; }
    const done = await answerForMeeting(plugin, file, belongs);
    new Notice(done.ok ? (belongs ? doneSays(plugin.t, filesOf(plugin, file)) : plugin.t.meetingJoin.released) : formatGuidance(describeError(plugin.t, done.error)), done.ok ? 6000 : 9000);
}

/** The note in the documents window of its meeting; without a meeting the person chooses one. */
export function joinNote(plugin: AIOrganiserPlugin, path: string, meetingId: string | null): void {
    const meetings = recentMeetings(plugin);
    const own = meetings.find((m) => m.meetingId === meetingId);
    if (own) { openMeetingDocuments(plugin, own.path, { placeholder: path }); return; }
    chooseMeeting(plugin, path);
}

export function chooseMeeting(plugin: AIOrganiserPlugin, path: string): void {
    const t = plugin.t.meetingJoin;
    const wait: PickOption = { label: t.notHere, desc: t.notHereDesc, icon: 'clock', run: () => { void sayBelongs(plugin, path, true); } };
    const likely = readPlaceholders(plugin).suggested.find((p) => p.path === path)?.meetingId;
    const meetings = meetingDocumentsOn(plugin.settings) ? recentMeetings(plugin) : [];
    // The likely one first, then the newest.
    const order = [...meetings.filter((m) => m.meetingId === likely), ...meetings.filter((m) => m.meetingId !== likely)];
    if (order.length === 0) { wait.run(); return; }
    new PickActionModal(plugin.app, t.chooseTitle, [
        ...order.map((m): PickOption => ({ label: m.title, desc: m.day, icon: 'users', run: () => openMeetingDocuments(plugin, m.path, { placeholder: path }) })),
        wait,
    ]).open();
}

/** One press at the end of a call, the same on every device. */
function doneWith(plugin: AIOrganiserPlugin, path: string): void {
    const fits = meetingDocumentsOn(plugin.settings) && readPlaceholders(plugin).suggested.some((p) => p.path === path);
    if (fits) chooseMeeting(plugin, path); else void sayBelongs(plugin, path, true);
}

/** A note for the call that begins now, in the inbox, named by the time and marked, and open for typing. */
async function startMeetingNote(plugin: AIOrganiserPlugin): Promise<void> {
    if (!meetingJoinOn(plugin.settings)) return;
    const folder = plugin.settings.sweepInboxFolders.map(normalisePath).find(Boolean);
    if (folder === undefined) { new Notice(formatGuidance(describeError(plugin.t, 'meeting-note-no-inbox')), 9000); return; }
    const now = new Date();
    const name = `Meeting ${isoDay(now)} ${pad2(now.getHours())}-${pad2(now.getMinutes())}`;
    const vault = createPlaudVaultPort(plugin);
    const text = answerText('\n', true);
    if (!text.ok) return;
    for (let n = 1; n <= 20; n++) {
        const path = `${folder}/${name}${n === 1 ? '' : ` ${n}`}.md`;
        const made = await vault.createNote(path, text.value);
        if (!made.ok && made.error === 'exists') continue;
        if (!made.ok) { new Notice(formatGuidance(describeError(plugin.t, made.error)), 9000); return; }
        const file = plugin.app.vault.getFileByPath(path);
        if (!file) return;
        const leaf = plugin.app.workspace.getLeaf(Platform.isMobile ? false : 'tab');
        await leaf.openFile(file, { active: true, state: { mode: 'source' } });
        uncoverWorkspace(plugin.app);
        if (leaf.view instanceof MarkdownView) { leaf.view.editor.setCursor(leaf.view.editor.lastLine(), 0); leaf.view.editor.focus(); }
        return;
    }
}

const DAY_MS = 24 * 60 * 60_000;
/** A note made for a call: one that is marked, or an inbox note of today. */
function isOfCall(plugin: AIOrganiserPlugin, file: TFile | null): boolean {
    if (!file || !canBePlaceholder(plugin, file)) return false;
    const said = forMeeting(plugin.app.metadataCache.getFileCache(file)?.frontmatter);
    return said === true || (said === null && Date.now() - file.stat.ctime < DAY_MS);
}

export function registerMeetingJoin(plugin: AIOrganiserPlugin): void {
    const id = 'note-for-meeting';
    // What a note is, is read from the metadata: a changed note is asked about again at once
    plugin.registerEvent(plugin.app.metadataCache.on('changed', () => forgetHeld(plugin)));
    plugin.registerEvent(plugin.app.vault.on('rename', () => forgetHeld(plugin)));
    plugin.addCommand({
        id,
        name: actionName(plugin.t, id),
        icon: 'link-2',
        checkCallback: (checking) => {
            const file = plugin.app.workspace.getActiveFile();
            if (!file || !canBePlaceholder(plugin, file)) return false;
            if (!checking) doneWith(plugin, file.path);
            return true;
        },
    });
    addMenuProvider(plugin, (target) => {
        const file = target.kind === 'file' || target.kind === 'editor' ? target.file : null;
        return file && canBePlaceholder(plugin, file) ? [{ id, title: actionName(plugin.t, id), icon: 'link-2', run: () => doneWith(plugin, file.path) }] : [];
    });
    const start = 'new-meeting-note';
    plugin.addCommand({
        id: start,
        name: actionName(plugin.t, start),
        icon: 'notebook-pen',
        checkCallback: (checking) => {
            if (!meetingJoinOn(plugin.settings)) return false;
            if (!checking) void startMeetingNote(plugin);
            return true;
        },
    });
    // Offered on an empty note only: it starts a new note and leaves the clicked one alone
    addMenuProvider(plugin, (target) => {
        const file = target.kind === 'file' || target.kind === 'editor' ? target.file : null;
        if (file?.extension !== 'md' || !meetingJoinOn(plugin.settings) || !isEmptyNote(file, plugin.app.metadataCache.getFileCache(file))) return [];
        return [{ id: start, title: actionName(plugin.t, start), icon: 'notebook-pen', run: () => { void startMeetingNote(plugin); } }];
    });
}

/** The two buttons of a call: start a note in the side bar, and done in the note's own header. */
export function registerMeetingButtons(plugin: AIOrganiserPlugin): void {
    addHeaderAction(plugin, { icon: 'check', title: actionName(plugin.t, 'note-for-meeting'), byContent: true, wants: (file) => isOfCall(plugin, file), run: (view) => { if (view.file) doneWith(plugin, view.file.path); } });
    if (meetingJoinOn(plugin.settings)) plugin.addRibbonIcon('notebook-pen', actionName(plugin.t, 'new-meeting-note'), () => { void startMeetingNote(plugin); });
}
