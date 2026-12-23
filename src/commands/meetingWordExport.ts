/**
 * "Export meeting to Word": the open (or right-clicked) meeting or voice note as a Word file to send. Reads the note, unsaved edits
 * included, and changes nothing in it; no provider and no network.
 */
import { Notice, Platform, type TFile } from 'obsidian';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { ok, type Result } from '../core/result';
import { DEFAULT_SETTINGS, getExportOutputFullPath, type AIOrganiserSettings } from '../core/settings';
import type AIOrganiserPlugin from '../main';
import { DOCUMENT_FONT_SIZE, generateMeetingDocx } from '../services/export/meetingDocxGenerator';
import { isMeetingNote } from '../services/meetingPipeline/meetingClaim';
import { parseMeetingDocument, type LeftOut } from '../services/meetingPipeline/meetingDocument';
import { selected, shareSnapshot, type ShareLabels } from '../services/meetingPipeline/shareVersion';
import { findEditorForFile } from '../services/noteEdit/noteWritePort';
import { resolveNoteExportTheme } from '../ui/utils/noteExportTheme';
import { saveWordInVault, saveWordWithDialog } from '../ui/utils/saveWordFile';
import { logger } from '../utils/logger';
import { sanitizeFileName } from '../utils/minutesUtils';

/** The note's text: the editor's when it is open for editing, so unsaved edits count; never a Reading view's hidden editor, which can be out of date. */
export async function currentNoteText(plugin: Pick<AIOrganiserPlugin, 'app'>, file: TFile): Promise<string> {
    return findEditorForFile(plugin.app, file)?.getValue() ?? plugin.app.vault.cachedRead(file);
}

const formatDate = (iso: string, style: 'long' | 'short'): string => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: style, year: 'numeric', timeZone: 'UTC' });

/** The words the shared version of a note adds to the note's own */
export function shareLabels(plugin: Pick<AIOrganiserPlugin, 't'>): ShareLabels {
    const t = plugin.t.meetingPipeline;
    return {
        sections: {
            glance: t.wordGlance, actions: t.wordActions, minutes: t.wordMinutes, summary: t.wordSummary, ideas: t.wordIdeas,
            bottom: t.wordBottomLine, decided: t.wordDecided, open: t.wordStillOpen, next: t.wordNextSteps, agenda: t.wordAgenda, worth: t.wordWorthKnowing, added: t.wordAddedSince,
            inShort: t.wordInShort, changes: t.wordChanges, topics: t.wordTopics, questions: t.wordQuestions, asked: t.wordAsked, meaning: t.wordMeaning, terms: t.wordTerms,
        },
        nobody: t.shareNobody, due: t.shareDue, dateNeeded: t.shareDateNeeded, done: t.shareDone, why: t.wordWhy, formatDate,
    };
}

/** What was left out, named by at most three places, so a missing section is never a surprise. */
export function leftOutText(plugin: Pick<AIOrganiserPlugin, 't'>, leftOut: readonly LeftOut[]): string {
    if (leftOut.length === 0) return '';
    const t = plugin.t.meetingPipeline;
    const name = (l: LeftOut): string => (l.where === 'above' ? t.wordLeftAbove : l.where === 'hidden' ? t.wordLeftHidden : (l.where === 'under' ? t.wordLeftUnder : t.wordLeftSection).split('{heading}').join(l.heading));
    const more = leftOut.length > 3 ? [t.wordLeftMore.replace('{count}', String(leftOut.length - 3))] : [];
    return t.wordLeftOut.replace('{list}', () => [...leftOut.slice(0, 3).map(name), ...more].join(', '));
}

/** Where the file went; null when the person cancelled. */
async function save(plugin: AIOrganiserPlugin, file: TFile, bytes: ArrayBuffer): Promise<Result<string | null>> {
    const name = sanitizeFileName(file.basename);
    if (!Platform.isMobile) {
        const done = await saveWordWithDialog(plugin.app, name, bytes, file.parent && file.parent.path !== '/' ? file.parent.path : '.');
        if (!done.ok) return done;
        if (done.value.state !== 'unavailable') return ok(done.value.state === 'saved' ? done.value.path : null);
    }
    return saveWordInVault(plugin.app, getExportOutputFullPath(plugin.settings), name, bytes);
}

/**
 * The export settings are shared with slides: their untouched body size (14 pt) and their smallest table size are slide sizes, far too
 * large on a page. A size the person chose is used as it is, and a brand keeps its own sizes.
 */
export function documentSizes(s: Pick<AIOrganiserSettings, 'exportFontSize' | 'onBrandByDefault'>, theme: { fontSize: number; minFont?: { table: number } }): { fontSize: number; tableMinFont?: number } {
    if (s.onBrandByDefault) return { fontSize: theme.fontSize, ...(theme.minFont ? { tableMinFont: theme.minFont.table } : {}) };
    return { fontSize: s.exportFontSize === DEFAULT_SETTINGS.exportFontSize ? DOCUMENT_FONT_SIZE : theme.fontSize };
}

let running = false;

export async function exportMeetingToWord(plugin: AIOrganiserPlugin, file?: TFile): Promise<void> {
    const t = plugin.t.meetingPipeline;
    const target = file ?? plugin.app.workspace.getActiveFile();
    if (!target || target.extension !== 'md') { new Notice(t.wordNotMeeting, 6000); return; }
    if (running) return;
    running = true;
    const fail = (code: string): void => { new Notice(formatGuidance(describeError(plugin.t, code)), 9000); };
    try {
        const text = await currentNoteText(plugin, target);
        const identity = isMeetingNote(text);
        if (!identity) { new Notice(t.wordNotMeeting, 6000); return; }
        const doc = parseMeetingDocument(text, { kind: identity.kind, basename: target.basename, myNames: plugin.settings.meetingMyNames });
        if (!doc.ok) { fail(doc.error); return; }
        const theme = await resolveNoteExportTheme(plugin.app, plugin.settings);
        const labels = shareLabels(plugin);
        const bytes = await generateMeetingDocx(selected(shareSnapshot(doc.value, labels), { details: true, out: new Set() }), {
            labels, fontFace: theme.fontFace, headingColor: theme.primaryColor, ...documentSizes(plugin.settings, theme),
        });
        if (!bytes.ok) { fail(bytes.error); return; }
        const saved = await save(plugin, target, bytes.value);
        if (!saved.ok) { fail(saved.error); return; }
        if (saved.value === null) return;
        const left = leftOutText(plugin, doc.value.leftOut);
        new Notice([t.wordSaved.replace('{path}', () => saved.value ?? ''), left].filter((x) => x !== '').join('\n'), left ? 12000 : 6000);
    } catch (e) {
        logger.error('MeetingWord', 'the export did not finish', e);
        fail('meeting-word-failed');
    } finally {
        running = false;
    }
}
