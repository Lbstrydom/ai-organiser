/**
 * From two readings to a result (pure). A change is stated only when both readings name the task and the kind of change, the words stand
 * in the talk, and the day or the person stands in those words. Everything else that was found is a question, never a change.
 */
import { claimedDay, dayText, resolveDate, sameDay, type Day } from './taskDates';
import { nameKey, type ActionCheck, type ChangeKind, type Find, type Finds, type ListInput, type NoteAction, type Spoken, type SpokenEvent, type TaskCheck } from './taskCompare';
import { isDone, type TaskRow } from './taskList';

const MIN_WORDS = 4;

export type Reason =
    /** Only proposed or asked. */
    | 'proposed' | 'asked'
    /** The list does not show this field, or it cannot be read. */
    | 'not-in-list'
    /** No exact day, a day already past, or one whose year is open. */
    | 'date'
    | 'owner'
    /** Only the second reading saw it, or its words were not found as it gave them. */
    | 'one-reading' | 'words'
    /** More was said about the task after it was dropped. */
    | 'after-dropped'
    /** Not settled which task it is. */
    | 'two-tasks' | 'which-task' | 'many-places';

export interface Said { at: number; who: string; text: string }
export interface Change {
    kind: ChangeKind;
    day?: Day;
    owner?: string;
    said: Said;
    /** An earlier value of the same field that was settled and then changed again. */
    before?: string;
    /** The person answered the question. */
    confirmed?: true;
}
export interface Question {
    kind?: ChangeKind;
    reason: Reason;
    said: Said;
    /** What it probably is: shown, never written as settled. */
    day?: Day;
    owner?: string;
    /** Names of the tasks it could also be. */
    tasks?: string[];
    /** What the person can give: a yes, a day, a name; nothing when only the talk can tell. */
    can?: 'confirm' | 'day' | 'owner';
}
export type TaskGroup = 'change' | 'question' | 'same' | 'not-sure' | 'not-found';
export interface TaskResult { row: TaskRow; group: TaskGroup; changes: Change[]; questions: Question[]; /** Where it was spoken about. */ at: number[] }
export type ActionResult =
    | { action: NoteAction; is: 'in-list'; row: TaskRow }
    | { action: NoteAction; is: 'question'; rows: TaskRow[] }
    /** A step of a task, or the same subject: nothing the person has to decide. */
    | { action: NoteAction; is: 'partly'; row: TaskRow }
    | { action: NoteAction; is: 'not-in-list'; completed?: TaskRow };
export interface ListResult { tasks: TaskResult[]; actions: ActionResult[] }

const spaced = (s: string): string => ` ${nameKey(s)} `;
const countWords = (s: string): number => nameKey(s).split(' ').filter((w) => w !== '').length;
/** Copied words that stand in a text, whatever their case and punctuation. Languages without spaces are measured by their length. */
const standsIn = (words: string, place: string, least: number): boolean =>
    spaced(place).includes(spaced(words)) ? countWords(words) >= least || nameKey(words).length >= least * 5
        : /[぀-鿿]/.test(words) && nameKey(words).length >= 6 && nameKey(place).includes(nameKey(words));

const saidAt = (p: Spoken, words?: string): Said => ({ at: p.at, who: p.who, text: words ?? p.text });

// ---- people ----------------------------------------------------------------------------------------------------------------------

// Without "je" and "ja": in other languages they mean "you", "yes" and "and". A change then stays a question.
const FIRST_PERSON = /(?<!\p{L})(?:i|i'll|i'm|i've|me|my|mine|myself|ich|ik|j'|yo|io|eu|jag|jeg|minä)(?!\p{L})/iu;
const first = (name: string): string => nameKey(name).split(' ')[0] ?? '';

/** The people the list and the talk know, each once. */
export function peopleOf(rows: readonly TaskRow[], talk: readonly Spoken[]): string[] {
    const out = new Map<string, string>();
    for (const r of rows) if (r.owners.form === 'value') for (const n of r.owners.value) out.set(nameKey(n), out.get(nameKey(n)) ?? n);
    for (const p of talk) if (p.known) out.set(nameKey(p.who), out.get(nameKey(p.who)) ?? p.who);
    out.delete('');
    const all = [...out.values()];
    // "Anna" and "Anna Example" are one person when only one full name begins with it.
    return all.filter((n) => nameKey(n).includes(' ') || all.filter((x) => x !== n && nameKey(x).includes(' ') && first(x) === nameKey(n)).length !== 1);
}

/** The one person a name means; null when it means nobody known, or more than one. */
function personOf(name: string, people: readonly string[]): string | null {
    const key = nameKey(name);
    const full = people.filter((p) => nameKey(p) === key);
    if (full.length === 1) return full[0];
    const fits = people.filter((p) => (key.includes(' ') ? false : first(p) === key) || (!nameKey(p).includes(' ') && nameKey(p) === first(name)));
    return fits.length === 1 ? fits[0] : null;
}

function ownerProven(name: string, event: SpokenEvent, talk: readonly Spoken[], people: readonly string[]): string | null {
    const person = personOf(name, people);
    const key = nameKey(name);
    if (key === '' || /\d/.test(key)) return null;
    const near = talk.slice(Math.max(0, event.place.ix - 1), event.place.ix + 2);
    const spoken = spaced(event.words).includes(` ${first(name)} `) || near.some((p) => spaced(p.text).includes(` ${first(name)} `));
    const self = event.place.known && FIRST_PERSON.test(event.words) && personOf(event.place.who, people) === person && person !== null;
    if (!spoken && !self) return null;
    // Two people with that first name: it takes the whole name to tell them apart.
    if (!self && people.filter((p) => first(p) === first(name)).length > 1 && !near.some((p) => spaced(p.text).includes(spaced(name)) && key.includes(' '))) return null;
    if (person !== null) return person;
    // Someone neither the list nor the talk knows by name: certain only when the first name means nobody else.
    if (people.some((p) => first(p) === first(name))) return null;
    // Only the part of the name that was spoken: a surname nobody said is not written down.
    return near.some((p) => spaced(p.text).includes(spaced(name))) ? name : name.trim().split(/\s+/)[0];
}

// ---- one task --------------------------------------------------------------------------------------------------------------------

/** The list says it already: whole words, so that "Block 2" and "Unblocked" are something else. */
const IS_BLOCKED = /(?<!\p{L}|\bnot |\bno longer )(?:blocked|on hold)(?!\p{L})/iu;
type FieldName = 'state' | 'date' | 'owner' | 'blocked' | 'dropped';
const fieldOf = (kind: ChangeKind): FieldName => (kind === 'done' || kind === 'started' ? 'state' : kind);

/** What holds for one field after everything that was said about it, in order. */
export function settleField(events: readonly SpokenEvent[]): { settled?: SpokenEvent; before?: SpokenEvent; open?: SpokenEvent } {
    const agreed: SpokenEvent[] = [];
    let open: SpokenEvent | undefined;
    for (const e of events) {
        if (e.how === 'agreed') { agreed.push(e); open = undefined; }
        else if (e.how === 'taken back') {
            // What was only proposed is withdrawn first: the agreement before it still holds. Unless the words name the agreement.
            const last = agreed[agreed.length - 1];
            const meansAgreed = last !== undefined && e.value !== '' && nameKey(e.value) === nameKey(last.value) && nameKey(e.value) !== nameKey(open?.value ?? '');
            if (!open || meansAgreed) agreed.pop();
            open = undefined;
        }
        else open = e;
    }
    const settled = agreed[agreed.length - 1];
    const before = agreed[agreed.length - 2];
    return {
        ...(settled ? { settled } : {}), ...(open ? { open } : {}),
        ...(settled && before && (before.kind !== settled.kind || nameKey(before.value) !== nameKey(settled.value)) ? { before } : {}),
    };
}

export interface Context { talk: readonly Spoken[]; people: readonly string[]; meetingDay: string | null }
type Outcome = { change: Change } | { question: Question } | null;

/** `others`: what else was said about the same field of this task. */
function judge(row: TaskRow, e: SpokenEvent, find: Find, c: Context, others: readonly SpokenEvent[]): Outcome {
    const proven = standsIn(e.words, e.place.text, MIN_WORDS);
    const said = saidAt(e.place, proven ? e.words : undefined);
    const ask = (reason: Reason, more: Partial<Question> = {}): Outcome => ({ question: { kind: e.kind, reason, said, can: 'confirm', ...more } });
    const settled = (change: Partial<Change>, shown: boolean): Outcome => {
        if (e.how !== 'agreed') return ask(e.how === 'asked' ? 'asked' : 'proposed', change);
        if (!proven) return ask('words', change);
        if (!find.kinds.has(e.kind)) return ask('one-reading', change);
        return shown ? { change: { kind: e.kind, said, ...change } } : ask('not-in-list', change);
    };
    const { state, due, owners } = row;
    const stateShown = state.form === 'value' || state.form === 'empty';
    if (e.kind === 'done') return isDone(row) ? null : settled({}, stateShown);
    if (e.kind === 'started') return state.form === 'value' && state.value === 'in-progress' ? null : isDone(row) ? ask('proposed') : settled({}, stateShown);
    if (e.kind === 'dropped') return isDone(row) ? ask('proposed') : settled({}, true);
    if (e.kind === 'blocked') return IS_BLOCKED.test(`${row.labels} ; ${row.bucket} ; ${'text' in state ? state.text : ''}`) ? null : settled({}, true);
    if (e.kind === 'date') {
        const claimed = claimedDay(e.value);
        // "The third is fine" settles a day that was named in figures just before: the words that name it count as well.
        const told = [e, ...others.filter((o) => o !== e && o.how !== 'taken back' && nameKey(o.value) === nameKey(e.value))].filter((o) => standsIn(o.words, o.place.text, MIN_WORDS));
        const dates = told.map((o) => resolveDate(o.words, claimed, c.meetingDay));
        const date = dates.find((d) => 'certain' in d) ?? dates[0] ?? resolveDate('', claimed, c.meetingDay);
        const day = 'certain' in date ? date.certain : date.likely;
        if (day && due.form === 'value' && sameDay(day, due.value)) return null;
        if (!('certain' in date)) return ask('date', { can: 'day', ...(day ? { day } : {}) });
        return settled({ day: date.certain }, due.form === 'value' || due.form === 'empty');
    }
    const owner = ownerProven(e.value, e, c.talk, c.people);
    if (owner === null) return ask('owner', { can: 'owner', ...(e.value !== '' ? { owner: e.value } : {}) });
    if (owners.form === 'value') {
        const now = owners.value.map((n) => nameKey(personOf(n, c.people) ?? n));
        if (now.length === 1 && now[0] === nameKey(owner)) return null;
        // One of several already: whether the others stay is not said by the name alone.
        if (now.includes(nameKey(owner))) return ask('owner', { can: 'owner', owner });
    }
    return settled({ owner }, owners.form === 'value' || owners.form === 'empty');
}

function settleTask(row: TaskRow, find: Find | undefined, checks: readonly TaskCheck[], tooMany: boolean, names: ReadonlyMap<string, TaskRow[]>, c: Context): TaskResult {
    const none = { row, changes: [], questions: [] };
    if (!find) return { ...none, group: 'not-found', at: [] };
    const at = find.places.map((p) => p.at);
    const unsettled = (reason: Reason, tasks?: string[]): TaskResult => ({ ...none, at, group: 'question', questions: [{ reason, said: saidAt(find.places[find.places.length - 1]), ...(tasks ? { tasks } : {}) }] });
    // Something about it was not read: what was found is shown, and only the person makes a change of it.
    const unread = tooMany || checks.some((x) => x.more);
    const here = checks.filter((x) => x.task === row.key);
    if (here.length === 0) return unread ? unsettled('many-places') : checks.some((x) => x.task === 'unsure') ? unsettled('which-task') : { ...none, group: 'not-sure', at };
    const twins = (names.get(nameKey(row.name)) ?? []).filter((r) => r.key !== row.key);
    const events = here.flatMap((x) => x.events).filter((e, i, all) => all.findIndex((o) => o.place.ix === e.place.ix && o.kind === e.kind && o.how === e.how && o.value === e.value) === i)
        .map((e, i) => ({ e, i })).sort((a, b) => a.e.place.ix - b.e.place.ix || a.i - b.i).map((x) => x.e);
    if (twins.length > 0 && events.length > 0) return unsettled('two-tasks', twins.map((r) => [r.name, r.bucket, 'text' in r.owners ? r.owners.text : ''].filter((x) => x !== '').join(' · ')));

    const changes: Change[] = [];
    const questions: Question[] = [];
    const fields = new Map<FieldName, SpokenEvent[]>();
    for (const e of events) fields.set(fieldOf(e.kind), [...(fields.get(fieldOf(e.kind)) ?? []), e]);
    const dropped = settleField(fields.get('dropped') ?? []);
    const dropAt = dropped.settled ? events.indexOf(dropped.settled) : -1;
    for (const [name, list] of fields) {
        // Once it is dropped, what was settled before no longer matters; what comes after makes it a question.
        if (dropAt >= 0 && name !== 'dropped' && !list.some((e) => events.indexOf(e) > dropAt)) continue;
        const { settled, before, open } = settleField(list);
        const outcome = settled ? judge(row, settled, find, c, list) : null;
        const later = open ? judge(row, open, find, c, list) : null;
        const afterDrop = dropAt >= 0 && (name === 'dropped' ? events.some((e, i) => i > dropAt && fieldOf(e.kind) !== 'dropped') : true);
        for (const o of later && outcome && 'change' in outcome ? [asQuestion(outcome.change, 'proposed'), later] : [outcome, later]) {
            if (!o) continue;
            const one: Outcome = afterDrop && 'change' in o ? asQuestion(o.change, 'after-dropped') : o;
            if (one && 'question' in one) questions.push(one.question);
            else if (one) changes.push({ ...one.change, ...(before && o === outcome ? { before: valueText(before) } : {}) });
        }
    }
    if (unread) {
        const open = [...changes.map((x) => asQuestion(x, 'many-places').question), ...questions];
        return open.length > 0 ? { row, at, changes: [], questions: open, group: 'question' } : unsettled('many-places');
    }
    return { row, at, changes, questions, group: changes.length > 0 ? 'change' : questions.length > 0 ? 'question' : 'same' };
}

const asQuestion = (c: Change, reason: Reason): { question: Question } => ({ question: { kind: c.kind, reason, said: c.said, can: 'confirm', ...(c.day ? { day: c.day } : {}), ...(c.owner ? { owner: c.owner } : {}) } });
const valueText = (e: SpokenEvent): string => { const day = e.kind === 'date' ? claimedDay(e.value) : null; return day ? dayText(day) : e.value || e.kind; };

// ---- one action ------------------------------------------------------------------------------------------------------------------

function settleAction(action: NoteAction, found: readonly string[], check: ActionCheck | undefined, byKey: ReadonlyMap<string, TaskRow>, names: ReadonlyMap<string, TaskRow[]>): ActionResult {
    const rows = found.flatMap((k) => byKey.get(k) ?? []);
    if (rows.length === 0 || !check || check.task === 'none') return { action, is: 'not-in-list' };
    const row = byKey.get(check.task);
    if (!row) return { action, is: 'question', rows };
    const proven = standsIn(check.inAction, action.text, 1) && standsIn(check.inTask, `${row.name} ${row.notes}`, 1);
    const twins = names.get(nameKey(row.name)) ?? [];
    if (!proven || !found.includes(row.key) || twins.length > 1) return { action, is: 'question', rows: twins.length > 1 ? twins : [row] };
    if (check.is !== 'same work') return { action, is: 'partly', row };
    return isDone(row) ? { action, is: 'not-in-list', completed: row } : { action, is: 'in-list', row };
}

/** Every open task once, every action once. */
export function settleList(input: ListInput, finds: Finds, tooMany: ReadonlySet<string>, checks: readonly TaskCheck[], actionChecks: readonly ActionCheck[], c: Omit<Context, 'people'>): ListResult {
    const byKey = new Map(input.all.map((r) => [r.key, r]));
    const names = new Map<string, TaskRow[]>();
    for (const r of input.all) names.set(nameKey(r.name), [...(names.get(nameKey(r.name)) ?? []), r]);
    const context: Context = { ...c, people: peopleOf(input.all, c.talk) };
    return {
        tasks: input.open.map((row) => settleTask(row, finds.tasks.get(row.key), checks.filter((x) => x.key === row.key), tooMany.has(row.key), names, context)),
        actions: input.actions.map((a) => settleAction(a, finds.pairs.get(a.id) ?? [], actionChecks.find((x) => x.action === a.id), byKey, names)),
    };
}

/** The same action found in two lists is in neither for certain. */
export function settleAcrossLists(results: readonly ListResult[]): ListResult[] {
    const found = new Map<string, number>();
    for (const r of results) for (const a of r.actions) if (a.is === 'in-list') found.set(a.action.id, (found.get(a.action.id) ?? 0) + 1);
    return results.map((r) => ({ ...r, actions: r.actions.map((a) => (a.is === 'in-list' && (found.get(a.action.id) ?? 0) > 1 ? { action: a.action, is: 'question', rows: [a.row] } : a)) }));
}

// ---- the person's answers --------------------------------------------------------------------------------------------------------

export type Answer = { yes: true } | { day: Day } | { owner: string };

/** A task with the answers to its questions (by number): an answered one is a change, marked as confirmed; the rest stay questions. */
export function withAnswers(result: TaskResult, answers: ReadonlyMap<number, Answer>): TaskResult {
    const changes = [...result.changes];
    const questions: Question[] = [];
    for (const [i, q] of result.questions.entries()) {
        const a = answers.get(i);
        const fits = a && q.kind && q.can && ('yes' in a ? q.can === 'confirm' : 'day' in a ? q.can === 'day' : q.can === 'owner' && a.owner.trim() !== '');
        if (!fits || !q.kind) { questions.push(q); continue; }
        const day = 'day' in a ? a.day : 'yes' in a ? q.day : undefined;
        const owner = 'owner' in a ? a.owner.trim() : 'yes' in a ? q.owner : undefined;
        // Two answers about one field: the later words count.
        const other = changes.findIndex((c) => c.confirmed && fieldOf(c.kind) === fieldOf(q.kind as ChangeKind));
        if (other >= 0) changes.splice(other, 1);
        changes.push({ kind: q.kind, said: q.said, confirmed: true, ...(day ? { day } : {}), ...(owner !== undefined ? { owner } : {}) });
    }
    return { ...result, changes, questions, group: changes.length > 0 ? 'change' : result.group };
}
