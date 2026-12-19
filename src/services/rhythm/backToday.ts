/**
 * "Back today": notes whose return date has come, for any note in the vault. Pure: the scan hands in the candidates (from the metadata cache),
 * the caller says which paths another group already lists, so each note is on the page once and counted once. A note in a protected folder is
 * listed with Open only and not counted: the plugin never writes it, so the person changes the date in the note itself.
 */
import type { ProcessItem } from '../process/processProjection';
import { dayString } from '../filing/laterDate';

/** `day` is '' when the date is unreadable: it counts as due, so a typo never hides a note. */
export interface DueNote { path: string; title: string; day: string; protected: boolean }

export function backTodayItems(due: readonly DueNote[], taken: ReadonlySet<string>, now: number): ProcessItem[] {
    const today = dayString(new Date(now));
    return [...due]
        .filter((d) => !taken.has(d.path))
        .sort((a, b) => a.day.localeCompare(b.day) || a.title.localeCompare(b.title) || a.path.localeCompare(b.path))
        .map((d): ProcessItem => ({
            sourceId: `later:${d.path}`,
            group: 'backToday',
            title: d.title,
            ...(d.day !== '' && d.day < today ? { detail: d.day } : {}),
            ...(d.protected ? { heldReason: 'later-protected', uncounted: true, actions: ['open' as const] } : { actions: ['open' as const, 'later' as const, 'done' as const] }),
            route: { type: 'open-note', path: d.path },
            path: d.path,
        }));
}
