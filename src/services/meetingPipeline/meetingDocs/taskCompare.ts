/**
 * The requests that compare a shared task list with the talk, and their answers (pure). Every open task meets every part of the talk:
 * what does not fit into a request makes one more, never a shorter list. Answers are numbers and copied words; the rest is ignored.
 */
import { err, ok, type Result } from '../../../core/result';
import { buildActionCheckPrompt, buildActionFindPrompt, buildTaskCheckPrompt, buildTaskFindPrompt } from '../../prompts/meetingTaskPrompts';
import { isGenericSpeaker } from '../speakerLabels';
import { formatClock, type TranscriptLine } from '../transcriptFile';
import { escapeData, MAX_REQUEST_CHARS, MAX_REQUESTS_PER_RUN, MIN_REQUEST_CHARS, passagesOf } from './documentLinks';
import { answerJson } from './documentPictures';
import type { TaskRow } from './taskList';

/** A run never goes beyond this, however often the person agrees to more. */
export const MAX_REQUESTS_EVER = 2 * MAX_REQUESTS_PER_RUN;
export const MAX_OPEN_TASKS = 1_000;
export const MAX_NAMES = 5_000;
export const MAX_ACTIONS = 200;
const MAX_CELL = 300;
const OVERLAP = 5;
const MAX_TASKS_PER_REQUEST = 100;
/** Passages one answer may name for a task. Of more, the last ones are read: there a thing is settled. What they show is then a question, never a change. */
export const MAX_PLACES = 24;
export const MAX_EVENTS = 6;
const MAX_WORDS_CHARS = 200;
const ITEM_TALK_CHARS = 8_000;
const MAX_ITEMS_PER_TASK = 4;
const MAX_ITEMS_PER_REQUEST = 10;
const AROUND = 3;
const MAX_RIVALS = 4;
/** Tokens kept free for an answer, per thing asked for. */
const ROOM = { find: 65, findLeast: 1_500, pair: 60, check: 700, checkAction: 160, least: 500 };

export const CHANGE_KINDS = ['done', 'started', 'date', 'owner', 'blocked', 'dropped'] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];
const isKind = (v: unknown): v is ChangeKind => (CHANGE_KINDS as readonly unknown[]).includes(v);

export interface Spoken {
    id: string;
    /** Index in the whole talk. */
    ix: number;
    at: number;
    text: string;
    /** The speaker as the transcript names them; '' when it names nobody. */
    who: string;
    /** Who spoke is certain: a name from the platform or confirmed by the person, not `Speaker 2`. */
    known: boolean;
}
export function spokenPassages(lines: readonly TranscriptLine[]): Spoken[] {
    const out: Spoken[] = [];
    for (const line of lines) {
        const who = line.speaker?.trim() ?? '';
        for (const p of passagesOf([line])) out.push({ id: `T${out.length + 1}`, ix: out.length, at: p.at, text: p.text, who, known: who !== '' && !isGenericSpeaker(who) });
    }
    return out;
}

export interface NoteAction { id: string; blockId: string; text: string; owner: string; due?: string }
export interface ListInput { open: readonly TaskRow[]; all: readonly TaskRow[]; actions: readonly NoteAction[] }

const short = (s: string): string => escapeData(s.length > MAX_CELL ? `${s.slice(0, MAX_CELL)}…` : s);
const fieldText = (f: TaskRow['owners'] | TaskRow['due'] | TaskRow['state']): string => ('text' in f ? f.text : f.form === 'empty' ? '-' : '');
/** One task as the model sees it. */
export function renderTask(r: TaskRow): string {
    const some = ([['for', fieldText(r.owners)], ['due', fieldText(r.due)], ['state', fieldText(r.state)], ['in', r.bucket], ['labels', r.labels], ['notes', r.notes]] as const)
        .filter(([, v]) => v !== '').map(([k, v]) => `${k}: ${short(v)}`);
    // The name is what tells tasks apart: never shortened.
    return [`${r.key} ${escapeData(r.name)}`, ...some].join(' | ');
}
const renderName = (r: TaskRow): string => `${r.key} ${escapeData(r.name)}${r.bucket === '' ? '' : ` | in: ${short(r.bucket)}`}`;
const renderSpoken = (p: Spoken): string => `${p.id} [${formatClock(p.at)}] ${p.who === '' ? '' : `${escapeData(p.who)}: `}${escapeData(p.text)}`;
const renderAction = (a: NoteAction): string => `${a.id} ${escapeData(a.text)}${a.owner === '' ? '' : ` | for: ${short(a.owner)}`}${a.due === undefined ? '' : ` | due: ${a.due}`}`;

export interface TaskItem { id: string; row: TaskRow; rivals: readonly TaskRow[]; passages: readonly Spoken[]; /** Where the first reading found it: marked for the second, without saying for which task. */ places: ReadonlySet<number> }
export interface ActionItem { id: string; action: NoteAction; rows: readonly TaskRow[] }
export type TaskRequest =
    | { kind: 'find'; list: number; rows: readonly TaskRow[]; passages: readonly Spoken[] }
    | { kind: 'pairs'; list: number; rows: readonly TaskRow[]; actions: readonly NoteAction[] }
    | { kind: 'check'; list: number; items: readonly TaskItem[] }
    | { kind: 'check-actions'; list: number; items: readonly ActionItem[] };

export const promptOf = (r: TaskRequest): string => {
    if (r.kind === 'find') return buildTaskFindPrompt(r.rows.map(renderTask).join('\n'), r.passages.map(renderSpoken).join('\n'), MAX_PLACES);
    if (r.kind === 'pairs') return buildActionFindPrompt(r.actions.map(renderAction).join('\n'), r.rows.map(renderName).join('\n'));
    if (r.kind === 'check') return buildTaskCheckPrompt(r.items.map(renderItem).join('\n\n'));
    return buildActionCheckPrompt(r.items.map(renderActionItem).join('\n\n'));
};
const renderItem = (i: TaskItem): string => `<item id="${i.id}">\n<tasks>\n${[i.row, ...i.rivals].sort((a, b) => num(a.key) - num(b.key)).map(renderTask).join('\n')}\n</tasks>\n<talk>\n${withGaps(i.passages, i.places)}\n</talk>\n</item>`;
const renderActionItem = (i: ActionItem): string => `<item id="${i.id}">\n<action>\n${renderAction(i.action).replace(/^\S+ /, '')}\n</action>\n<tasks>\n${i.rows.map(renderTask).join('\n')}\n</tasks>\n</item>`;
const num = (key: string): number => Number(key.slice(1));
const withGaps = (passages: readonly Spoken[], places: ReadonlySet<number>): string => passages.map((p, i) => `${i > 0 && passages[i - 1].ix !== p.ix - 1 ? '…\n' : ''}${places.has(p.ix) ? '> ' : ''}${renderSpoken(p)}`).join('\n');

export const answerTokens = (r: TaskRequest): number => (r.kind === 'find' ? Math.max(ROOM.findLeast, r.rows.length * ROOM.find)
    : Math.max(ROOM.least, r.kind === 'pairs' ? r.actions.length * ROOM.pair : r.items.length * (r.kind === 'check' ? ROOM.check : ROOM.checkAction)));

// ---- planning --------------------------------------------------------------------------------------------------------------------

export interface Limits {
    /** Characters of one request, and tokens of one answer, that the provider takes. */
    providerChars: number;
    outputLimit: number;
}
/** Characters for the material of one request, after its instructions and the room for its answer; 0 when it does not work at all. */
function room(limits: Limits, instructions: number, tokens: number): number {
    const limit = Math.min(MAX_REQUEST_CHARS, limits.providerChars - tokens * 3);
    return limit < MIN_REQUEST_CHARS ? 0 : limit - instructions;
}

/** `items` in groups that each fit `size` characters and `most` items, in order; null when one alone does not fit. */
function pack<T>(items: readonly T[], size: (item: T) => number, chars: number, most: number): T[][] | null {
    const out: T[][] = [];
    let used = 0;
    for (const item of items) {
        const n = size(item) + 1;
        if (n > chars || most < 1) return null;
        if (out.length === 0 || used + n > chars || out[out.length - 1].length >= most) { out.push([]); used = 0; }
        out[out.length - 1].push(item);
        used += n;
    }
    return out;
}

/** The talk in stretches that overlap, so that what is said across a border is whole in one of them. */
function stretches(passages: readonly Spoken[], chars: number): Spoken[][] | null {
    const out: Spoken[][] = [];
    for (let from = 0; from < passages.length;) {
        let to = from;
        for (let used = 0; to < passages.length; to++) {
            used += renderSpoken(passages[to]).length + 1;
            if (used > chars) break;
        }
        if (to === from) return null;
        out.push(passages.slice(from, to));
        if (to >= passages.length) break;
        from = Math.max(from + 1, to - OVERLAP);
    }
    return out;
}

/** Tasks against the talk, and the note's actions against the names of all tasks. Nothing is left out: too much is an error. */
export function planFinds(lists: readonly ListInput[], passages: readonly Spoken[], limits: Limits): Result<TaskRequest[]> {
    const out: TaskRequest[] = [];
    const tooMuch: Result<never> = err('meeting-tasks-too-much');
    for (const [list, input] of lists.entries()) {
        if (input.open.length > MAX_OPEN_TASKS || input.all.length > MAX_NAMES || input.actions.length > MAX_ACTIONS) return tooMuch;
        if (input.open.length > 0) {
            const most = Math.min(MAX_TASKS_PER_REQUEST, Math.floor(limits.outputLimit / ROOM.find));
            const body = room(limits, buildTaskFindPrompt('', '', MAX_PLACES).length, Math.max(ROOM.findLeast, Math.min(most, input.open.length) * ROOM.find));
            const groups = pack(input.open, (r) => renderTask(r).length, Math.floor(body / 2), most);
            if (!groups) return tooMuch;
            for (const rows of groups) {
                const parts = stretches(passages, body - rows.reduce((n, r) => n + renderTask(r).length + 1, 0));
                if (!parts) return tooMuch;
                for (const part of parts) out.push({ kind: 'find', list, rows, passages: part });
            }
        }
        if (input.actions.length > 0 && input.all.length > 0) {
            const most = Math.min(60, Math.floor(limits.outputLimit / ROOM.pair));
            const body = room(limits, buildActionFindPrompt('', '').length, Math.max(ROOM.least, most * ROOM.pair));
            const actions = pack(input.actions, (a) => renderAction(a).length, Math.floor(body / 2), most);
            const names = pack(input.all, (r) => renderName(r).length, Math.floor(body / 2), MAX_NAMES);
            if (!actions || !names) return tooMuch;
            for (const group of actions) for (const rows of names) out.push({ kind: 'pairs', list, rows, actions: group });
        }
    }
    return ok(out);
}

/**
 * What the window shows before Send: at most this many requests more, for checking what was found. It covers a meeting in which every
 * task and every action came up, with what is said around a place read twice: an ordinary meeting then needs no second approval.
 * It is what one press allows, not a forecast of the worst case: when many tasks fill a long meeting each, the run asks again.
 */
export function checksExpected(lists: readonly ListInput[], talk: readonly Spoken[], limits: Limits): number {
    const each = (tokens: number): number => Math.max(1, Math.min(MAX_ITEMS_PER_REQUEST, Math.floor(limits.outputLimit / tokens)));
    const spoken = 2 * talk.reduce((n, p) => n + renderSpoken(p).length + 3, 0);
    const most = each(ROOM.check);
    const chars = Math.max(ITEM_TALK_CHARS, room(limits, buildTaskCheckPrompt('').length, Math.max(ROOM.least, most * ROOM.check)));
    const tasks = (open: readonly TaskRow[]): number => Math.max(
        Math.ceil((open.length + Math.floor(spoken / ITEM_TALK_CHARS)) / most),
        Math.ceil((spoken + open.reduce((n, r) => n + renderTask(r).length * (1 + MAX_RIVALS), 0)) / chars),
    );
    return lists.reduce((n, l) => n + (l.open.length > 0 ? tasks(l.open) : 0) + (l.actions.length > 0 && l.all.length > 0 ? Math.ceil(l.actions.length / each(ROOM.checkAction)) : 0), 0);
}

// ---- what was found --------------------------------------------------------------------------------------------------------------

export interface Find { places: Spoken[]; kinds: ReadonlySet<ChangeKind>; /** Spoken about in more places than were named. */ over?: boolean }
export interface Finds { tasks: Map<string, Find>; pairs: Map<string, string[]> }
export type FindAnswer = { tasks: Array<{ key: string; places: Spoken[]; kinds: ChangeKind[]; over?: boolean }> } | { pairs: Array<{ action: string; keys: string[] }> };

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const FAILED = 'meeting-tasks-failed';
/** The answer held less than was asked for: the request is cut in two. */
export const CUT_OFF = 'meeting-tasks-cut-off';

/** For a request that cannot be made smaller and whose answer still does not fit: nothing is settled, so it becomes a question. Null: there is nothing to ask about. */
export function unsettledAnswer(r: TaskRequest): CheckAnswer | null {
    if (r.kind === 'check') return { tasks: r.items.map((i) => ({ item: i.id, key: i.row.key, task: i.row.key, events: [], more: true })) };
    if (r.kind === 'check-actions') return { actions: r.items.map((i) => ({ action: i.action.id, task: 'unsure', is: 'related to', inAction: '', inTask: '' })) };
    return null;
}

export function parseFind(content: string, r: Extract<TaskRequest, { kind: 'find' | 'pairs' }>): Result<FindAnswer> {
    const json = answerJson(content) as { tasks?: unknown; actions?: unknown; more?: unknown } | null;
    const keys = new Set(r.rows.map((x) => x.key));
    if (json?.more === true) return err(CUT_OFF);
    if (r.kind === 'pairs') {
        if (!json || !Array.isArray(json.actions)) return err(FAILED);
        const known = new Set(r.actions.map((a) => a.id));
        return ok({ pairs: json.actions.flatMap((e) => {
            const { a, k } = (e ?? {}) as { a?: unknown; k?: unknown };
            const found = [...new Set(listOf(k))].filter((x): x is string => typeof x === 'string' && keys.has(x));
            return typeof a === 'string' && known.has(a) && found.length > 0 ? [{ action: a, keys: found }] : [];
        }) });
    }
    if (!json || !Array.isArray(json.tasks)) return err(FAILED);
    const passages = new Map(r.passages.map((p) => [p.id, p]));
    return ok({ tasks: json.tasks.flatMap((e) => {
        const { k, t, c, m } = (e ?? {}) as { k?: unknown; t?: unknown; c?: unknown; m?: unknown };
        const named = [...new Set(listOf(t))].flatMap((x) => { const p = typeof x === 'string' ? passages.get(x) : undefined; return p ? [p] : []; });
        const places = named.sort((a, b) => a.ix - b.ix).slice(-MAX_PLACES);
        return typeof k === 'string' && keys.has(k) && places.length > 0 ? [{ key: k, places, kinds: listOf(c).filter(isKind), over: m === true || named.length > MAX_PLACES }] : [];
    }) });
}

export function joinFinds(answers: readonly FindAnswer[]): Finds {
    const tasks = new Map<string, { places: Map<number, Spoken>; kinds: Set<ChangeKind>; over: boolean }>();
    const pairs = new Map<string, string[]>();
    for (const a of answers) {
        if ('tasks' in a) for (const f of a.tasks) {
            const at = tasks.get(f.key) ?? { places: new Map<number, Spoken>(), kinds: new Set<ChangeKind>(), over: false };
            f.places.forEach((p) => at.places.set(p.ix, p));
            f.kinds.forEach((k) => at.kinds.add(k));
            at.over ||= f.over === true;
            tasks.set(f.key, at);
        } else for (const p of a.pairs) pairs.set(p.action, [...new Set([...(pairs.get(p.action) ?? []), ...p.keys])]);
    }
    return { pairs, tasks: new Map([...tasks].map(([k, f]) => [k, { kinds: f.kinds, ...(f.over ? { over: true } : {}), places: [...f.places.values()].sort((a, b) => a.ix - b.ix) }])) };
}

// ---- checking --------------------------------------------------------------------------------------------------------------------

export const nameKey = (s: string): string => s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Worked out once per row: a long list is gone through for every task that was found. */
const names = new WeakMap<TaskRow, { key: string; words: Set<string> }>();
function nameOf(r: TaskRow): { key: string; words: Set<string> } {
    let n = names.get(r);
    if (!n) { const key = nameKey(r.name); n = { key, words: new Set(key.split(' ').filter((w) => w.length > 3 || /\d/.test(w))) }; names.set(r, n); }
    return n;
}

/** The tasks one could be mistaken for: the same words in the name, or found at the same place. */
export function rivalsOf(row: TaskRow, rows: readonly TaskRow[], finds: Finds): TaskRow[] {
    const own = nameOf(row);
    const places = new Set(finds.tasks.get(row.key)?.places.map((p) => p.ix) ?? []);
    const scored = rows.filter((r) => r.key !== row.key).map((r) => {
        const other = nameOf(r);
        let shared = 0;
        for (const w of other.words) if (own.words.has(w)) shared++;
        const together = (finds.tasks.get(r.key)?.places ?? []).some((p) => places.has(p.ix));
        return { r, score: (other.key === own.key ? 100 : 0) + shared * 2 + (together ? 3 : 0) };
    }).filter((s) => s.score > 0);
    return scored.sort((a, b) => b.score - a.score || num(a.r.key) - num(b.r.key)).slice(0, MAX_RIVALS).map((s) => s.r);
}

/** A task's places with what was said around them, in as many pieces as they need. Of too many, the last ones. */
function placesInPieces(places: readonly Spoken[], talk: readonly Spoken[]): { pieces: Spoken[][]; all: boolean } {
    const out: Spoken[][] = [];
    let used = 0;
    for (const place of places) {
        const around = talk.slice(Math.max(0, place.ix - AROUND), place.ix + AROUND + 1);
        const size = around.reduce((n, p) => n + renderSpoken(p).length + 3, 0);
        if (out.length === 0 || used + size > ITEM_TALK_CHARS) { out.push([]); used = 0; }
        const piece = out[out.length - 1];
        const fresh = around.filter((p) => !piece.some((x) => x.ix === p.ix));
        piece.push(...fresh);
        used += fresh.reduce((n, p) => n + renderSpoken(p).length + 3, 0);
    }
    return { pieces: out.slice(-MAX_ITEMS_PER_TASK).map((p) => p.sort((a, b) => a.ix - b.ix)), all: out.length <= MAX_ITEMS_PER_TASK };
}

export interface CheckPlan { requests: TaskRequest[]; /** Tasks spoken about in more places than are checked: what is found about them stays a question. */ tooMany: Set<string> }

/** The second reading of one list. Items are numbered for the whole list, so an answer can only belong to one. */
export function planChecks(list: number, input: ListInput, finds: Finds, talk: readonly Spoken[], limits: Limits): Result<CheckPlan> {
    const tooMany = new Set<string>();
    const items: TaskItem[] = [];
    const byKey = new Map(input.all.map((r) => [r.key, r]));
    for (const row of input.open) {
        const find = finds.tasks.get(row.key);
        if (!find) continue;
        const { pieces, all } = placesInPieces(find.places, talk);
        if (find.over || !all) tooMany.add(row.key);
        const rivals = rivalsOf(row, input.all, finds);
        const places = new Set(find.places.map((p) => p.ix));
        for (const passages of pieces) items.push({ id: `C${items.length + 1}`, row, rivals, passages, places });
    }
    const actionItems: ActionItem[] = input.actions.flatMap((action) => {
        const pairs = (finds.pairs.get(action.id) ?? []).flatMap((k) => byKey.get(k) ?? []);
        if (pairs.length === 0) return [];
        const like = pairs.flatMap((p) => rivalsOf(p, input.all, { tasks: new Map(), pairs: new Map() })).filter((r) => !pairs.includes(r));
        return [{ id: '', action, rows: [...pairs, ...new Set(like)].slice(0, pairs.length + MAX_RIVALS).sort((a, b) => num(a.key) - num(b.key)) }];
    }).map((i, n) => ({ ...i, id: `C${n + 1}` }));
    const groups = <T>(all: readonly T[], size: (i: T) => string, instructions: string, tokens: number): T[][] | null => {
        const most = Math.min(MAX_ITEMS_PER_REQUEST, Math.floor(limits.outputLimit / tokens));
        return pack(all, (i) => size(i).length + 1, room(limits, instructions.length, Math.max(ROOM.least, most * tokens)), most);
    };
    const tasks = groups(items, renderItem, buildTaskCheckPrompt(''), ROOM.check);
    const actions = groups(actionItems, renderActionItem, buildActionCheckPrompt(''), ROOM.checkAction);
    if (!tasks || !actions) return err('meeting-tasks-too-much');
    return ok({ tooMany, requests: [...tasks.map((i): TaskRequest => ({ kind: 'check', list, items: i })), ...actions.map((i): TaskRequest => ({ kind: 'check-actions', list, items: i }))] });
}

export type How = 'agreed' | 'proposed' | 'asked' | 'taken back';
export interface SpokenEvent { kind: ChangeKind; how: How; value: string; place: Spoken; words: string }
export interface TaskCheck { item: string; key: string; task: string; events: SpokenEvent[]; more: boolean }
export interface ActionCheck { action: string; task: string; is: 'same work' | 'part of' | 'related to'; inAction: string; inTask: string }
export type CheckAnswer = { tasks: TaskCheck[] } | { actions: ActionCheck[] };

const HOW: readonly unknown[] = ['agreed', 'proposed', 'asked', 'taken back'];
const IS: readonly unknown[] = ['same work', 'part of', 'related to'];
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** An answer without one of its items is a failed request. An event with anything unknown in it makes its task "more than was read". */
export function parseCheck(content: string, r: Extract<TaskRequest, { kind: 'check' | 'check-actions' }>): Result<CheckAnswer> {
    const json = answerJson(content) as { items?: unknown } | null;
    if (!json || !Array.isArray(json.items)) return err(FAILED);
    const byId = new Map(json.items.map((e) => [((e ?? {}) as { id?: unknown }).id, (e ?? {}) as Record<string, unknown>]));
    if (r.items.some((i) => !byId.has(i.id))) return err(CUT_OFF);
    // Without its events an answer would read as "nothing was said that changes it".
    if (r.kind === 'check' && r.items.some((i) => !Array.isArray(byId.get(i.id)?.events))) return err(FAILED);
    const known = (rows: readonly TaskRow[], v: unknown): string => { const k = text(v); return k === 'none' || rows.some((x) => x.key === k) ? k : 'unsure'; };
    if (r.kind === 'check-actions') {
        return ok({ actions: r.items.map((i): ActionCheck => {
            const a = byId.get(i.id) ?? {};
            // Without a known word for how they belong together nothing is said about it.
            const is = IS.includes(a.is) ? a.is as ActionCheck['is'] : null;
            return { action: i.action.id, task: is === null ? 'unsure' : known(i.rows, a.task), is: is ?? 'related to', inAction: text(a.inAction), inTask: text(a.inTask) };
        }) });
    }
    return ok({ tasks: r.items.map((i): TaskCheck => {
        const a = byId.get(i.id) ?? {};
        const said = listOf(a.events);
        const events = said.slice(0, MAX_EVENTS).flatMap((e): SpokenEvent[] => {
            const x = (e ?? {}) as Record<string, unknown>;
            const place = i.passages.find((p) => p.id === x.t);
            return isKind(x.kind) && HOW.includes(x.how) && place ? [{ kind: x.kind, how: x.how as How, value: text(x.value), place, words: text(x.words).slice(0, MAX_WORDS_CHARS) }] : [];
        });
        return { item: i.id, key: i.row.key, task: known([i.row, ...i.rivals], a.task), events, more: a.more === true || events.length < said.length };
    }) });
}

/** A request that asked for too much, as two. Null when there is nothing left to cut. */
export function halves(r: TaskRequest): [TaskRequest, TaskRequest] | null {
    const cut = <T>(all: readonly T[], overlap = 0): [T[], T[]] | null => {
        const mid = Math.ceil(all.length / 2);
        return all.length < 2 || mid + overlap >= all.length ? null : [all.slice(0, mid + overlap), all.slice(mid)];
    };
    if (r.kind === 'find') {
        const talk = cut(r.passages, OVERLAP);
        if (talk) return [{ ...r, passages: talk[0] }, { ...r, passages: talk[1] }];
        const rows = cut(r.rows);
        return rows && [{ ...r, rows: rows[0] }, { ...r, rows: rows[1] }];
    }
    if (r.kind === 'pairs') { const a = cut(r.actions); return a && [{ ...r, actions: a[0] }, { ...r, actions: a[1] }]; }
    if (r.kind === 'check') { const i = cut(r.items); return i && [{ ...r, items: i[0] }, { ...r, items: i[1] }]; }
    const i = cut(r.items);
    return i && [{ ...r, items: i[0] }, { ...r, items: i[1] }];
}
