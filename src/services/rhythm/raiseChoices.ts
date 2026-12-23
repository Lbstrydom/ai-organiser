/**
 * Who may be raised, and what the picker asks. Pure: the windows hand in rows and names, the people index says who answers to them.
 *
 * "Raise with…" exists only while the rhythm is on and a people folder is set, and only where the topic can replace the person's own task:
 * a meeting action that is the person's or unassigned, and a sweep item that is not a waiting-for. Another person's action, and any waiting
 * item, can only be tracked as waiting, so a commitment is never lost.
 */
import type { AIOrganiserSettings } from '../../core/settings';
import { weeklyRhythmOn } from './rhythmGate';
import { ownNameMatcher } from './ownName';
import { lookupPerson, normaliseName, type PersonEntry, type PersonIndex } from './personNotes';

/** The switch, an inbox feature and a people folder: without all three nothing here is offered. */
export const raiseAvailable = (settings: Parameters<typeof weeklyRhythmOn>[0] & Pick<AIOrganiserSettings, 'peopleNotesFolder'>): boolean =>
    weeklyRhythmOn(settings) && (settings.peopleNotesFolder ?? '').trim() !== '';

export type MeetingRowChoice = 'raise' | 'track' | 'none';

/** What a meeting row offers besides the existing buttons. */
/** Someday and Project are for the person's own and unowned actions that still wait: open, failed or changed. */
export const rowTakesChoice = (row: { state: string; ownerKind: string }): boolean =>
    (row.state === 'open' || row.state === 'failed' || row.state === 'changed') && (row.ownerKind === 'mine' || row.ownerKind === 'unassigned');

export function meetingRowChoice(row: { state: string; ownerKind: string }): MeetingRowChoice {
    if (row.state === 'other-person') return 'track';
    if (row.state !== 'open') return 'none';
    if (row.ownerKind === 'mine' || row.ownerKind === 'unassigned') return 'raise';
    return row.ownerKind === 'other' ? 'track' : 'none';
}

/** A sweep item can be raised unless it is a waiting-for item (that one is a commitment of somebody else). */
export const sweepItemRaisable = (kind: string): boolean => kind === 'next_action' || kind === 'project' || kind === 'someday_maybe';

/** The people who were there, without the person's own names, each once, in the order given. */
export function presentOthers(present: readonly string[], myNames: readonly string[]): string[] {
    const isMe = ownNameMatcher(myNames, present);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const name of present) {
        const key = normaliseName(name);
        if (key === '' || isMe(name) || seen.has(key)) continue;
        seen.add(key);
        out.push(name.trim());
    }
    return out;
}

/** What the picker does with one name. `alias` is the name a picked note could learn (only offered where the name matched nothing). */
export type NameStep =
    | { kind: 'found'; person: PersonEntry }
    | { kind: 'ambiguous'; name: string; candidates: readonly PersonEntry[] }
    | { kind: 'ask'; name: string; sameFirstName: readonly PersonEntry[]; others: readonly PersonEntry[]; make: string };

export function stepForName(index: PersonIndex, name: string): NameStep {
    const r = lookupPerson(index, name);
    if (r.kind === 'found') return { kind: 'found', person: r.person };
    if (r.kind === 'ambiguous') return { kind: 'ambiguous', name: name.trim(), candidates: r.candidates };
    const first = new Set(r.sameFirstName.map((p) => p.path));
    return { kind: 'ask', name: name.trim(), sameFirstName: r.sameFirstName, others: r.all.filter((p) => !first.has(p.path)), make: r.make };
}

/** The search over all people: file names and aliases that contain the typed words, at most `limit`. */
export function searchPeople(index: PersonIndex, typed: string, limit = 20): PersonEntry[] {
    const q = normaliseName(typed);
    if (q === '') return [];
    return index.people.filter((p) => [p.name, ...p.aliases].some((n) => normaliseName(n).includes(q))).slice(0, limit);
}
