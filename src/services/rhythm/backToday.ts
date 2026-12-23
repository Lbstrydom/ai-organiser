/**
 * "Back today": notes whose return date has come, for any note in the vault. Pure: the scan hands in the candidates (from the metadata cache),
 * the caller says which paths another group already lists, so each note is on the page once and counted once. A note in a protected folder is
 * listed with Open only and not counted: the plugin never writes it, so the person changes the date in the note itself.
 */
import type { ProcessItem } from '../process/processProjection';
import { dayString } from '../filing/laterDate';
import type AIOrganiserPlugin from '../../main';
import { logger } from '../../utils/logger';
import { personIndex } from './personNotes';
import { agendaFactsFor } from './agendaRows';
import { lastMet, meetingsOf } from './personMeetings';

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

/**
 * A person's note whose date has come says what is on their agenda: "Anna: 4 topics to raise, waiting for 2 things", with the lines it counts.
 * Only with a people folder set; a note that is no person's, or a person with nothing to say, is left as it was. A failure here never takes the
 * row away: it is only left without the agenda.
 */
export async function withAgendas(plugin: AIOrganiserPlugin, items: ProcessItem[], now = Date.now()): Promise<ProcessItem[]> {
    if ((plugin.settings.peopleNotesFolder ?? '').trim() === '' || items.length === 0) return items;
    try {
        const index = personIndex(plugin);
        if (!index.ok) return items;
        const byPath = new Map(index.value.people.map((p) => [p.path, p]));
        const people = items.flatMap((i) => (i.path && !i.uncounted && byPath.has(i.path) ? [byPath.get(i.path)!] : []));
        if (people.length === 0) return items;
        const facts = new Map((await agendaFactsFor(plugin, index.value, people, plugin.t.rhythm, false)).map((f) => [f.path, f]));
        const today = dayString(new Date(now));
        return items.map((i) => {
            const f = i.path ? facts.get(i.path) : undefined;
            if (!f) return i;
            // "Last met" is only drawn: a failure to find it leaves the agenda as it is.
            let met: ReturnType<typeof lastMet> = null;
            try { met = lastMet(meetingsOf(plugin, f.path), today); } catch (e) { logger.debug('Rhythm', 'Last met could not be read', e); }
            return { ...i, agenda: { text: f.text, waiting: f.waiting, ...(met?.day ? { lastMet: { day: met.day, title: met.title, path: met.path } } : {}) } };
        });
    } catch (e) {
        logger.warn('Rhythm', 'The agendas of Back today could not be read', e);
        return items;
    }
}
