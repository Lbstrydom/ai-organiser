/**
 * What an AI wrote for a note: put in that note, wherever the person is by now, and never lost when it cannot be written.
 */
import { type Job } from '../core/jobIcons';
import { jobNotice } from './components/jobNotice';
import { Notice } from 'obsidian';
import { err, ok, type Result } from '../core/result';
import type AIOrganiserPlugin from '../main';
import { applyNoteEdit, type EditSnapshot, type NoteTarget } from '../services/noteEdit/applyNoteEdit';
import { findEditorForFile } from '../services/noteEdit/noteWritePort';
import { NoteMutation } from '../services/noteEdit/noteMutation';
import type { Translations } from '../i18n/types';
import { mainEnd } from '../utils/keptSection';
import { logger } from '../utils/logger';
import { doneNotice } from './components/doneNotice';
import { SummaryResultModal, type SummaryResultAction } from './modals/SummaryResultModal';

/** What to do with the note, in order. The place is the one in `snap`: as it is now, or as it was when another note is open there. */
export type NoteSteps = (note: NoteMutation, snap: EditSnapshot) => NoteMutation;

/** A message about a text that was rewritten, with a sentence about the person's text below "Kept for later" when there is some: that stays as it is. */
export const withTextBelow = (t: Translations, before: string, said: string): string => (mainEnd(before)?.after ? `${said}. ${t.messages.textBelowKept}` : said);

/**
 * Say where the text went, with Undo: the note goes back to `before`. Changed since `after`, it is not touched, and
 * the write seam says so.
 */
export function offerUndo(plugin: AIOrganiserPlugin, into: NoteTarget, before: string, after: string, said: string): void {
    if (after === before) { jobNotice('summarize', said, 3000); return; }
    doneNotice(said, async () => {
        const done = await applyNoteEdit(plugin, { kind: 'full-replace', filePath: into.file.path, baseline: after, nextContent: before }, { review: false });
        if (done.ok) new Notice(plugin.t.messages.insertUndone, 3000);
    }, plugin.t.messages.undo, undefined, '', 'summarize');
}

/** True when the text was copied, false when the clipboard refused it. Says which. */
export async function copyText(plugin: AIOrganiserPlugin, text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);
        new Notice(plugin.t.messages.copiedToClipboard);
        return true;
    } catch (e) {
        logger.warn('NoteEdit', 'Could not copy the text', e);
        new Notice(plugin.t.digitisation.copyFailed);
        return false;
    }
}

/**
 * Show a result in a window with insert, copy and discard, or insert it directly. Returns the user's action, undefined when inserting
 * directly. A text that could be neither written nor copied stays in its window; one that was only copied counts as not inserted.
 */
export async function showResultOrInsert(
    plugin: AIOrganiserPlugin,
    output: string,
    doInsert: () => Promise<boolean>,
    showPreview: boolean,
    /** What to say after a write; `null` when `doInsert` says itself where the text went. */
    noticeMessage?: string | (() => string) | null,
    title?: string,
    /** What the main button says, when the text does not go to the cursor. */
    insertLabel?: string,
    /** Where the text will go, in a sentence. */
    where?: string,
    job?: Job
): Promise<SummaryResultAction | undefined> {
    if (!showPreview) {
        if (await doInsert() || await copyText(plugin, output)) return undefined;
        title = plugin.t.modals.summaryResult.unwritten;
    }
    for (;;) {
        const action = await new Promise<SummaryResultAction>((resolve) => new SummaryResultModal(plugin.app, plugin, output, resolve, title, insertLabel, where).open());
        if (action === 'discard') return action;
        // doInsert routes through the applyNoteEdit write seam, which says itself why a write did not happen
        if (action === 'cursor' && await doInsert()) {
            if (noticeMessage !== null) {
                const message = (typeof noticeMessage === 'function' ? noticeMessage() : noticeMessage) || plugin.t.messages.summaryInserted;
                if (job) jobNotice(job, message); else new Notice(message);
            }
            return action;
        }
        if (await copyText(plugin, output)) return 'copy';
    }
}

/** What to say after a write: `said`, or the note's name when another note is in front by now. */
export function writtenIn(plugin: AIOrganiserPlugin, into: NoteTarget, said: string): string {
    return plugin.app.workspace.getActiveFile() === into.file ? said : plugin.t.messages.writtenInNote.replace('{note}', () => into.file.basename);
}

/** The held note's text as it is now, wherever it is open. */
export async function readNote(plugin: AIOrganiserPlugin, into: NoteTarget): Promise<Result<string>> {
    try {
        return ok(into.openText() ?? findEditorForFile(plugin.app, into.file)?.getValue() ?? await plugin.app.vault.read(into.file));
    } catch (e) {
        logger.warn('NoteEdit', 'Could not read the note', e);
        return err('note-unreadable');
    }
}

/** The same; as it was at the start when it can no longer be read. */
export async function textOf(plugin: AIOrganiserPlugin, into: NoteTarget): Promise<string> {
    const now = await readNote(plugin, into);
    return now.ok ? now.value : into.snapshot().baseline;
}

/** Change the held note. A write that did not happen has been explained by then. */
export const writeInto = async (plugin: AIOrganiserPlugin, into: NoteTarget, steps: NoteSteps): Promise<boolean> => (await writeSteps(plugin, into, steps)).ok;

/** The same, with the reason. A step of the caller that refused is explained by the caller. */
export async function writeSteps(plugin: AIOrganiserPlugin, into: NoteTarget, steps: NoteSteps): Promise<Result<void>> {
    const snap = into.snapshot();
    const recompute = steps(new NoteMutation(), snap).build();
    // Tried on the text of now: the note can have been changed between the start and the moment its tab was given another note
    return applyNoteEdit(plugin, { kind: 'composite', filePath: snap.filePath, baseline: await textOf(plugin, into), recompute }, { review: false });
}

/** Write `text` in the held note, and say so with `said` (null: only when another note is in front by now). When that cannot be done the text is copied, and when that fails too it stays in a window. */
export async function writeResult(plugin: AIOrganiserPlugin, into: NoteTarget, text: string, steps: NoteSteps, said: string | null, job?: Job): Promise<boolean> {
    if (await writeInto(plugin, into, steps)) {
        const message = writtenIn(plugin, into, said ?? '');
        if (message) { if (job) jobNotice(job, message, 3000); else new Notice(message, 3000); }
        return true;
    }
    return keepText(plugin, text, () => writeInto(plugin, into, steps), () => writtenIn(plugin, into, said ?? plugin.t.messages.writtenInNote.replace('{note}', () => into.file.basename)), job);
}

/** Copy a text that could not be written; a window with another try when the clipboard refuses it. True when it was written after all. */
export async function keepText(plugin: AIOrganiserPlugin, text: string, again: () => Promise<boolean>, said: string | (() => string), job?: Job): Promise<boolean> {
    if (await copyText(plugin, text)) return false;
    return await showResultOrInsert(plugin, text, again, true, said, plugin.t.modals.summaryResult.unwritten, undefined, undefined, job) === 'cursor';
}
