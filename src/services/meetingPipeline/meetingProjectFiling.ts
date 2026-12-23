/**
 * The project half of a send: check the step, find or name the project, make sure neither note is kept out, then write the result. Takes words,
 * date, source and block id, not a meeting row, so another review can call it. Nothing is written when a check fails.
 */
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { checkKeptIn, checkSource } from '../inboxSweep/sweepCommit';
import { countsAsNextAction } from '../rhythm/weeklyReviewModel';
import { getProjectService } from '../projects/projectService';
import { findProject, projectName, withResult, writeResult, type WantedResult } from '../projects/projectResult';

export type ProjectPick = { aioId: string } | { newName: string };
export interface FiledProject { aioId: string; path: string; name: string }

export const MAX_STEP = 300;

/** One line of 1 to 300 characters that the weekly review reads as a next action. */
export function checkStep(raw: string): Result<string> {
    const step = raw.trim();
    return step !== '' && step.length <= MAX_STEP && !/[\r\n]/.test(step) && countsAsNextAction(step) ? ok(step) : err('meeting-step-invalid');
}

/** `made`: projects this send already created, by lower-case name, so a second row with the same new name uses the first one's. */
export async function fileResult(plugin: AIOrganiserPlugin, pick: ProjectPick, input: WantedResult, made: Map<string, FiledProject>): Promise<Result<FiledProject>> {
    const meeting = await checkSource(plugin, input.meetingPath, '', true);
    if (meeting !== 'ok') return err(meeting === 'missing' ? 'plaud-process-note-changed' : 'meeting-project-kept-out');
    const known = 'newName' in pick ? made.get(pick.newName.trim().toLowerCase()) : undefined;
    if ('newName' in pick && !known) {
        const service = getProjectService(plugin);
        if (!service) return err('project-not-found');
        const created = await service.createProject(pick.newName, input, (path, text) => {
            const body = withResult(plugin, text, input, path);
            return checkKeptIn(plugin, path, body).then((kept) => (kept ? ok(body) : err('meeting-project-kept-out')));
        });
        if (!created.ok) return err(created.error);
        const project = { aioId: created.value.aioId, path: created.value.notePath, name: projectName(created.value.notePath) };
        // Also a note an earlier try made, which may have been kept out since
        if (await checkSource(plugin, project.path, '', true) !== 'ok') return err('meeting-project-kept-out');
        made.set(pick.newName.trim().toLowerCase(), project);
        return ok(project);
    }
    const found = known ? ok(known) : findProject(plugin, (pick as { aioId: string }).aioId);
    if (!found.ok) return err(found.error);
    const path = found.value.path;
    const source = await checkSource(plugin, path, '', true);
    if (source !== 'ok') return err(source === 'missing' ? 'project-not-found' : 'meeting-project-kept-out');
    const written = await writeResult(plugin, path, input);
    return written.ok ? ok({ aioId: found.value.aioId, path, name: projectName(path) }) : err(written.error);
}
