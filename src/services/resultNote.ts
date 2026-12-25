/** A result about a file that is no note, a PDF or a picture, in a note of its own: the open note has nothing to do with it. */
import { Notice, type TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { assertWritable } from '../core/protectedPaths';
import { err, ok, type Result } from '../core/result';
import { logger } from '../utils/logger';
import { getAvailableFilePath, sanitizeFileName } from '../utils/minutesUtils';

/** Makes the note where Obsidian puts new notes for `source`, with a link to it on top. Never over a file that is there. */
export async function createResultNote(plugin: AIOrganiserPlugin, source: TFile, name: string, body: string): Promise<Result<TFile>> {
    const { fileManager, vault } = plugin.app;
    try {
        const folder = fileManager.getNewFileParent(source.path).path;
        const path = await getAvailableFilePath(vault, folder === '/' ? '' : folder, `${sanitizeFileName(name)}.md`);
        const allowed = assertWritable(plugin.settings, 'create', path);
        if (!allowed.ok) return allowed;
        return ok(await vault.create(path, `${fileManager.generateMarkdownLink(source, path)}\n\n${body.trim()}\n`));
    } catch (e) {
        logger.error('Notes', 'A result could not be saved as a new note', e);
        return err('write-failed');
    }
}

/** The same, and says how it went. */
export async function saveResultNote(plugin: AIOrganiserPlugin, source: TFile, name: string, body: string): Promise<boolean> {
    const made = await createResultNote(plugin, source, name, body);
    new Notice(made.ok ? plugin.t.messages.savedAsNewNote.replace('{note}', () => made.value.basename) : formatGuidance(describeError(plugin.t, made.error)), 8000);
    return made.ok;
}
