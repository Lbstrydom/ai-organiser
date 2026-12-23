/**
 * What "Share this meeting…" (`shareMeetingCommand.ts`) needs from the note and to save a Word file: the note's text with unsaved edits, the
 * words the shared version adds, and the file. Changes nothing in the note; no provider and no network.
 */
import { Notice, Platform, type TFile } from 'obsidian';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { ok, type Result } from '../core/result';
import { DEFAULT_SETTINGS, getExportOutputFullPath, type AIOrganiserSettings } from '../core/settings';
import type AIOrganiserPlugin from '../main';
import { DOCUMENT_FONT_SIZE, generateMeetingDocx } from '../services/export/meetingDocxGenerator';
import type { LeftOut, MeetingDocument } from '../services/meetingPipeline/meetingDocument';
import type { ShareLabels } from '../services/meetingPipeline/shareVersion';
import { findEditorForFile } from '../services/noteEdit/noteWritePort';
import { resolveNoteExportTheme } from '../ui/utils/noteExportTheme';
import { saveWordInVault, saveWordWithDialog } from '../ui/utils/saveWordFile';
import { logger } from '../utils/logger';
import { sanitizeFileName } from '../utils/minutesUtils';

/** The note's text: the editor's when it is open for editing, so unsaved edits count; never a Reading view's hidden editor, which can be out of date. */
export async function currentNoteText(plugin: Pick<AIOrganiserPlugin, 'app'>, file: TFile): Promise<string> {
    return findEditorForFile(plugin.app, file)?.getValue() ?? plugin.app.vault.cachedRead(file);
}

export const formatDate = (iso: string, style: 'long' | 'short'): string => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: style, year: 'numeric', timeZone: 'UTC' });

/** The words the shared version of a note adds to the note's own */
export function shareLabels(plugin: Pick<AIOrganiserPlugin, 't'>): ShareLabels {
    const t = plugin.t.meetingPipeline;
    return {
        sections: {
            glance: t.wordGlance, actions: t.wordActions, minutes: t.wordMinutes, summary: t.wordSummary, ideas: t.wordIdeas,
            bottom: t.wordBottomLine, decided: t.wordDecided, open: t.wordStillOpen, next: t.wordNextSteps, agenda: t.wordAgenda, worth: t.wordWorthKnowing, added: t.wordAddedSince,
            inShort: t.wordInShort, changes: t.wordChanges, topics: t.wordTopics, questions: t.wordQuestions, asked: t.wordAsked, meaning: t.wordMeaning, terms: t.wordTerms,
        },
        nobody: t.shareNobody, unnamed: t.shareUnnamed, away: t.shareAway, due: t.shareDue, dateNeeded: t.shareDateNeeded, done: t.shareDone, why: t.wordWhy, formatDate,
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

/** `doc`, as it stands, made into a Word file and saved. False: cancelled, or it failed and the person was told. Never rejects. */
export async function saveMeetingAsWord(plugin: AIOrganiserPlugin, file: TFile, doc: MeetingDocument): Promise<boolean> {
    const fail = (code: string): false => { new Notice(formatGuidance(describeError(plugin.t, code)), 9000); return false; };
    try {
        const theme = await resolveNoteExportTheme(plugin.app, plugin.settings);
        const bytes = await generateMeetingDocx(doc, { labels: shareLabels(plugin), fontFace: theme.fontFace, headingColor: theme.primaryColor, ...documentSizes(plugin.settings, theme) });
        if (!bytes.ok) return fail(bytes.error);
        const saved = await save(plugin, file, bytes.value);
        if (!saved.ok) return fail(saved.error);
        if (saved.value === null) return false;
        new Notice(plugin.t.meetingPipeline.wordSaved.replace('{path}', () => saved.value ?? ''), 6000);
        return true;
    } catch (e) {
        logger.error('MeetingWord', 'the export did not finish', e);
        return fail('meeting-word-failed');
    }
}
