/**
 * What the person sees of the recording clean-up when they file a meeting note, or name the speakers of a filed one: the one-time question, the question about a long silence,
 * and what to say afterwards. The rules are in `services/meetingPipeline/recordingCleanup`.
 */
import type AIOrganiserPlugin from '../main';
import { binRecording, checkRecording, SILENT_REASONS, type CleanupPorts, type KeepReason, type Restored, type Silence } from '../services/meetingPipeline/recordingCleanup/cleanup';
import { cleanupPorts } from '../services/meetingPipeline/recordingCleanup/ports';
import { formatClock } from '../services/meetingPipeline/transcriptFile';
import { logger } from '../utils/logger';
import { doneNotice } from './components/doneNotice';
import { Notice } from 'obsidian';
import { answerWithModal } from './modals/ConfirmationModal';

/** `text`: one sentence for the filing notice. `undo`: puts the recording back and says what it could not. */
export interface CleanedUp { text: string; undo?: (notePath: string) => Promise<string | null> }

const kept = (plugin: AIOrganiserPlugin, why: KeepReason): CleanedUp | null =>
    SILENT_REASONS.has(why) || why === 'marked' ? null : { text: plugin.t.recordingCleanup.kept.replace('{reason}', () => plugin.t.recordingCleanup.reasons[why]) };

export function describeSilences(plugin: AIOrganiserPlugin, silences: readonly Silence[]): string {
    const t = plugin.t.recordingCleanup;
    return silences.map((s) => (s.end ? t.silentEnd : t.silentGap)
        .replace('{length}', String(Math.round(s.lengthSec / 60))).replace('{from}', formatClock(s.fromSec))).join(' ');
}

const restoreText = (plugin: AIOrganiserPlugin, r: Restored): string | null =>
    !r.file ? plugin.t.recordingCleanup.notRestored : r.line ? null : plugin.t.recordingCleanup.lineNotRestored;

/** After a note was filed. Never rejects; null when there is nothing to say. */
export async function cleanAfterFiling(plugin: AIOrganiserPlugin, notePath: string, ports: CleanupPorts = cleanupPorts(plugin)): Promise<CleanedUp | null> {
    const t = plugin.t.recordingCleanup;
    try {
        if (plugin.settings.recordingCleanup === 'off') return null;
        const first = await checkRecording(ports, notePath);
        if (first.kind === 'keep') return kept(plugin, first.why);
        if (plugin.settings.recordingCleanup === 'unset') {
            const answer = await answerWithModal(plugin, t.askTitle, t.askBody, { confirm: t.askYes, cancel: t.askNo });
            // Closed without an answer: asked again another time
            if (answer === 'closed') return { text: t.keptNow };
            plugin.settings.recordingCleanup = answer === 'yes' ? 'on' : 'off';
            await plugin.saveSettings();
            if (answer === 'no') return { text: t.keptNow };
        }
        const { silences } = first.found;
        // Keeping is the safe answer, so it is the highlighted button; only the other one bins, and closing keeps
        if (silences.length > 0 && (await answerWithModal(plugin, t.silentTitle, `${describeSilences(plugin, silences)} ${t.silentBody}`, { confirm: t.silentNo, cancel: t.silentYes, focusConfirm: true })) !== 'no') {
            return { text: t.keptNow };
        }
        // Switched off while a question stood open
        if (plugin.settings.recordingCleanup !== 'on') return { text: t.keptNow };
        const done = await binRecording(ports, notePath, silences);
        if (!done.ok) { logger.warn('MeetingPipeline', `The recording could not be cleaned up (${done.error})`); return { text: t.keptNow }; }
        const out = done.value;
        if (out.kind === 'keep') return kept(plugin, out.why);
        if (out.kind === 'ask' || out.kind === 'restored') return kept(plugin, 'changed');
        if (out.kind === 'note-unchanged') return { text: t.noteUnchanged };
        return { text: t.binned, undo: async (at) => restoreText(plugin, await out.undo(at)) };
    } catch (e) {
        logger.warn('MeetingPipeline', 'The recording could not be cleaned up', e);
        return { text: t.keptNow };
    }
}

/**
 * After speakers were named: the recording of a note that was filed before then. A note that still waits to be filed is left to filing,
 * without a word. `notePath` answers where the note is now, also at the time of an Undo.
 */
export async function cleanAfterNaming(plugin: AIOrganiserPlugin, notePath: () => string | null, ports: CleanupPorts = cleanupPorts(plugin)): Promise<void> {
    const at = notePath();
    if (at === null || ports.notYetFiled(at)) return;
    const out = await cleanAfterFiling(plugin, at, ports);
    if (!out) return;
    const { undo } = out;
    if (!undo) { new Notice(out.text, 9000); return; }
    doneNotice(out.text, async () => {
        const back = await undo(notePath() ?? at);
        if (back) new Notice(back, 12000);
    }, plugin.t.filing.undo, undefined, plugin.t.filing.next);
}
