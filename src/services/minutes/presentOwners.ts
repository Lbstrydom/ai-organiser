/**
 * Who does an action, when the person said who was at the meeting (pure). Only people at the meeting take on an action in it:
 * work said for one person who was not there is what the meeting was told (`apart.told`), with its owner, time, day and agenda
 * point. An action nobody was named for goes to its speaker, when the person confirmed that speaker and the speaker was there.
 * Unassigned only when neither can be told. A team or several people stay as read, and so does an action whose words were not
 * found or that was not clearly agreed: the checks that flag those are not bypassed by moving them.
 */
import type { SetApart, SettledMinutes } from './minutesEvidence';

const key = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[.,;:]+$/, '').replace(/\s+/g, ' ').trim();
const NOBODY = /^(?:|tbc|tbd|n\/a|none|unassigned|unknown|(?:speaker|participant|guest|voice)\s*\d+)$/i;
/** Words that name more than one person or a group: those are not one person who can be absent. */
const GROUP = /(?:^|\s)(?:and|og|und|et|team|teams|group|side|department|dept|all|everyone|both|management|office|board|committee|us|we)(?:\s|$)|[&/,+]/i;

type Resolved = 'present' | 'absent' | 'unclear';

/**
 * One person against the people of the meeting: the same full name is them; a first name alone is the one person of the meeting with
 * that first name (two: unclear); a full name that differs from every full name there is someone else.
 */
function resolve(name: string, people: readonly string[]): Resolved {
    const k = key(name);
    if (people.some((p) => key(p) === k)) return 'present';
    const words = k.split(' ');
    const sameFirst = people.filter((p) => key(p).split(' ')[0] === words[0]);
    if (words.length === 1) return sameFirst.length === 1 ? 'present' : sameFirst.length > 1 ? 'unclear' : 'absent';
    // "Louis S." for Louis Strydom: the surname, as far as given, agrees with one person's.
    const agrees = sameFirst.filter((p) => { const rest = key(p).split(' ').slice(1).join(' '); return rest === '' || rest.startsWith(words.slice(1).join(' ').replace(/\.$/, '')); });
    return agrees.length === 1 ? 'present' : agrees.length > 1 ? 'unclear' : 'absent';
}

const withDay = (text: string, due: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(due) && !text.includes(due) ? `${text.replace(/[.\s]+$/, '')}, by ${due}.` : text);

export function presentOwners(settled: SettledMinutes, present: readonly string[], myNames: readonly string[]): SettledMinutes {
    if (present.length === 0) return settled;
    const people = [...present, ...myNames].filter((p) => key(p) !== '');
    const json = settled.json;
    const unproven = new Set(settled.unproven);
    const unstated = new Set(settled.unstated);
    const ownerOpen = new Set(settled.ownerOpen);
    const told: SetApart[] = [];
    const moved = new Set<string>();
    let changed = false;
    const actions = json.actions.flatMap((a) => {
        const owner = (a.owner ?? '').trim();
        const evidence = settled.evidence[a.id];
        if (NOBODY.test(owner) || ownerOpen.has(a.id)) {
            const speaker = evidence?.speakerConfirmed ? (evidence.speaker ?? '').trim() : '';
            // The speaker's own label, named by the person: it must be the full name of someone there, not only alike.
            if (speaker !== '' && !NOBODY.test(speaker) && people.some((p) => key(p) === key(speaker))) {
                ownerOpen.delete(a.id);
                changed = true;
                return [{ ...a, owner: speaker }];
            }
            return [a];
        }
        if (GROUP.test(owner) || resolve(owner, people) !== 'absent' || unproven.has(a.id) || unstated.has(a.id) || !evidence?.at) return [a];
        moved.add(a.id);
        told.push({ text: withDay(a.text, a.due_date ?? ''), owner, at: evidence.at, ...(typeof a.agenda_item_ref === 'number' && a.agenda_item_ref > 0 ? { agenda: a.agenda_item_ref } : {}) });
        return [];
    });
    if (moved.size === 0 && !changed) return settled;
    const evidence = Object.fromEntries(Object.entries(settled.evidence).filter(([id]) => !moved.has(id)));
    return {
        ...settled,
        json: { ...json, actions },
        evidence,
        apart: { ...settled.apart, told: [...(settled.apart.told ?? []), ...told] },
        ownerOpen: [...ownerOpen].filter((id) => !moved.has(id)),
    };
}
