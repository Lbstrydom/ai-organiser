/**
 * Who does an action, when the person said who was at the meeting (pure). Only people at the meeting take on an action in it:
 * work said for one person who was not there is what the meeting was told (`apart.told`), with its owner, time, day and agenda
 * point. An action nobody was named for goes to its speaker, when the person confirmed that speaker and the speaker was there;
 * a named owner the reading was unsure of stays, since who spoke is not who took it on. Unassigned only when neither can be told. A team or several people stay as read, and so does an action whose words were not
 * found or that was not clearly agreed: the checks that flag those are not bypassed by moving them.
 */
import type { SetApart, SettledMinutes } from './minutesEvidence';

const key = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[,;:]+$/, '').replace(/\s+/g, ' ').trim();
const NOBODY = /^(?:|tbc|tbd|n\/a|none|unassigned|unknown|(?:speaker|participant|guest|voice)\s*\d+)$/i;
/** Words that name more than one person or a group: those are not one person who can be absent. */
const GROUP = /(?:^|\s)(?:and|og|und|et|team|teams|group|side|department|dept|all|everyone|both|management|office|board|committee|us|we)(?:\s|$)|[&/,+]/i;

/** The small words a surname may carry. */
const PARTICLE = /^(?:van|von|de|der|den|da|das|di|do|dos|du|del|della|le|la|op|ten|ter|zu|al|af|bin|ibn|el|y|[dl]['’]\p{Lu}[\p{L}-]*)$/u;
/** A person's name is written with capitals; "Project owners" or "the supplier" is a role, and a role cannot have been away. */
const nameShaped = (owner: string): boolean => owner.split(/\s+/).every((w) => PARTICLE.test(w) || !/^\p{Ll}/u.test(w));

export type Resolved = 'present' | 'absent' | 'unclear';

/**
 * One person against the people of the meeting. A first name alone is the one person there with that first name (two: unclear).
 * A full name is someone there only when every given part agrees, word for word; an initial ("S" or "S.") agrees with the word it
 * starts. A full name whose surname differs from every full name there with that first name is someone else; a first name that
 * only a short alias of the person has leaves a full name unclear, never present. `who`: the people it may be (one when present).
 */
export function resolveName(name: string, listed: readonly string[]): { state: Resolved; who: string[] } {
    // One person listed twice (present and among the person's own names, say) is one person: each counts once, as first written.
    const seen = new Set<string>();
    const people = listed.filter((p) => { const k = key(p); if (k === '' || seen.has(k)) return false; seen.add(k); return true; });
    const words = key(name).split(' ');
    const sameFirst = people.map((p) => ({ p, w: key(p).split(' ') })).filter(({ w }) => w[0] === words[0]);
    const of = (list: ReadonlyArray<{ p: string }>): string[] => [...new Set(list.map(({ p }) => p))];
    // A first name alone is checked against everyone with that first name before anything else: "Alex" beside "Alex" and "Alex Smith"
    // may be either (no short name is taken to be someone's alias). A full name written out exactly is that person.
    if (words.length > 1) {
        const exact = people.filter((p) => key(p) === words.join(' '));
        if (exact.length > 0) return { state: 'present', who: exact.slice(0, 1) };
    }
    if (words.length === 1) return { state: sameFirst.length === 1 ? 'present' : sameFirst.length > 1 ? 'unclear' : 'absent', who: of(sameFirst) };
    const full = sameFirst.filter(({ w }) => w.length > 1);
    const part = (given: string, theirs: string | undefined): boolean => theirs !== undefined && (given === theirs || (/^\p{L}\.?$/u.test(given) && theirs.startsWith(given.replace('.', ''))));
    const agrees = full.filter(({ w }) => words.slice(1).every((g, i) => part(g, w[i + 1])));
    if (agrees.length === 1) return { state: 'present', who: of(agrees) };
    if (agrees.length > 1) return { state: 'unclear', who: of(agrees) };
    return full.length === 0 && sameFirst.length > 0 ? { state: 'unclear', who: of(sameFirst) } : { state: 'absent', who: [] };
}
const resolve = (name: string, people: readonly string[]): Resolved => resolveName(name, people).state;

const withDay = (text: string, due: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(due) && !text.includes(due) ? `${text.replace(/[.\s]+$/, '')}, by ${due}.` : text);

/** `keepAbsent` (the layouts in levels): the action of an absent person stays an action, marked, so that somebody tells them. */
export function presentOwners(settled: SettledMinutes, present: readonly string[], myNames: readonly string[], keepAbsent?: boolean): SettledMinutes {
    if (present.length === 0) return settled;
    const people = [...present, ...myNames].filter((p) => key(p) !== '');
    const json = settled.json;
    const unproven = new Set(settled.unproven);
    const unstated = new Set(settled.unstated);
    const ownerOpen = new Set(settled.ownerOpen);
    const told: SetApart[] = [];
    const moved = new Set<string>();
    const away = new Set<string>();
    let changed = false;
    const actions = json.actions.flatMap((a) => {
        const owner = (a.owner ?? '').trim();
        const evidence = settled.evidence[a.id];
        if (NOBODY.test(owner)) {
            const speaker = evidence?.speakerConfirmed ? (evidence.speaker ?? '').trim() : '';
            // The speaker's own label, named by the person: it must be the full name of someone there, not only alike.
            if (speaker !== '' && !NOBODY.test(speaker) && people.some((p) => key(p) === key(speaker))) {
                ownerOpen.delete(a.id);
                changed = true;
                return [{ ...a, owner: speaker }];
            }
            return [a];
        }
        if (GROUP.test(owner) || (keepAbsent && !nameShaped(owner)) || resolve(owner, people) !== 'absent' || unproven.has(a.id) || unstated.has(a.id) || !evidence?.at) return [a];
        if (keepAbsent) { away.add(a.id); changed = true; return [a]; }
        moved.add(a.id);
        told.push({ text: withDay(a.text, a.due_date ?? ''), owner, at: evidence.at, ...(typeof a.agenda_item_ref === 'number' && a.agenda_item_ref > 0 ? { agenda: a.agenda_item_ref } : {}) });
        return [];
    });
    if (moved.size === 0 && !changed) return settled;
    const evidence = Object.fromEntries(Object.entries(settled.evidence).filter(([id]) => !moved.has(id)).map(([id, e]) => [id, away.has(id) ? { ...e, away: true as const } : e]));
    return {
        ...settled,
        json: { ...json, actions },
        evidence,
        apart: { ...settled.apart, told: [...(settled.apart.told ?? []), ...told] },
        ownerOpen: [...ownerOpen].filter((id) => !moved.has(id)),
    };
}
