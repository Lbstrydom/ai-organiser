/**
 * The rules for the people files: how the files of several computers become one picture, what a change writes, and the order people are
 * offered in. Pure. The result never depends on the order the files are read in, and reading one twice changes nothing.
 *
 * `n` is one more than the highest seen in any file, so "later" means "knew of the earlier one"; clocks are not used. Of several records for
 * one key the winner is the highest `n`, then the highest file id, then the highest content.
 */
import {
    LIMITS, canonical, type Answer, type AnswerKind, type AnswerLabel, type MeetingId, type MergedRecord, type PeopleFile, type PersonId, type PersonRecord, type RemovedRecord, type WaitingRecord,
    type WrittenRecord,
} from './peopleFile';
import { nameWords, nearName, sameFullName } from './personName';

export interface Person { id: PersonId; name: string; aliases: string[] }

export interface CombinedPeople {
    maxN: number;
    /** Kept people by their one final id */
    people: Map<PersonId, Person>;
    /** Every id ever given to a person, to the final one; a removed id is null, an unknown id undefined */
    finalId(id: PersonId): PersonId | null | undefined;
    /** Every id that is this person now */
    idsOf(id: PersonId): PersonId[];
    /** sha256 of names that were removed, in lower case */
    removedNames: Set<string>;
    /** Answers no other answer replaces, in a fixed order */
    live: Map<MeetingId, Answer[]>;
    /** Every answer id there is, replaced ones too */
    replaced: Map<MeetingId, Set<string>>;
    waiting: Map<MeetingId, WaitingRecord>;
    written: Map<MeetingId, WrittenRecord>;
}

/** Records to put into one's own file. Putting the same patch twice changes nothing, so a lost write can be repeated. */
export type PeoplePatch = Partial<Omit<PeopleFile, 'v' | 'file'>>;

export const sameNameKey = (name: string): string => name.replace(/\s+/g, ' ').trim().toLowerCase();

interface Held<T> { rec: T; file: string; text: string }
const beats = (a: Held<{ n: number }>, b: Held<{ n: number }>): boolean => (a.rec.n !== b.rec.n ? a.rec.n > b.rec.n : a.file !== b.file ? a.file > b.file : a.text > b.text);

function winners<T extends { n: number }>(files: readonly PeopleFile[], pick: (f: PeopleFile) => Record<string, T>): Map<string, Held<T>> {
    const out = new Map<string, Held<T>>();
    for (const f of files) {
        for (const [k, rec] of Object.entries(pick(f))) {
            const one = { rec, file: f.file, text: '' };
            const old = out.get(k);
            if (!old) { out.set(k, one); continue; }
            // The content is only compared when nothing else decides.
            if (old.rec.n === rec.n && old.file === f.file) { old.text ||= canonical(old.rec); one.text = canonical(rec); }
            if (beats(one, old)) out.set(k, one);
        }
    }
    return out;
}

/** Ids followed through the merges to the last one. In a circle, the smallest id of the circle. */
function follow(id: PersonId, into: ReadonlyMap<PersonId, PersonId>): PersonId {
    const path = new Map<PersonId, number>();
    let at = id;
    for (;;) {
        const seen = path.get(at);
        if (seen !== undefined) return [...path.keys()].slice(seen).reduce((a, b) => (a < b ? a : b));
        path.set(at, path.size);
        const next = into.get(at);
        if (next === undefined) return at;
        at = next;
    }
}

export function combinePeople(files: readonly PeopleFile[]): CombinedPeople {
    let maxN = 0;
    for (const f of files) for (const part of [f.people, f.removed, f.merged, f.answers, f.waiting, f.written]) for (const r of Object.values(part)) if (r.n > maxN) maxN = r.n;

    // (1) removed ids go, whenever they were removed, and so does every merge from or into one
    const removed = new Set<PersonId>();
    const removedNames = new Set<string>();
    for (const f of files) for (const [id, r] of Object.entries(f.removed)) { removed.add(id); for (const h of r.names) removedNames.add(h); }
    const merges = new Map<PersonId, PersonId>();
    for (const [from, m] of winners<MergedRecord>(files, (f) => f.merged)) if (!removed.has(from) && !removed.has(m.rec.into)) merges.set(from, m.rec.into);

    // (2) explicit merges give each id one final id
    const records = new Map<PersonId, Array<Held<PersonRecord>>>();
    for (const f of files) {
        for (const [id, rec] of Object.entries(f.people)) {
            if (removed.has(id)) continue;
            const end = follow(id, merges);
            const held = { rec, file: f.file, text: canonical([id, rec]) };
            const list = records.get(end);
            if (list) list.push(held); else records.set(end, [held]);
        }
    }
    const groups = [...records].map(([id, all]) => ({ id, all, first: all.reduce((a, b) => (beats(b, a) ? b : a)) }));

    // (3) the same current name is one person, whose id is the smallest
    const byName = new Map<string, typeof groups>();
    for (const g of groups) { const k = sameNameKey(g.first.rec.name); const l = byName.get(k); if (l) l.push(g); else byName.set(k, [g]); }
    const people = new Map<PersonId, Person>();
    const joined = new Map<PersonId, PersonId>();
    for (const list of byName.values()) {
        const id = list.map((g) => g.id).reduce((a, b) => (a < b ? a : b));
        for (const g of list) joined.set(g.id, id);
        const all = list.flatMap((g) => g.all);
        const name = all.reduce((a, b) => (beats(b, a) ? b : a)).rec.name;
        const aliases = new Map<string, string>();
        for (const n of all.flatMap((h) => [h.rec.name, ...h.rec.aliases]).sort()) { const k = sameNameKey(n); if (k !== sameNameKey(name) && !aliases.has(k)) aliases.set(k, n); }
        people.set(id, { id, name, aliases: [...aliases.values()].sort((a, b) => a.localeCompare(b)) });
    }
    const finalId = (id: PersonId): PersonId | null | undefined => {
        if (removed.has(id)) return null;
        return joined.get(follow(id, merges));
    };

    // (4) answers nobody has replaced
    const every = new Map<MeetingId, Map<string, Held<Answer>>>();
    const replaced = new Map<MeetingId, Set<string>>();
    for (const f of files) {
        for (const [meeting, a] of Object.entries(f.answers)) {
            const seen = every.get(meeting) ?? new Map<string, Held<Answer>>();
            every.set(meeting, seen);
            const held = { rec: a, file: f.file, text: canonical(a) };
            const old = seen.get(a.id);
            if (!old || beats(held, old)) seen.set(a.id, held);
            const gone = replaced.get(meeting) ?? new Set<string>();
            replaced.set(meeting, gone);
            for (const id of a.replaces) gone.add(id);
        }
    }
    const live = new Map<MeetingId, Answer[]>();
    for (const [meeting, seen] of every) {
        const gone = replaced.get(meeting)!;
        const left = [...seen.values()].filter((h) => !gone.has(h.rec.id)).sort((a, b) => (beats(a, b) ? -1 : 1)).map((h) => h.rec);
        // What was only planned gives way to any real answer.
        const real = left.filter((a) => a.kind !== 'planned');
        live.set(meeting, real.length > 0 ? real : left);
    }

    const ids = new Set<PersonId>(files.flatMap((f) => [...Object.keys(f.people), ...Object.keys(f.merged)]));
    return {
        maxN, people, finalId, removedNames, live, replaced,
        idsOf: (id) => [...ids].filter((x) => finalId(x) === id).sort(),
        waiting: new Map([...winners<WaitingRecord>(files, (f) => f.waiting)].map(([k, h]) => [k, h.rec])),
        written: new Map([...winners<WrittenRecord>(files, (f) => f.written)].map(([k, h]) => [k, h.rec])),
    };
}

// ---- answers --------------------------------------------------------------------------------------------------------------------

/** The people an answer puts in the room, by their id now; removed ones are gone. */
export const presentNow = (c: CombinedPeople, a: Answer): PersonId[] => [...new Set(a.present.map((id) => c.finalId(id)).filter((id): id is string => typeof id === 'string'))].sort();
/** `name` goes on where the kept name stops ("Anna Berg" for "Anna"), and is no earlier name of theirs: it was chosen from an invite. */
export function fullerName(p: Person, name: string): boolean {
    const short = nameWords(p.name);
    const long = nameWords(name);
    return long.length > short.length && short.every((w, i) => long[i] === w) && ![p.name, ...p.aliases].some((n) => sameFullName(n, name));
}
/** The name to write for a label: the person's current name while they are kept (or the fuller one given), else the name stored with it. */
export const nameNow = (c: CombinedPeople, l: AnswerLabel): string => {
    const id = l.personId === undefined ? undefined : c.finalId(l.personId);
    const p = id ? c.people.get(id) : undefined;
    return p && !fullerName(p, l.name) ? p.name : l.name;
};

/** Equal for two answers that say the same, also when they were given with different ids of one person. */
export function meaning(c: CombinedPeople, a: Answer): string {
    const labels = a.labels.map((l) => [l.label, (l.personId === undefined ? undefined : c.finalId(l.personId)) ?? `name:${sameNameKey(l.name)}`]).sort((x, y) => (String(x[0]) < String(y[0]) ? -1 : 1));
    return canonical([a.kind, a.speakersSha256 ?? '', presentNow(c, a), labels]);
}

export type AnswerState =
    | { state: 'none' }
    /** `ids`: every answer that says this */
    | { state: 'one'; answer: Answer; ids: string[] }
    | { state: 'two'; answers: Answer[] };

/** What was answered for a meeting. With `speakersSha256`, only answers given for exactly those speakers. */
export function answerState(c: CombinedPeople, meeting: MeetingId, speakersSha256?: string): AnswerState {
    const fits = (c.live.get(meeting) ?? []).filter((a) => a.kind !== 'planned' && (speakersSha256 === undefined || a.speakersSha256 === speakersSha256));
    if (fits.length === 0) return { state: 'none' };
    const groups = new Map<string, Answer[]>();
    for (const a of fits) { const k = meaning(c, a); const l = groups.get(k); if (l) l.push(a); else groups.set(k, [a]); }
    const list = [...groups.values()];
    return list.length === 1 ? { state: 'one', answer: list[0][0], ids: list[0].map((a) => a.id).sort() } : { state: 'two', answers: list.map((g) => g[0]) };
}

/** Answers seen before that are neither readable now nor replaced by one that is: an unreadable file must never settle a difference. */
export function missingAnswers(c: CombinedPeople, meeting: MeetingId): string[] {
    const w = c.waiting.get(meeting);
    if (!w || 'closed' in w) return [];
    const here = new Set((c.live.get(meeting) ?? []).map((a) => a.id));
    const gone = c.replaced.get(meeting) ?? new Set<string>();
    return w.known.filter((id) => !here.has(id) && !gone.has(id));
}

/** A planned one has no speakers yet */
export interface NewAnswer { id: string; kind: AnswerKind; recorded: string; speakersSha256?: string; present: PersonId[]; labels: AnswerLabel[] }

const newest = (ids: Iterable<string>): string[] => [...new Set(ids)].slice(-LIMITS.ids);

/** The answer record: it replaces every answer known for the meeting, also one that cannot be read right now. */
export function answerPatch(c: CombinedPeople, meeting: MeetingId, a: NewAnswer, people: Record<PersonId, PersonRecord> = {}): PeoplePatch {
    const live = c.live.get(meeting) ?? [];
    const w = c.waiting.get(meeting);
    const replaces = newest([...live.flatMap((x) => x.replaces), ...(w && !('closed' in w) ? w.known : []), ...live.map((x) => x.id)]).filter((id) => id !== a.id);
    return { ...(Object.keys(people).length > 0 ? { people } : {}), answers: { [meeting]: { ...a, n: c.maxN + 1, replaces } } };
}

/** Whether a person is known by this name, however it is written. */
const knownBy = (p: Person, name: string): boolean => [p.name, ...p.aliases].some((n) => sameFullName(n, name));

/** A name is one already kept (by its name, else by an alias only one person has, else written another way for only one), or undefined. */
export function keptPerson(c: CombinedPeople, name: string): Person | undefined {
    const k = sameNameKey(name);
    const all = [...c.people.values()];
    const exact = all.find((p) => sameNameKey(p.name) === k);
    if (exact) return exact;
    const alias = all.filter((p) => p.aliases.some((a) => sameNameKey(a) === k));
    if (alias.length > 0) return alias.length === 1 ? alias[0] : undefined;
    const other = all.filter((p) => knownBy(p, name));
    return other.length === 1 ? other[0] : undefined;
}

/** A heard name as a kept person: by full name or alias, or by first name when exactly one kept person has it. */
export function matchSuggestion(c: CombinedPeople, name: string): Person | undefined {
    const kept = keptPerson(c, name);
    const words = nameWords(name);
    if (kept || words.length !== 1) return kept;
    const first = [...c.people.values()].filter((p) => nameWords(p.name)[0] === words[0]);
    return first.length === 1 ? first[0] : undefined;
}

export type InviteMatch =
    | { kind: 'kept'; person: Person }
    /** Kept with a first name only, and invited with a surname: offered, never done by itself */
    | { kind: 'surname'; person: Person; full: string }
    /** Could be one of these, or somebody new: the person says which */
    | { kind: 'question'; options: Person[] }
    | { kind: 'new' };

/** What a name on an invite is among the kept people. `invited`: every name on it, so two with one first name are asked about. */
export function matchInvitee(c: CombinedPeople, name: string, invited: readonly string[]): InviteMatch {
    const all = [...c.people.values()];
    const exact = all.find((p) => sameNameKey(p.name) === sameNameKey(name));
    if (exact) return { kind: 'kept', person: exact };
    const written = all.filter((p) => knownBy(p, name));
    if (written.length > 0) return written.length === 1 ? { kind: 'kept', person: written[0] } : { kind: 'question', options: written };
    const words = nameWords(name);
    const shared = invited.some((o) => nameWords(o)[0] === words[0] && !sameFullName(o, name));
    const sameFirst = all.filter((p) => nameWords(p.name)[0] === words[0]);
    if (words.length > 1) {
        // Only a person kept without a surname: another surname is another person.
        const bare = sameFirst.filter((p) => nameWords(p.name).length === 1);
        if (bare.length === 1 && sameFirst.length === 1 && !shared) return { kind: 'surname', person: bare[0], full: name };
        if (bare.length > 0) return { kind: 'question', options: bare };
    } else if (sameFirst.length > 0) {
        return sameFirst.length === 1 && !shared ? { kind: 'kept', person: sameFirst[0] } : { kind: 'question', options: sameFirst };
    }
    const near = all.filter((p) => [p.name, ...p.aliases].some((n) => nearName(n, name)));
    return near.length > 0 ? { kind: 'question', options: near } : { kind: 'new' };
}

// ---- keeping, renaming, merging, removing ------------------------------------------------------------------------------------------

const capAliases = (names: readonly string[], shown: string): string[] => {
    const out = new Map<string, string>();
    for (const n of names) { const k = sameNameKey(n); if (k !== '' && k !== sameNameKey(shown) && !out.has(k)) out.set(k, n); }
    return [...out.values()].slice(0, LIMITS.ids);
};

export const addPatch = (c: CombinedPeople, id: PersonId, name: string): PeoplePatch => ({ people: { [id]: { name, aliases: [], n: c.maxN + 1 } } });

export function renamePatch(c: CombinedPeople, id: PersonId, name: string): PeoplePatch | null {
    const p = c.people.get(c.finalId(id) ?? '');
    if (!p) return null;
    const record: PersonRecord = { name, aliases: capAliases([p.name, ...p.aliases], name), n: c.maxN + 1 };
    // Two people who were one only because they had the same name stay one under the new name.
    return { people: Object.fromEntries(c.idsOf(p.id).map((x) => [x, record])) };
}

export function mergePatch(c: CombinedPeople, from: PersonId, into: PersonId): PeoplePatch | null {
    const a = c.people.get(c.finalId(from) ?? '');
    const b = c.people.get(c.finalId(into) ?? '');
    if (!a || !b || a.id === b.id) return null;
    const n = c.maxN + 1;
    // Every id the person has now is merged, so a merge of one of them made elsewhere cannot take part of them away.
    const merged = Object.fromEntries(c.idsOf(a.id).map((id) => [id, { into: b.id, n }]));
    return { merged, people: { [b.id]: { name: b.name, aliases: capAliases([...b.aliases, a.name, ...a.aliases], b.name), n } } };
}

/** Removes every id the person has at this moment. Only the ids and a hash of each name stay. */
export async function removePatch(c: CombinedPeople, id: PersonId, sha256: (text: string) => Promise<string>): Promise<PeoplePatch | null> {
    const p = c.people.get(c.finalId(id) ?? '');
    if (!p) return null;
    const names = await Promise.all([...new Set([p.name, ...p.aliases].map(sameNameKey))].sort().map(sha256));
    const record: RemovedRecord = { n: c.maxN + 1, names };
    return { removed: Object.fromEntries(c.idsOf(p.id).map((x) => [x, record])) };
}

/** A name that was only seen before has no person to remove: its mark stands under an id of its own, so no computer brings it back. */
export async function removeNamePatch(c: CombinedPeople, id: PersonId, name: string, sha256: (text: string) => Promise<string>): Promise<PeoplePatch> {
    return { removed: { [id]: { n: c.maxN + 1, names: [await sha256(sameNameKey(name))] } } };
}

/** The patch put into a file. A record gives way to one with a higher `n`; a removed person's names are deleted here too. */
export function applyPatch(file: PeopleFile, patch: PeoplePatch): PeopleFile {
    const next = { ...file };
    const put = <K extends 'people' | 'removed' | 'merged' | 'answers' | 'waiting' | 'written'>(key: K): void => {
        const add = patch[key];
        if (!add) return;
        const out: Record<string, { n: number }> = { ...next[key] };
        for (const [id, rec] of Object.entries(add)) if (!Object.hasOwn(out, id) || rec.n >= out[id].n) out[id] = rec;
        (next as Record<string, unknown>)[key] = out;
    };
    put('people'); put('removed'); put('merged'); put('answers'); put('waiting'); put('written');
    return withoutRemoved(next, (id) => Object.hasOwn(next.removed, id));
}

/** The file without the names of people who were removed (here or on another computer). The same object when there are none. */
export function withoutRemoved(file: PeopleFile, removed: (id: PersonId) => boolean): PeopleFile {
    return Object.keys(file.people).some(removed) ? { ...file, people: Object.fromEntries(Object.entries(file.people).filter(([id]) => !removed(id))) } : file;
}

// ---- order ----------------------------------------------------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const HALF_LIFE_DAYS = 90;
const dayNumber = (day: string): number => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);

/**
 * Kept people in the order to offer them: those who were at meetings in `folder` first, then everyone, each by a count of distinct
 * confirmed meetings whose weight halves every 90 days. The number leaves this function nowhere: it is not shown, saved, logged or sent, and
 * only `meetingNamesService` may import this (a test checks it).
 */
export function orderPeople(c: CombinedPeople, folderOf: (meeting: MeetingId) => string | undefined, folder: string | null, today: string): PersonId[] {
    const here = new Map<PersonId, number>();
    const all = new Map<PersonId, number>();
    const last = new Map<PersonId, number>();
    const now = dayNumber(today);
    for (const meeting of [...c.live.keys()].sort()) {
        const s = answerState(c, meeting);
        if (s.state !== 'one' || s.answer.kind !== 'named') continue;
        const day = dayNumber(s.answer.recorded);
        const weight = 0.5 ** (Math.max(0, now - day) / HALF_LIFE_DAYS);
        const inFolder = folder !== null && folderOf(meeting) === folder;
        for (const id of presentNow(c, s.answer)) {
            all.set(id, (all.get(id) ?? 0) + weight);
            if (inFolder) here.set(id, (here.get(id) ?? 0) + weight);
            last.set(id, Math.max(last.get(id) ?? -Infinity, Math.min(day, now)));
        }
    }
    const people = [...c.people.values()];
    const by = (w: Map<PersonId, number>) => (a: Person, b: Person): number => {
        const d = (w.get(b.id) ?? 0) - (w.get(a.id) ?? 0);
        if (Math.abs(d) > 1e-9) return d;
        return (last.get(b.id) ?? -1) - (last.get(a.id) ?? -1) || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1);
    };
    return [...people.filter((p) => here.has(p.id)).sort(by(here)), ...people.filter((p) => !here.has(p.id)).sort(by(all))].map((p) => p.id);
}
