/**
 * A promised result written into its project's note: one plain bullet under "Wanted results", with a link back to the action's own line.
 * That link is also how a repeat finds the bullet, so sending again never writes it twice. A bullet, never a checkbox: the weekly review reads
 * any open checkbox in a project note as a next action.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { assertWritable } from '../../core/protectedPaths';
import { logger } from '../../utils/logger';
import { insertItem } from '../../utils/noteSection';
import { oneLine } from '../../utils/smallHelpers';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { getProjectService } from './projectService';
import { RESULT_SECTION, hasResultFor, type LinkResolver, type ResultOrigin } from './resultLink';

export interface WantedResult extends ResultOrigin {
    /** The action's words */
    words: string;
    due?: string;
}

/** `30 April 2027`; a value that is not a day is left out. */
function longDay(due: string | undefined): string {
    if (!due || !/^\d{4}-\d{2}-\d{2}$/.test(due)) return '';
    const day = new Date(`${due}T12:00:00`);
    return Number.isNaN(day.getTime()) ? '' : day.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

function resultLine(plugin: AIOrganiserPlugin, input: WantedResult, projectPath: string): string {
    // Words that start like a task mark would make the bullet a checkbox, which the weekly review reads as a next action
    const words = oneLine(input.words).replace(/^(?:\[.?\]\s*)+/, '').slice(0, 300);
    const day = longDay(input.due);
    const file = plugin.app.vault.getAbstractFileByPath(input.meetingPath);
    const name = input.meetingPath.slice(input.meetingPath.lastIndexOf('/') + 1).replace(/\.md$/i, '');
    const link = file instanceof TFile
        ? plugin.app.fileManager.generateMarkdownLink(file, projectPath, `#^${input.blockId}`, name)
        : `[[${input.meetingPath.replace(/\.md$/i, '')}#^${input.blockId}|${name}]]`;
    return `- ${words}${day ? `, by ${day}` : ''} ${link}`;
}

export const linkResolver = (plugin: AIOrganiserPlugin): LinkResolver => (target, from) => plugin.app.metadataCache.getFirstLinkpathDest(target, from)?.path ?? null;

/** The note with the result in it (unchanged when it is there already). */
export const withResult = (plugin: AIOrganiserPlugin, text: string, input: WantedResult, projectPath: string): string =>
    hasResultFor(text, input, projectPath, linkResolver(plugin)) ? text : insertItem(text, RESULT_SECTION, resultLine(plugin, input, projectPath)).text;

/** Add the result to an existing project note, on the live text, and read it back. */
export async function writeResult(plugin: AIOrganiserPlugin, projectPath: string, input: WantedResult): Promise<Result<{ already: boolean }>> {
    try {
        const file = plugin.app.vault.getAbstractFileByPath(projectPath);
        if (!(file instanceof TFile)) return err('project-not-found');
        const baseline = await plugin.app.vault.read(file);
        if (hasResultFor(baseline, input, projectPath, linkResolver(plugin))) return ok({ already: true });
        if (!assertWritable(plugin.settings, 'modify', projectPath).ok) return err('protected-path');
        const edited = await applyNoteEdit(plugin, {
            kind: 'composite', filePath: projectPath, baseline,
            recompute: (current) => ok({ content: withResult(plugin, current, input, projectPath) }),
            // The person just chose this project and typed the step: a diff of one added line would be noise. The guards still apply.
        }, { review: false });
        if (!edited.ok) return err(edited.error);
        return hasResultFor(await plugin.app.vault.read(file), input, projectPath, linkResolver(plugin)) ? ok({ already: false }) : err('write-failed');
    } catch (e) {
        logger.error('Projects', 'The result could not be written', e);
        return err('write-failed');
    }
}

export const projectName = (notePath: string): string => notePath.slice(notePath.lastIndexOf('/') + 1).replace(/\.md$/i, '');

/** The existing project with this id, as it stands now. */
export function findProject(plugin: AIOrganiserPlugin, aioId: string): Result<{ aioId: string; path: string }> {
    const service = getProjectService(plugin);
    if (!service) return err('project-not-found');
    const found = service.resolveProject(aioId);
    return found.ok ? ok({ aioId: found.value.aioId, path: found.value.notePath }) : err(found.error);
}
