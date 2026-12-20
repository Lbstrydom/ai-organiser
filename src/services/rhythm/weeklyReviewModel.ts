/**
 * The pure half of the weekly review: which steps exist, which waiting lines are old, which projects have no next action in the notes, and
 * the order of the agendas. Plain data in and out; no Obsidian, no file read, nothing written. The readers are `weeklyReviewService.ts`.
 */
import type { ReportItem } from '../inboxSweep/sweepReport';

/** A waiting line older than this many days is shown in the waiting step. A constant, not a setting. */
export const OLD_WAITING_DAYS = 14;
/** Rows drawn per step before "Show 5 more". */
export const STEP_ROWS = 5;

export const STEP_ORDER = ['inbox', 'setAside', 'meetings', 'waiting', 'projects', 'agendas'] as const;
export type StepId = typeof STEP_ORDER[number];

/** One source of a step: never an empty list for a failure. */
export type Source<T> = { state: 'loading' } | { state: 'absent' } | { state: 'failed'; error: string } | { state: 'ok'; value: T };

/** The steps there are, in order. A step whose source does not exist is left out and the numbers count what is there. */
export function planSteps(exists: Readonly<Record<StepId, boolean>>): StepId[] {
    return STEP_ORDER.filter((id) => exists[id]);
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const toUtc = (day: string): number | null => {
    const m = DAY.exec(day);
    if (!m) return null;
    const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return new Date(t).toISOString().slice(0, 10) === day ? t : null;
};

/** Whole days from `day` to `today`; null when either is not a real day. */
export function daysBetween(day: string, today: string): number | null {
    const a = toUtc(day);
    const b = toUtc(today);
    return a === null || b === null ? null : Math.round((b - a) / 86_400_000);
}

/**
 * The unticked waiting-for lines (with or without a name) of report sections older than 14 days, oldest first. A line of a section without a
 * real day is not here (the reader never produces one); a ticked line never is.
 */
export function oldWaitingLines(items: readonly ReportItem[], today: string, days = OLD_WAITING_DAYS): ReportItem[] {
    return items
        .filter((i) => !i.ticked && i.waiting !== null && (daysBetween(i.day, today) ?? 0) > days)
        .sort((a, b) => a.day.localeCompare(b.day) || a.line - b.line);
}

/** Statuses that take a project out of the review: it is not waiting for a next action. */
export const CLOSED_STATUSES: readonly string[] = ['done', 'complete', 'completed', 'closed', 'cancelled', 'canceled', 'archived', 'on-hold', 'on hold', 'paused', 'someday'];

const isArchivePath = (folder: string): boolean => folder.split('/').some((s) => /^archives?$/i.test(s.trim()));

export interface ProjectCandidate {
    aioId: string;
    notePath: string;
    folder: string;
    rootKind: string | null;
    status: string;
    /** Another note carries the same id */
    duplicate: boolean;
    /** Set aside with a return date that has not come */
    setAside: boolean;
    /** The note has an unticked checkbox of its own */
    ownOpenCheckbox: boolean;
}

/** A sweep report line that names a project or a someday item is not a next action; a waiting-for line is (the project is moving). */
export const countsAsNextAction = (text: string): boolean => !/^(?:project|someday):\s/i.test(text);

/** The ids of projects that a report line keeps moving. Each distinct source is resolved once. */
export function projectsMoving(items: readonly ReportItem[], projectOfSource: (source: string) => string | null): Set<string> {
    const out = new Set<string>();
    const seen = new Map<string, string | null>();
    for (const item of items) {
        if (item.ticked || item.source === null || !countsAsNextAction(item.text)) continue;
        let id = seen.get(item.source);
        if (id === undefined) { id = projectOfSource(item.source); seen.set(item.source, id); }
        if (id) out.add(id);
    }
    return out;
}

/** Projects with no next action in the notes: every rule of the plan, in one place. Sorted by path. */
export function projectsWithoutNextAction(projects: readonly ProjectCandidate[], moving: ReadonlySet<string>): ProjectCandidate[] {
    return projects
        .filter((p) => p.rootKind !== 'archive' && !isArchivePath(p.folder) && !p.duplicate && !p.setAside
            && !CLOSED_STATUSES.includes(p.status.trim().toLowerCase()) && !p.ownOpenCheckbox && !moving.has(p.aioId))
        .sort((a, b) => a.notePath.localeCompare(b.notePath));
}

export interface AgendaCandidate { path: string; name: string; text: string; day: string | null }

/** People with a date first, soonest first; then the others ("No date yet"), by name. */
export function orderAgendas(rows: readonly AgendaCandidate[]): AgendaCandidate[] {
    const dated = rows.filter((r) => r.day !== null).sort((a, b) => (a.day as string).localeCompare(b.day as string) || a.name.localeCompare(b.name));
    const rest = rows.filter((r) => r.day === null).sort((a, b) => a.name.localeCompare(b.name));
    return [...dated, ...rest];
}

/** The rows of one step drawn so far and how many remain behind "Show 5 more". */
export function stepSlice<T>(rows: readonly T[], shown: number): { rows: T[]; more: number } {
    return { rows: rows.slice(0, shown), more: Math.max(0, rows.length - shown) };
}
