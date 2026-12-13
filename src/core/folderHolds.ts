/**
 * Releasable holds: the optional end conditions and review clock kept BESIDE the protected list.
 *
 * `protectedFolders` stays the only thing that is enforced; an entry with no hold here is protected
 * until the user releases it. Everything in this module is pure. Releasing removes protection, so every
 * doubt (a date that does not parse, a project that cannot be resolved) keeps the hold.
 */
import { normalisePath, rewriteOnRename } from './protectedPaths';

export interface FolderHold {
    /** New on create and on every change of an end condition or review: a stale action compares it. */
    revision: string;
    createdAt: string;
    /** Last day the folder is held (local date, inclusive). */
    until?: string;
    /** `aio-id` of the project whose completion releases the folder. */
    projectId?: string;
    reviewedAt?: string;
}

export type FolderHolds = Record<string, FolderHold>;

/** Project `status` values that mean the work is finished. Compared without case. */
export const COMPLETE_STATUSES: ReadonlySet<string> = new Set(['done', 'completed', 'archived']);

/** Days without a review before a hold with no end is raised as "still needed?". */
export const REVIEW_AFTER_DAYS = 30;

export const holdKey = (path: string): string => normalisePath(path).toLowerCase();

/** True for a real calendar date written `YYYY-MM-DD`. */
export function isCalendarDate(value: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const d = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Today in the device's local time, `YYYY-MM-DD`. */
export function localDate(now: Date): string {
    const two = (n: number): string => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** A stored `YYYY-MM-DD` as "27 Dec 2026" in the device's locale; anything else is shown as stored. */
export function readableDate(value: string, locale?: string): string {
    if (!isCalendarDate(value)) return value;
    const [year, month, day] = value.split('-').map(Number);
    return new Date(year, month - 1, day).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Whole days since the hold was last looked at (or started). */
export function daysUnreviewed(hold: FolderHold, now: Date): number {
    const since = Date.parse(hold.reviewedAt ?? hold.createdAt);
    return Number.isFinite(since) ? Math.max(0, Math.floor((now.getTime() - since) / 86_400_000)) : 0;
}

export function newHold(now: Date, end: { until?: string; projectId?: string } = {}): FolderHold {
    return {
        revision: crypto.randomUUID(),
        createdAt: now.toISOString(),
        ...(end.until ? { until: end.until } : {}),
        ...(end.projectId ? { projectId: end.projectId } : {}),
    };
}

export type ReleaseReason = 'date' | 'project';

/** Why this hold is over, or null to keep it. `statusOf` returns undefined when the project cannot be resolved. */
export function releaseReason(hold: FolderHold, now: Date, statusOf: (projectId: string) => string | undefined): ReleaseReason | null {
    if (hold.until && isCalendarDate(hold.until) && hold.until < localDate(now)) return 'date';
    if (hold.projectId && COMPLETE_STATUSES.has((statusOf(hold.projectId) ?? '').trim().toLowerCase())) return 'project';
    return null;
}

/** A hold with no end at all that nobody has looked at for `REVIEW_AFTER_DAYS`. */
export function isDueForReview(hold: FolderHold, now: Date): boolean {
    if (hold.until || hold.projectId) return false;
    const since = Date.parse(hold.reviewedAt ?? hold.createdAt);
    return Number.isFinite(since) && now.getTime() - since >= REVIEW_AFTER_DAYS * 86_400_000;
}

/** Coerce stored data. A broken entry is dropped, which leaves its folder protected with no end. */
export function normaliseFolderHolds(raw: unknown): FolderHolds {
    const out: FolderHolds = {};
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof value !== 'object' || value === null) continue;
        const v = value as Record<string, unknown>;
        if (typeof v.revision !== 'string' || typeof v.createdAt !== 'string') continue;
        const optional = (name: 'until' | 'projectId' | 'reviewedAt'): Partial<FolderHold> => {
            const field = v[name];
            return typeof field === 'string' && field !== '' ? { [name]: field } : {};
        };
        out[holdKey(key)] = { revision: v.revision, createdAt: v.createdAt, ...optional('until'), ...optional('projectId'), ...optional('reviewedAt') };
    }
    return out;
}

/** Drop metadata for folders that are no longer in the list. */
export function pruneHolds(folders: readonly string[], holds: FolderHolds): FolderHolds {
    const listed = new Set(folders.map(holdKey));
    return Object.fromEntries(Object.entries(holds).filter(([key]) => listed.has(key)));
}

/** Keep metadata attached to a folder that Obsidian renamed or moved. */
export function renameHolds(holds: FolderHolds, oldPath: string, newPath: string): FolderHolds {
    return Object.fromEntries(Object.entries(holds).map(([key, hold]) => {
        const moved = rewriteOnRename([key], oldPath, newPath);
        return [moved.changed ? holdKey(moved.list[0]) : key, hold];
    }));
}
