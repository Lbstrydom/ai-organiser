/**
 * The one text for a person: "Anna: 4 topics to raise, waiting for 2 things". Back today, the meetings under a recorded meeting and the weekly
 * review's agenda step all say it through this function, so the same facts always give the same words. A part that is zero is left out; a part
 * that could not be read is said, never shown as zero.
 */
import type AIOrganiserPlugin from '../../main';
import { plural } from '../../utils/plural';
import type { Translations } from '../../i18n/types';
import type { ReportItem } from '../inboxSweep/sweepReport';
import { readTopics, type PersonEntry, type PersonTopics } from './personNotes';
import type { ReportState } from './reportItems';

export type WaitingFacts = { state: 'ok'; items: readonly ReportItem[] } | { state: 'failed' } | { state: 'absent' };

export interface PersonAgendaFacts {
    name: string;
    topics: PersonTopics;
    waiting: WaitingFacts;
}

type Words = Pick<Translations['rhythm'], 'agendaTopics' | 'agendaWaiting' | 'agendaReportFailed' | 'agendaUnreadable'>;

/** The line for a person, or '' when there is nothing to raise, nothing waited for and nothing that could not be read. */
export function personAgendaText(facts: PersonAgendaFacts, words: Words, withName = true): string {
    const parts: string[] = [];
    if (facts.topics.state === 'unavailable') parts.push(words.agendaUnreadable);
    else if (facts.topics.open.length > 0) parts.push(plural(words.agendaTopics, facts.topics.open.length));
    if (facts.waiting.state === 'ok' && facts.waiting.items.length > 0) parts.push(plural(words.agendaWaiting, facts.waiting.items.length));
    // Where the person's name is already the title (Back today) the line is the rest only, with a capital.
    const lead = (text: string): string => (withName ? `${facts.name}: ${text}` : text.charAt(0).toUpperCase() + text.slice(1));
    const head = parts.length > 0 ? lead(parts.join(', ')) : '';
    if (facts.waiting.state !== 'failed') return head;
    // The topics are still said; only what you wait for is unknown.
    return head === '' ? lead(words.agendaReportFailed) : `${head}. ${words.agendaReportFailed}`;
}

/** What waits on one person: the topics of their note, and the open waiting lines the report holds under their name (oldest first). */
export async function readPersonAgenda(plugin: AIOrganiserPlugin, person: PersonEntry, report: ReportState, waitingOf: ReadonlyMap<string, readonly ReportItem[]>): Promise<PersonAgendaFacts & { path: string }> {
    const topics = await readTopics(plugin, person.path);
    const waiting: WaitingFacts = report.state === 'ok' ? { state: 'ok', items: waitingOf.get(person.path) ?? [] } : report.state === 'failed' ? { state: 'failed' } : { state: 'absent' };
    return { path: person.path, name: person.name, topics, waiting };
}
