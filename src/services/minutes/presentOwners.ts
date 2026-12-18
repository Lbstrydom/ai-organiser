/**
 * Who does an action, when the person said who was at the meeting (pure). Only people at the meeting take on an action in it:
 * work said for someone who was not there is what the meeting was told, and goes into the minutes as that. An action nobody was
 * named for goes to whoever said it, when the person confirmed that speaker's name and the speaker was there. It stays unassigned
 * only when neither can be told. Several people, a team or a department are left as the reading gave them.
 */
import type { SettledMinutes } from './minutesEvidence';

const key = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const firstOf = (s: string): string => key(s).split(' ')[0] ?? '';
const NOBODY = /^(?:|tbc|tbd|n\/a|none|unassigned|unknown)$/i;
/** One person's name: one to three words, each starting with a capital, and no word that joins several or names a group. */
const ONE_PERSON = /^\p{Lu}[\p{L}\p{M}.'’-]*(?: \p{Lu}[\p{L}\p{M}.'’-]*){0,2}$/u;
const GROUP = /\b(?:and|team|teams|group|side|department|all|everyone|both|management|office|board|committee|IT|HR)\b|&|\//i;

function isPresent(owner: string, present: readonly string[], myNames: readonly string[]): boolean {
    const o = key(owner);
    return [...present, ...myNames].some((p) => key(p) === o || firstOf(p) === firstOf(owner) || (o.includes(' ') && key(p).includes(o)));
}

const lowerStart = (text: string): string => (/^\p{Lu}\p{Ll}/u.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text);

export function presentOwners(settled: SettledMinutes, present: readonly string[], myNames: readonly string[]): SettledMinutes {
    if (present.length === 0) return settled;
    const json = settled.json;
    const moved = new Set<string>();
    const points = [...json.notable_points];
    const ownerOpen = new Set(settled.ownerOpen);
    const actions = json.actions.flatMap((a) => {
        const owner = (a.owner ?? '').trim();
        const evidence = settled.evidence[a.id];
        if (NOBODY.test(owner) || ownerOpen.has(a.id)) {
            const speaker = evidence?.speakerConfirmed ? (evidence.speaker ?? '').trim() : '';
            if (speaker !== '' && isPresent(speaker, present, myNames)) {
                ownerOpen.delete(a.id);
                return [{ ...a, owner: speaker }];
            }
            return [a];
        }
        if (!ONE_PERSON.test(owner) || GROUP.test(owner) || isPresent(owner, present, myNames)) return [a];
        // Said for someone who was not there: what the meeting was told, not something it took on.
        moved.add(a.id);
        points.push({ id: `N${points.length + 1}`, agenda_item_ref: a.agenda_item_ref ?? null, text: `${owner}: ${lowerStart(a.text)}`, confidence: 'medium' });
        return [];
    });
    if (moved.size === 0 && actions.every((a, i) => a === json.actions[i])) return settled;
    const keep = (ids: readonly string[]): string[] => ids.filter((id) => !moved.has(id));
    const evidence = Object.fromEntries(Object.entries(settled.evidence).filter(([id]) => !moved.has(id)));
    return {
        ...settled,
        json: { ...json, actions, notable_points: points },
        evidence,
        unproven: keep(settled.unproven),
        unstated: keep(settled.unstated),
        ownerOpen: keep([...ownerOpen]),
    };
}
