/**
 * "This note belongs to a meeting…": the other way round, from the inbox note. On a computer the person picks the recorded meeting and the
 * documents window opens with the note in it; without a recording yet, or on a phone, the note is marked and waits for its meeting.
 */
import { Notice, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { actionName } from '../core/actionRegistry';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { answerForMeeting } from '../services/meetingPipeline/join/placeholderAnswer';
import { canBePlaceholder, forgetHeld, recentMeetings, readPlaceholders } from '../services/meetingPipeline/join/meetingHold';
import { meetingDocumentsOn } from '../services/plaudImport/plaudGate';
import { openMeetingDocuments } from '../ui/modals/MeetingDocumentsModal';
import { PickActionModal, type PickOption } from '../ui/modals/PickActionModal';
import { addMenuProvider } from '../ui/pluginMenu';

/** Meetings offered in the list */
const MEETINGS_SHOWN = 12;

/** Write the person's answer and say it. */
export async function sayBelongs(plugin: AIOrganiserPlugin, path: string, belongs: boolean): Promise<void> {
    const file = plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) { new Notice(plugin.t.process.noteMissing, 6000); return; }
    const done = await answerForMeeting(plugin, file, belongs);
    new Notice(done.ok ? (belongs ? plugin.t.meetingJoin.marked : plugin.t.meetingJoin.released) : formatGuidance(describeError(plugin.t, done.error)), done.ok ? 6000 : 9000);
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
    const order = [...meetings.filter((m) => m.meetingId === likely), ...meetings.filter((m) => m.meetingId !== likely)].slice(0, MEETINGS_SHOWN);
    if (order.length === 0) { wait.run(); return; }
    new PickActionModal(plugin.app, t.chooseTitle, [
        ...order.map((m): PickOption => ({ label: m.title, desc: m.day, icon: 'users', run: () => openMeetingDocuments(plugin, m.path, { placeholder: path }) })),
        wait,
    ]).open();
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
            if (!checking) chooseMeeting(plugin, file.path);
            return true;
        },
    });
    addMenuProvider(plugin, (target) => {
        const file = target.kind === 'file' || target.kind === 'editor' ? target.file : null;
        return file && canBePlaceholder(plugin, file) ? [{ id, title: actionName(plugin.t, id), icon: 'link-2', priority: 'cursor' as const, run: () => chooseMeeting(plugin, file.path) }] : [];
    });
}
