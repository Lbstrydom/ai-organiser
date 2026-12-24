/**
 * "Share this meeting…": the short version of a meeting or voice note, checked line by line and then copied for Teams or Outlook or saved as
 * a Word file. The note is read once: what goes out is that reading without the lines the person took out. Nothing in the note changes and
 * nothing is sent by the app.
 */
import { Notice, type TFile } from 'obsidian';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import type AIOrganiserPlugin from '../main';
import { pluginContext, summarizeText } from '../services/llmFacade';
import { isMeetingNote } from '../services/meetingPipeline/meetingClaim';
import { parseMeetingDocument, type MeetingDocument } from '../services/meetingPipeline/meetingDocument';
import { buildActionsCopy, buildShareCopy } from '../services/meetingPipeline/shareCopy';
import { isLevels } from '../services/meetingPipeline/meetingNoteFormat';
import { buildPrivacyPrompt, codeFlags, decodePrivacy, shareLines, type PrivateReason, type ShareLine } from '../services/meetingPipeline/sharePrivacy';
import { shareSnapshot } from '../services/meetingPipeline/shareVersion';
import { ShareMeetingModal, type ShareHow } from '../ui/modals/ShareMeetingModal';
import { writeRichClipboard } from '../ui/utils/richClipboard';
import { logger } from '../utils/logger';
import { currentNoteText, formatDate, leftOutText, saveMeetingAsWord, shareLabels } from './meetingWordExport';

const tell = (plugin: AIOrganiserPlugin, code: string): void => { new Notice(formatGuidance(describeError(plugin.t, code)), 9000); };

/** False: nothing was copied, and the person was told. Never rejects. */
async function copy(plugin: AIOrganiserPlugin, how: 'copy' | 'actions', doc: MeetingDocument): Promise<boolean> {
    const labels = shareLabels(plugin);
    let written: Awaited<ReturnType<typeof writeRichClipboard>> = 'failed';
    try {
        written = await writeRichClipboard(how === 'actions' ? buildActionsCopy(doc, labels) : buildShareCopy(doc, labels));
    } catch (e) {
        logger.error('MeetingShare', 'the copy did not finish', e);
    }
    if (written === 'failed') { tell(plugin, 'meeting-share-copy-failed'); return false; }
    const t = plugin.t.meetingPipeline;
    new Notice(written === 'rich' ? t.shareCopied : t.shareCopiedPlain, 5000);
    return true;
}

const CHECK_TIMEOUT_MS = 60_000;

/**
 * One small call to the meeting's own model, under the same consent and keep-out rules as every meeting call. Null: it could not run,
 * and the window says so. Never rejects.
 */
async function privacyCheck(plugin: AIOrganiserPlugin, file: TFile, text: string, lines: readonly ShareLine[]): Promise<Map<string, PrivateReason> | null> {
    try {
        const processing = plugin.plaudImport?.processing;
        if (!processing?.readAllowed(file.path, text) || !(await processing.llmAllowed()).ok) return null;
        const r = await summarizeText(pluginContext(plugin), buildPrivacyPrompt(lines), { maxTokens: 2000, disableThinking: true, timeoutMs: CHECK_TIMEOUT_MS });
        return r.success && r.content && r.truncated !== true ? decodePrivacy(r.content, lines) : null;
    } catch (e) {
        logger.warn('MeetingShare', 'the private lines could not be checked', e);
        return null;
    }
}

/** A second click while the note is still being read opens no second window */
let opening = false;

/** `main`: the button that stands out, by the command the person chose. Never rejects. */
export async function openShareMeeting(plugin: AIOrganiserPlugin, main: 'copy' | 'word', file?: TFile): Promise<void> {
    const t = plugin.t.meetingPipeline;
    const target = file ?? plugin.app.workspace.getActiveFile();
    if (!target || target.extension !== 'md') { new Notice(t.wordNotMeeting, 6000); return; }
    if (opening) return;
    opening = true;
    try {
        const text = await currentNoteText(plugin, target);
        const identity = isMeetingNote(text);
        if (!identity) { new Notice(t.wordNotMeeting, 6000); return; }
        const doc = parseMeetingDocument(text, { kind: identity.kind, basename: target.basename, myNames: plugin.settings.meetingMyNames });
        if (!doc.ok) { tell(plugin, doc.error); return; }
        const run = (how: ShareHow, chosen: MeetingDocument): Promise<boolean> => (how === 'word' ? saveMeetingAsWord(plugin, target, chosen) : copy(plugin, how, chosen));
        const snapshot = shareSnapshot(doc.value, shareLabels(plugin));
        // Notes in levels only: elsewhere the window is as it was
        const lines = isLevels(doc.value.layout ?? 'classic') ? shareLines(snapshot) : null;
        new ShareMeetingModal(plugin.app, {
            ...(lines ? { privacy: { flags: codeFlags(lines), check: () => privacyCheck(plugin, target, text, lines) } } : {}),
            t: plugin.t, snapshot, day: doc.value.date ? formatDate(doc.value.date, 'long') : '',
            leftOut: leftOutText(plugin, doc.value.leftOut), main, run,
        }).open();
    } catch (e) {
        logger.error('MeetingShare', 'the note could not be prepared', e);
        tell(plugin, 'meeting-share-failed');
    } finally {
        opening = false;
    }
}
