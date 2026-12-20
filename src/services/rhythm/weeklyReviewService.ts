/**
 * The readers behind the weekly review. Each source comes back as its own state (never an empty list for a failure): the sweep report is read
 * once, projects come from the project index and the metadata cache, agenda notes are read once each, a few at a time. Nothing here writes a note,
 * saves a setting or calls a provider or Google: the review only looks. A button on a row does the writing, for that row.
 */
import type AIOrganiserPlugin from '../../main';
import { dayString, writtenDay, LATER_KEY } from '../filing/laterDate';
import type { ReportItem } from '../inboxSweep/sweepReport';
import { getProjectService } from '../projects/projectService';
import { agendaFactsFor } from './agendaRows';
import { personIndex } from './personNotes';
import { readReport, type ReportState } from './reportItems';
import { logger } from '../../utils/logger';
import {
    oldWaitingLines, orderAgendas, projectsMoving, projectsWithoutNextAction,
    type AgendaCandidate, type ProjectCandidate, type Source,
} from './weeklyReviewModel';

/** Agenda notes are read this many at a time, and the screen is given back between the groups. */
export const AGENDA_CHUNK = 25;

export interface ProjectsStep { rows: ProjectCandidate[]; /** The report could not be read, so a project may have a next action there */ reportFailed: boolean; /** Projects whose note could not be read from the cache, so nothing is claimed about them */ unchecked: number }

export interface ReviewData {
    today: string;
    waiting: Source<ReportItem[]>;
    projects: Source<ProjectsStep>;
    agendas: Source<AgendaCandidate[]>;
}

const give = (): Promise<void> => new Promise((r) => window.setTimeout(r, 0));

function waitingSource(report: ReportState, today: string): Source<ReportItem[]> {
    if (report.state === 'absent') return { state: 'absent' };
    if (report.state === 'failed') return { state: 'failed', error: report.error };
    return { state: 'ok', value: oldWaitingLines(report.items, today) };
}

function projectsSource(plugin: AIOrganiserPlugin, report: ReportState, setAside: ReadonlySet<string>): Source<ProjectsStep> {
    const service = getProjectService(plugin);
    if (!service) return { state: 'absent' };
    try {
        const index = service.index();
        if (index.projects.length === 0) return { state: 'absent' };
        const { metadataCache, vault } = plugin.app;
        let unchecked = 0;
        const candidates: ProjectCandidate[] = [];
        for (const p of index.projects) {
            const file = vault.getAbstractFileByPath(p.notePath);
            const cache = file ? metadataCache.getFileCache(file as never) : null;
            // A note or cache that is not there says nothing about its checkboxes: it is counted, never listed as "no next action".
            if (!cache) { unchecked++; continue; }
            candidates.push({
                aioId: p.aioId, notePath: p.notePath, folder: p.folder, rootKind: p.rootKind, status: p.status,
                duplicate: index.duplicates.has(p.aioId), setAside: setAside.has(p.notePath),
                ownOpenCheckbox: (cache.listItems ?? []).some((li) => li.task === ' '),
            });
        }
        const reportPath = (plugin.settings.sweepReportPath ?? '').trim();
        const moving = report.state === 'ok'
            ? projectsMoving(report.items, (source) => {
                const target = metadataCache.getFirstLinkpathDest(source, reportPath)?.path;
                if (!target) return null;
                const found = service.resolveSourceProject(target);
                return found.kind === 'project' ? found.aioId : null;
            })
            : new Set<string>();
        return { state: 'ok', value: { rows: projectsWithoutNextAction(candidates, moving), reportFailed: report.state === 'failed', unchecked } };
    } catch (e) {
        logger.warn('Rhythm', 'The projects of the review could not be read', e);
        return { state: 'failed', error: 'unknown' };
    }
}

async function agendasSource(plugin: AIOrganiserPlugin): Promise<Source<AgendaCandidate[]>> {
    if ((plugin.settings.peopleNotesFolder ?? '').trim() === '') return { state: 'absent' };
    try {
        const index = personIndex(plugin);
        if (!index.ok) return { state: 'failed', error: index.error };
        const people = index.value.people;
        if (people.length === 0) return { state: 'absent' };
        const { metadataCache, vault } = plugin.app;
        const out: AgendaCandidate[] = [];
        for (let at = 0; at < people.length; at += AGENDA_CHUNK) {
            if (at > 0) await give();
            for (const f of await agendaFactsFor(plugin, index.value, people.slice(at, at + AGENDA_CHUNK), plugin.t.rhythm)) {
                const file = vault.getAbstractFileByPath(f.path);
                const fm = file ? (metadataCache.getFileCache(file as never)?.frontmatter as Record<string, unknown> | undefined) : undefined;
                out.push({ path: f.path, name: f.name, text: f.text, day: writtenDay(fm?.[LATER_KEY]) });
            }
        }
        return { state: 'ok', value: orderAgendas(out) };
    } catch (e) {
        logger.warn('Rhythm', 'The agendas of the review could not be read', e);
        return { state: 'failed', error: 'unknown' };
    }
}

/**
 * Reads every source the steps 4 to 6 need. The report is read once and shared. `setAside`: the notes set aside until a later day, from the
 * waiting page's own snapshot.
 */
export async function loadReview(plugin: AIOrganiserPlugin, setAside: readonly string[], now = Date.now()): Promise<ReviewData> {
    const today = dayString(new Date(now));
    // The agendas do not depend on the report: both are read at once.
    const [report, agendas] = await Promise.all([readReport(plugin), agendasSource(plugin)]);
    return {
        today,
        waiting: waitingSource(report, today),
        projects: projectsSource(plugin, report, new Set(setAside)),
        agendas,
    };
}
