/**
 * The facts behind the rows that show a person's agenda (Back today, under a meeting): the one text, and the waiting lines it counts. One place
 * reads the topics and the report, so every row says the same words for the same facts. The report is read once per change of the file, and
 * only when a row needs it.
 */
import type AIOrganiserPlugin from '../../main';
import type { ReportItem } from '../inboxSweep/sweepReport';
import { findPerson, type PersonEntry, type PersonIndex } from './personNotes';
import { personAgendaText, readPersonAgenda } from './personAgenda';
import { readReport, waitingByPerson } from './reportItems';

export interface AgendaFacts {
    path: string;
    name: string;
    /** "Anna: 4 topics to raise, waiting for 2 things"; '' when there is nothing to say */
    text: string;
    /** The open waiting lines, oldest first (never copied into the note) */
    waiting: ReportItem[];
}

type Words = Parameters<typeof personAgendaText>[1];

/** The facts for each of these people, in the order given; a person with nothing to say is left out. */
export async function agendaFactsFor(plugin: AIOrganiserPlugin, index: PersonIndex, people: readonly PersonEntry[], words: Words, withName = true): Promise<AgendaFacts[]> {
    if (people.length === 0) return [];
    const report = await readReport(plugin);
    const out: AgendaFacts[] = [];
    // The join runs over the whole index: a name that two notes answer to joins nobody, also when only one of them is shown.
    const waitingOf = report.state === 'ok' ? waitingByPerson(report.items, index) : new Map<string, ReportItem[]>();
    for (const person of people) {
        const facts = await readPersonAgenda(plugin, person, report, waitingOf);
        const text = personAgendaText(facts, words, withName);
        if (text === '') continue;
        out.push({ path: person.path, name: person.name, text, waiting: [...(waitingOf.get(person.path) ?? [])] });
    }
    return out;
}

/** The people notes the given names answer to: exactly one note each, none for an unclear or unknown name. Each person once. */
export function peopleForNames(index: PersonIndex, names: readonly string[]): PersonEntry[] {
    const seen = new Set<string>();
    const out: PersonEntry[] = [];
    for (const name of names) {
        const hit = findPerson(index, name);
        if (hit && !seen.has(hit.path)) { seen.add(hit.path); out.push(hit); }
    }
    return out;
}
