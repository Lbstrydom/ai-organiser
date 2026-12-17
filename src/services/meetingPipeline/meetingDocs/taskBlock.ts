/**
 * The block of a meeting note that compares a team's shared task list with the talk (pure). It is put together from the list's own words,
 * the transcript's own words and fixed phrases. It has no boxes and no block ids, so nothing in it is ever read as an action.
 */
import type { Result } from '../../../core/result';
import { formatClock } from '../transcriptFile';
import { DOCS_BLOCK } from './documentBlock';
import { addOwnedPart, checksum, findOwned, harmless, linesOf, partHeading, putOwned, removeOwnedPart, takeOwned, type BlockKind, type FoundBlock } from './ownedBlock';
import { dayText } from './taskDates';
import { listSays } from './taskList';
import type { ActionResult, Change, Question, Said, TaskResult } from './taskVerdict';

/** Planner only when the file has Planner's own headings; everything else is "the shared list". */
export type Tool = 'planner' | null;

export const TASKS_OPEN = '<!-- aio:meeting-tasks -->';
export const TASKS_CLOSE = '<!-- /aio:meeting-tasks -->';
const PART_CLOSE = '<!-- /aio:meeting-task-list -->';
export const TASKS_BLOCK: BlockKind = {
    open: TASKS_OPEN, close: TASKS_CLOSE, heading: '## Shared task list compared with the meeting', sentence: 'The list is the state before the meeting.',
    partPrefix: '<!-- aio:meeting-task-list ', partClose: PART_CLOSE,
    partOpen: /^<!-- aio:meeting-task-list v=1 id=([0-9a-f]{12}) talk=([0-9a-f]{12}) sum=([0-9a-f]{12}) -->$/, changed: 'meeting-tasks-block-changed', after: DOCS_BLOCK,
};
export const findTaskBlock = (note: string): FoundBlock => findOwned(TASKS_BLOCK, linesOf(note));
export const addTaskPart = (note: string, part: string, id: string, replaceId?: string): Result<string> => addOwnedPart(TASKS_BLOCK, note, part, id, replaceId);
export const removeTaskPart = (note: string, id: string): Result<string> => removeOwnedPart(TASKS_BLOCK, note, id);
export const takeTaskLists = (body: string): { rest: string; block: string } => takeOwned(TASKS_BLOCK, body);
export const putTaskLists = (note: string, block: string): string => putOwned(TASKS_BLOCK, note, block);

// ---- fixed phrases, the same in the note and in the window ---------------------------------------------------------------------------

export interface Phrases { change: string; notYet: string; already: string; untouched: string }
const PHRASES: Record<'planner' | 'other', Phrases> = {
    planner: { change: 'Change in Planner', notYet: 'Not in Planner yet', already: 'Already in Planner', untouched: 'Nothing was changed in Planner.' },
    other: { change: 'Change in the shared list', notYet: 'Not on the shared list yet', already: 'Already on the shared list', untouched: 'Nothing was changed in the shared list.' },
};
export const phrasesOf = (tool: Tool): Phrases => PHRASES[tool ?? 'other'];
export const PLEASE_CHECK = 'Please check';
export const NOTHING_TO_CHANGE = 'Spoken about, nothing to change';
export const NOT_SURE = 'Not sure whether these came up';
export const NOT_FOUND = 'Not found in the talk';
export const NOT_AMONG = 'Not found among the tasks compared';
export const PARTLY = 'Only partly the same work as a task of the list';
export const PARTLY_SAYS = 'A step of that task, or about the same subject. Nothing to decide.';
export const UNDECIDED = 'Still to decide';
export const LEFT_OUT = 'Left out by you';

const WHAT: Record<Change['kind'], string> = {
    done: 'Mark as completed', started: 'Set to in progress', date: 'New due date', owner: 'Assign to someone else', blocked: 'Note that it is blocked', dropped: 'Close or delete it',
};
const what = (c: Pick<Change, 'day' | 'owner'> & { kind: Change['kind'] }): string => (c.kind === 'date' && c.day ? `Due date: ${dayText(c.day)}` : c.kind === 'owner' && c.owner ? `Assign to ${c.owner}` : WHAT[c.kind]);

export const changeText = (c: Change): string => `${what(c)}${c.before ? ` (before that: ${c.before})` : ''}${c.confirmed ? ' (confirmed by you)' : ''}`;

export function questionText(q: Question): string {
    if (q.reason === 'two-tasks') return `Which task is meant? Also in the list: ${(q.tasks ?? []).join('; ')}`;
    if (q.reason === 'which-task') return 'It is not certain that this task is meant.';
    if (!q.kind) return 'Spoken about in many places. Please read them there.';
    const change = what({ ...q, kind: q.kind });
    if (q.reason === 'many-places') return `${change}? It was spoken about in many places, and not all of them were compared.`;
    if (q.reason === 'date') return `New due date${q.day ? `, perhaps ${dayText(q.day)}` : ''}?`;
    if (q.reason === 'owner') return `Assign to someone else${q.owner ? `, perhaps ${q.owner}` : ''}?`;
    if (q.reason === 'proposed') return `${change}? It was only proposed.`;
    if (q.reason === 'asked') return `${change}? It was only asked.`;
    if (q.reason === 'not-in-list') return `${change}? The list does not show what it says now.`;
    if (q.reason === 'after-dropped') return `${change}? It was also said that the task is no longer needed.`;
    return `${change}? It is not certain.`;
}
export const saidText = (s: Said): string => `${formatClock(s.at)}${s.who === '' ? '' : ` ${s.who}`}: "${s.text}"`;
export const actionQuestionText = (a: Extract<ActionResult, { is: 'question' }>): string => `perhaps the same work as: ${a.rows.map((r) => r.name).join('; ')}`;

// ---- one part ----------------------------------------------------------------------------------------------------------------------

export interface TaskCoverage {
    on: string;
    /** Compared with the talk, and all tasks of the file that were read. */
    compared: number;
    all: number;
    sheet?: string;
    picture: boolean;
    completed: number;
    keptOut: number;
    otherBuckets: number;
    hiddenRows: number;
    unnamed: number;
    /** Compared tasks of which the list does not say whether they are completed. */
    noState: number;
    twoWays: boolean;
}
export interface Rows { tasks: readonly TaskResult[]; actions: readonly ActionResult[] }
export interface TaskPart {
    id: string;
    talk: string;
    name: string;
    link?: string;
    tool: Tool;
    coverage: TaskCoverage;
    tasks: readonly TaskResult[];
    actions: readonly ActionResult[];
    /** What the person did not answer, and what they took the tick from: both are named, so nothing disappears from the note. */
    undecided: Rows;
    leftOut: Rows;
    /** Actions that were edited while the window was open. */
    changedMeanwhile: number;
    /** The note had no actions to compare with. */
    noActions: boolean;
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
/** The file does not hold everything, so "not yet on the list" cannot be said. */
export const mayHaveMore = (c: Pick<TaskCoverage, 'picture' | 'hiddenRows' | 'keptOut' | 'unnamed'>): boolean => c.picture || c.hiddenRows > 0 || c.keptOut > 0 || c.unnamed > 0;

export function taskCoverageLine(tool: Tool, c: TaskCoverage): string {
    const out = [`Compared on ${c.on} with ${count(c.compared, 'task', 'tasks')}${c.sheet === undefined ? '' : ` of the sheet "${harmless(c.sheet)}"`}.`];
    if (c.picture) out.push('The list was read by AI from the picture, which may not show all of it.');
    const left = ([[c.completed, 'completed', 'completed'], [c.otherBuckets, 'in a bucket not chosen', 'in buckets not chosen'], [c.keptOut, 'with a keep-out word', 'with a keep-out word'], [c.hiddenRows, 'hidden row', 'hidden rows'], [c.unnamed, 'row without a task', 'rows without a task']] as const)
        .filter(([n]) => n > 0).map(([n, one, many]) => count(n, one, many));
    if (left.length > 0) out.push(`Left out: ${left.join(', ')}.`);
    if (c.noState > 0) out.push(`For ${count(c.noState, 'task', 'tasks')} the list does not show whether it is completed.`);
    if (c.twoWays) out.push('The dates of this file are written in two ways; only the certain ones were used.');
    out.push(phrasesOf(tool).untouched);
    return out.join(' ');
}

const MAX_NAME = 200;
/** The text of an action as it was when it was compared. */
export const inListKey = (text: string): string => checksum(text.toLowerCase().replace(/\s+/g, ' ').trim());
const actionLink = (a: ActionResult): string => `[[#^${a.action.blockId}|${a.action.text.replace(/[[\]|#^\r\n<>%]/g, ' ').replace(/\s+/g, ' ').trim()}]]`;
const cellsOf = (...cells: string[]): string => `| ${cells.join(' | ')} |`;
const table = (title: string, last: string, rows: string[]): string[] => (rows.length === 0 ? [] : ['', `**${title} (${rows.length})**`, '', cellsOf('Task', 'The list says', 'Said in the meeting', last), cellsOf('---', '---', '---', '---'), ...rows]);
const unique = (list: string[]): string[] => list.filter((x, i) => list.indexOf(x) === i);

function taskRow(t: TaskResult): string {
    const says = [...t.changes, ...t.questions].map((x) => harmless(saidText(x.said)));
    const many = t.questions.some((q) => q.reason === 'many-places') ? [`Also at ${t.at.map(formatClock).join(', ')}`] : [];
    const changes = [...t.changes.map((c) => harmless(changeText(c))), ...t.questions.map((q) => `${t.changes.length > 0 ? `${PLEASE_CHECK}: ` : ''}${harmless(questionText(q))}`)];
    return cellsOf(harmless(t.row.name), harmless(listSays(t.row)), [...unique(says), ...many].join('<br>'), changes.join('<br>'));
}

export function renderTaskPart(p: TaskPart): string {
    const words = phrasesOf(p.tool);
    const of = (g: TaskResult['group']): TaskResult[] => p.tasks.filter((t) => t.group === g);
    const body = [taskCoverageLine(p.tool, p.coverage)];
    body.push(...table(words.change, words.change, of('change').map(taskRow)));
    const open = p.actions.filter((a): a is Extract<ActionResult, { is: 'question' }> => a.is === 'question');
    body.push(...table(PLEASE_CHECK, 'Perhaps', of('question').map(taskRow)));
    if (open.length > 0) body.push('', `**${PLEASE_CHECK}: actions of this note (${open.length})**`, '', ...open.map((a) => `- ${actionLink(a)}: ${harmless(actionQuestionText(a))}`));
    const same = of('same');
    if (same.length > 0) body.push('', `**${NOTHING_TO_CHANGE} (${same.length})**: ${same.map((t) => `${harmless(t.row.name)} (${t.at.map(formatClock).join(', ')})`).join('; ')}`);
    const missing = p.actions.filter((a): a is Extract<ActionResult, { is: 'not-in-list' }> => a.is === 'not-in-list');
    if (missing.length > 0) {
        body.push('', `**${mayHaveMore(p.coverage) ? NOT_AMONG : words.notYet} (${missing.length})**`, '',
            `Actions of this note without a task among the ${count(p.coverage.all, 'task', 'tasks')} that were read. A hint for updating the shared list.`, '',
            ...missing.map((a) => `- ${actionLink(a)}${a.action.owner === '' ? '' : ` (${harmless(a.action.owner)})`}${a.completed ? `, similar to a completed task: ${harmless(a.completed.name)}` : ''}`));
    }
    const listed = p.actions.filter((a): a is Extract<ActionResult, { is: 'in-list' }> => a.is === 'in-list');
    if (listed.length > 0) body.push('', `**${words.already} (${listed.length})**`, '', ...listed.map((a) => `- ${actionLink(a)} = ${harmless(a.row.name)}`));
    if (p.noActions) body.push('', 'The note had no actions to compare with the list. After the summary, the list can be compared once more.');
    const partly = p.actions.filter((a): a is Extract<ActionResult, { is: 'partly' }> => a.is === 'partly');
    if (partly.length > 0) body.push('', `> [!aio-tasks]- ${PARTLY}: ${count(partly.length, 'action', 'actions')}`, `> ${PARTLY_SAYS}`, '>', ...partly.map((a) => `> - ${actionLink(a)}: ${harmless(a.row.name)}`));
    const unsure = of('not-sure');
    if (unsure.length > 0) body.push('', `**${NOT_SURE} (${unsure.length})**: ${unsure.map((t) => harmless(t.row.name)).join('; ')}`);
    const absent = of('not-found');
    if (absent.length > 0) body.push('', `> [!aio-tasks]- ${NOT_FOUND}: ${count(absent.length, 'task', 'tasks')}`, ...absent.map((t) => `> - ${harmless(t.row.name)}`));
    for (const [title, rows] of [[UNDECIDED, p.undecided], [LEFT_OUT, p.leftOut]] as const) {
        const names = [...rows.tasks.map((t) => harmless(t.row.name)), ...rows.actions.map(actionLink)];
        if (names.length > 0) body.push('', `**${title} (${names.length})**: ${names.join('; ')}`);
    }
    if (p.changedMeanwhile > 0) body.push('', `${count(p.changedMeanwhile, 'action', 'actions')} changed meanwhile and ${p.changedMeanwhile === 1 ? 'was' : 'were'} not compared.`);
    // A lone half of a character pair cannot be encoded.
    if (listed.length > 0) body.push('', `<!-- aio:in-list v=1 tool=${p.tool ?? 'none'} ${listed.map((a) => `${a.action.blockId}:${inListKey(a.action.text)}:${encodeURIComponent(a.row.name.slice(0, MAX_NAME).replace(/[\ud800-\udfff]/gu, ''))}`).join(' ')} -->`);
    const below = body.join('\n');
    return [`<!-- aio:meeting-task-list v=1 id=${p.id} talk=${p.talk} sum=${checksum(below)} -->`, partHeading(p.name, p.link), '', below, PART_CLOSE].join('\n');
}

// ---- for the review of the actions -------------------------------------------------------------------------------------------------

export interface InList { tool: Tool; task: string; /** See {@link inListKey}. */ sum: string }
const IN_LIST = /^<!-- aio:in-list v=1 tool=(planner|none) (.+) -->$/;

/** Which actions of a note were found on a shared task list, by block id; nothing from a part that was changed by hand. */
export function inListActions(note: string): Map<string, InList> {
    const out = new Map<string, InList>();
    const lines = linesOf(note);
    const block = findOwned(TASKS_BLOCK, lines);
    if (block.state !== 'ok') return out;
    for (const part of block.parts) {
        if (part.changed) continue;
        for (const line of lines.slice(part.start, part.end)) {
            const m = IN_LIST.exec(line.trimEnd());
            if (!m) continue;
            for (const entry of m[2].split(' ')) {
                const e = /^(aio-[a-z0-9]{6}):([0-9a-f]{12}):(\S*)$/.exec(entry);
                if (!e) continue;
                try { out.set(e[1], { tool: m[1] === 'planner' ? 'planner' : null, sum: e[2], task: decodeURIComponent(e[3]) }); } catch { /* not ours */ }
            }
        }
    }
    return out;
}
