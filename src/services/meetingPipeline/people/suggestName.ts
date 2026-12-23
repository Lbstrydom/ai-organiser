/**
 * Who a heard name most likely is: the invite first, then the kept people. Pure. Only a `sure` answer may be filled in without asking, and a
 * bare first name is never offered while the invite has the full one.
 */
import { fullerName, keptPerson, matchSuggestion, sameNameKey, type CombinedPeople, type Person } from './meetingPeople';
import { nameWords, nearName, sameFullName } from './personName';

export interface NameOption { name: string; personId?: string }
export type NameSuggestion =
    | (NameOption & { kind: 'one'; sure: boolean; why?: 'not-on-invite' })
    | { kind: 'which'; options: NameOption[] };

interface Entry extends NameOption { known: string[] }

/** Each invited person once, under the fuller of the invite's and the kept name, whatever the order the invite names them in. */
function entries(c: CombinedPeople, invite: ReadonlyArray<{ name: string; id?: string }>): Entry[] {
    const out = new Map<string, Entry>();
    for (const i of invite) {
        const id = i.id === undefined ? undefined : c.finalId(i.id);
        const p: Person | undefined = (id ? c.people.get(id) : undefined) ?? keptPerson(c, i.name);
        const key = p?.id ?? sameNameKey(i.name);
        const had = out.get(key);
        const offered = p && !fullerName(p, i.name) ? p.name : i.name;
        const name = had && nameWords(had.name).length >= nameWords(offered).length ? had.name : offered;
        out.set(key, { name, ...(p ? { personId: p.id } : {}), known: [i.name, ...(had?.known ?? []), ...(p ? [p.name, ...p.aliases] : [])] });
    }
    return [...out.values()];
}

const option = ({ name, personId }: NameOption): NameOption => ({ name, ...(personId === undefined ? {} : { personId }) });
const among = (found: readonly Entry[], sure: boolean): NameSuggestion | null => {
    if (found.length === 0) return null;
    return found.length === 1 ? { kind: 'one', ...option(found[0]), sure } : { kind: 'which', options: found.map(option) };
};

export function suggestName(heard: string, invite: ReadonlyArray<{ name: string; id?: string }>, c: CombinedPeople): NameSuggestion | null {
    const words = nameWords(heard);
    if (words.length === 0) return null;
    const kept = matchSuggestion(c, heard);
    const best: NameOption = { name: kept?.name ?? heard.trim(), ...(kept ? { personId: kept.id } : {}) };
    const invited = entries(c, invite);
    if (invited.length === 0) {
        if (!kept && words.length === 1) {
            const first = [...c.people.values()].filter((p) => nameWords(p.name)[0] === words[0]);
            if (first.length > 1) return { kind: 'which', options: first.map((p) => ({ name: p.name, personId: p.id })) };
        }
        return { kind: 'one', ...best, sure: true };
    }
    const fits = (test: (name: string) => boolean): Entry[] => invited.filter((e) => e.known.some(test));
    const found = words.length === 1
        ? among(fits((n) => nameWords(n)[0] === words[0] || sameFullName(n, heard)), true)
        : among(fits((n) => sameFullName(n, heard)), true)
            ?? among(fits((n) => nearName(n, heard)), false)
            // Invited by first name only: it may be them, which the person has to say.
            ?? among(invited.filter((e) => nameWords(e.name).length === 1 && nameWords(e.name)[0] === words[0]), false);
    return found ?? { kind: 'one', ...best, sure: false, why: 'not-on-invite' };
}
