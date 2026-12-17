/** The block of a compared shared task list: where it stands, what it says, and that nothing else in the note moves by one byte. */
import { describe, expect, it } from 'vitest';
import { addPart, DOCS_CLOSE, removePart, renderPart } from '../src/services/meetingPipeline/meetingDocs/documentBlock';
import { addTaskPart, findTaskBlock, inListActions, inListKey, removeTaskPart, renderTaskPart, TASKS_CLOSE, TASKS_OPEN, type TaskPart } from '../src/services/meetingPipeline/meetingDocs/taskBlock';
import type { ActionResult, TaskResult } from '../src/services/meetingPipeline/meetingDocs/taskVerdict';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { planWrite } from '../src/services/meetingPipeline/meetingNoteWriter';
import { content, ID, options } from './helpers/meetingDocOffCases';
import { action, task } from './helpers/taskListRows';

const A = 'aaaaaaaaaaaa';
const B = 'bbbbbbbbbbbb';
const said = { at: 760, who: 'Anna', text: 'it went out on Monday, so that one is done' };
const row = task(1, 'Supplier price list', { owners: ['Anna'], due: '2027-01-15', state: 'in-progress' });
const tasks: TaskResult[] = [
    { row, group: 'change', changes: [{ kind: 'done', said }], questions: [], at: [760] },
    { row: task(2, 'Website texts'), group: 'question', changes: [], questions: [{ kind: 'date', reason: 'date', day: { y: 2027, m: 1, d: 31 }, said }], at: [760] },
    { row: task(3, 'Budget sheet'), group: 'same', changes: [], questions: [], at: [495] },
    { row: task(4, 'Labels'), group: 'not-found', changes: [], questions: [], at: [] },
    { row: task(5, 'Stand'), group: 'not-sure', changes: [], questions: [], at: [12] },
];
const actions: ActionResult[] = [
    { action: action(1, 'Draft the training plan'), is: 'in-list', row: task(6, 'Training plan | v2 --> 50%') },
    { action: action(2, 'Ask the printer for a quote', 'Clara'), is: 'not-in-list' },
    { action: action(3, 'Plan the fair'), is: 'partly', row: task(7, 'Fair') },
];
const coverage = { on: '2027-01-12', compared: 5, all: 7, sheet: 'Tasks', picture: false, completed: 2, keptOut: 0, otherBuckets: 0, hiddenRows: 0, unnamed: 0, noState: 0, twoWays: false };
const NO_ROWS = { tasks: [], actions: [] };
const part = (x: Partial<TaskPart> = {}): string => renderTaskPart({ id: A, talk: B, name: 'Team plan.xlsx', tool: 'planner', coverage, tasks, actions, undecided: NO_ROWS, leftOut: NO_ROWS, changedMeanwhile: 0, noActions: false, ...x });
const doc = renderPart({ id: A, talk: B, kind: 'pptx', name: 'plan.pptx', coverage: { on: '2027-01-12', compared: 1, total: 1, picturesRead: 0, notRead: 0, hiddenLeftOut: 0, notesLeftOut: false }, extracts: [] });
const NOTE = '---\naio-meeting-id: x\n---\n# Plan\n\n<!-- aio:meeting-glance write=w1 -->\n## At a glance\n<!-- /aio:meeting-glance -->\n\n## Actions\n\n### Louis\n- [ ] Draft the training plan ^aio-aaaaa1\n- [x] Ask ^aio-aaaaa2\n\n## Minutes\nText\n';
const good = (r: { ok: true; value: string } | { ok: false; error: string }): string => { if (!r.ok) throw new Error(r.error); return r.value; };

describe('what the block says', () => {
    it('has each task once, with the list and the words side by side', () => {
        const text = part();
        expect(text).toContain('| Supplier price list | Anna · 2027-01-15 · In progress | 12:40 Anna: "it went out on Monday, so that one is done" | Mark as completed |');
        expect(text).toContain('**Change in Planner (1)**');
        expect(text).toContain('New due date, perhaps 2027-01-31?');
        expect(text).toContain('**Not in Planner yet (1)**');
        expect(text).toContain('- [[#^aio-aaaaa2|Ask the printer for a quote]] (Clara)');
        expect(text).toContain('Nothing was changed in Planner.');
        for (const t of tasks) expect(text.split(t.row.name)).toHaveLength(2);
        expect(text).not.toMatch(/\[[ x]\]|\^aio-\w{6}\s*$/m);
    });
    it('names what is still to decide, and folds what needs no decision', () => {
        const text = part({ undecided: { tasks: [tasks[1]], actions: [actions[1]] }, leftOut: { tasks: [tasks[0]], actions: [] } });
        expect(text).toContain('**Still to decide (2)**: Website texts; [[#^aio-aaaaa2|Ask the printer for a quote]]');
        expect(text).toContain('**Left out by you (1)**: Supplier price list');
        expect(part()).not.toMatch(/Still to decide|Left out by you/);
        expect(text).toContain('> [!aio-tasks]- Only partly the same work as a task of the list: 1 action\n');
        expect(text).toContain('> - [[#^aio-aaaaa3|Plan the fair]]: Fair');
        expect(text).not.toContain('Please check: actions of this note');
    });
    it('never says Planner for another list', () => {
        const text = part({ tool: null });
        expect(text).not.toContain('Planner');
        expect(text).toContain('**Change in the shared list (1)**');
        expect(text).toContain('**Not on the shared list yet (1)**');
        expect(text).toContain('Nothing was changed in the shared list.');
    });
    it.each([['picture', { picture: true }], ['hidden rows', { hiddenRows: 3 }], ['keep-out words', { keptOut: 1 }], ['rows without a name', { unnamed: 1 }]])('does not say "not yet" when there may be more: %s', (_n, more) => {
        const text = part({ coverage: { ...coverage, ...more } });
        expect(text).toContain('**Not found among the tasks compared (1)**');
        expect(text).not.toContain('Not in Planner yet');
    });
    it('makes the list and the talk harmless', () => {
        const bad = 'x | y\n## Actions\n- [ ] z ^aio-bbbbbb <!-- /aio:meeting-tasks --> [[l]] <b>';
        const text = part({ tasks: [{ row: { ...row, name: bad }, group: 'change', changes: [{ kind: 'done', said: { ...said, text: bad } }], questions: [], at: [1] }], actions: [{ action: action(1, 'a]] | b'), is: 'in-list', row: { ...row, name: bad } }] });
        const got = good(addTaskPart(NOTE, text, A));
        expect(findTaskBlock(got)).toMatchObject({ state: 'ok', parts: [{ changed: false }] });
        expect(parseMeetingActions(got, [], false)).toEqual({ ...parseMeetingActions(NOTE, [], false), lines: parseMeetingActions(got, [], false).lines });
        expect(parseMeetingActions(got, [], false).lines.map((l) => l.text)).toEqual(parseMeetingActions(NOTE, [], false).lines.map((l) => l.text));
        expect(inListActions(got).get('aio-aaaaa1')?.task).toBe(bad);
    });
});

describe('the block in the note', () => {
    const inside = (t: string): string => t.slice(t.indexOf('## Actions'));
    it.each([['LF', NOTE], ['CRLF', NOTE.replace(/\n/g, '\r\n')]])('goes in, is replaced and goes out, and the rest stays byte for byte (%s)', (_n, note) => {
        const one = good(addTaskPart(note, part(), A));
        expect(one.indexOf('/aio:meeting-glance')).toBeLessThan(one.indexOf(TASKS_OPEN));
        expect(one.indexOf(TASKS_CLOSE)).toBeLessThan(one.indexOf('## Actions'));
        expect(inside(one.slice(one.indexOf(TASKS_CLOSE)))).toBe(inside(note));
        const two = good(addTaskPart(one, part({ id: 'cccccccccccc', name: 'Other.xlsx', tool: null }), 'cccccccccccc'));
        expect(two.split(TASKS_OPEN)).toHaveLength(2);
        const again = good(addTaskPart(two, part({ leftOut: { tasks: [tasks[0]], actions: [] }, undecided: { tasks: [tasks[1]], actions: [actions[1]] } }), A));
        expect(again).toContain('**Left out by you (1)**: Supplier price list');
        expect(good(removeTaskPart(good(removeTaskPart(again, A)), 'cccccccccccc'))).toBe(note);
    });
    it('stands before the actions and the documents behind them, whichever came first, and the documents keep their bytes', () => {
        const both = good(addTaskPart(good(addPart(NOTE, doc, A)), part(), A));
        expect(both.indexOf(TASKS_OPEN)).toBeLessThan(both.indexOf('## Actions'));
        expect(both.indexOf('## Actions')).toBeLessThan(both.indexOf(DOCS_CLOSE));
        expect(both.replace(/\n<!-- aio:meeting-tasks -->[\s\S]*<!-- \/aio:meeting-tasks -->\n/, '')).toBe(good(addPart(NOTE, doc, A)));
        expect(good(addPart(good(addTaskPart(NOTE, part(), A)), doc, A))).toBe(both);
        expect(good(removePart(both, A))).toBe(good(addTaskPart(NOTE, part(), A)));
    });
    it('does not touch a part that was changed by hand, nor a broken block', () => {
        const changed = good(addTaskPart(NOTE, part(), A)).replace('Mark as completed', 'Mark as done');
        expect(addTaskPart(changed, part(), A)).toEqual({ ok: false, error: 'meeting-tasks-block-changed' });
        expect(removeTaskPart(changed, A)).toEqual({ ok: false, error: 'meeting-tasks-block-changed' });
        expect(inListActions(changed).size).toBe(0);
        expect(addTaskPart(`${NOTE}\n${TASKS_OPEN}\n`, part(), A)).toEqual({ ok: false, error: 'meeting-tasks-block-changed' });
    });
    it('says which actions are on the list, with the text they had', () => {
        const found = inListActions(good(addTaskPart(NOTE, part(), A)));
        expect([...found]).toEqual([['aio-aaaaa1', { tool: 'planner', task: 'Training plan | v2 --> 50%', sum: inListKey('draft the  Training plan') }]]);
        expect(inListActions(NOTE).size).toBe(0);
    });
});

describe('a summary written after the block was added', () => {
    const before = `---\naio-meeting-id: ${ID}\n---\n# 2026-01-01 09.00\n\n![[a.mp3]]\n`;
    const write = (note: string, on: object) => { const r = planWrite(note, { meetingId: ID, kind: 'meeting' }, content(), { ...options('w1'), ...on }); if (r.kind !== 'write') throw new Error(r.kind); return r.text; };
    it('puts the list before the actions and the documents behind the minutes, unchanged', () => {
        const note = good(addTaskPart(good(addPart(before, doc, A)), part(), A));
        const got = write(note, { documents: true, taskLists: true });
        const order = ['![[a.mp3]]', '/aio:meeting-glance', TASKS_OPEN, '\n## Actions\n', '## Detailed minutes', 'aio:meeting-docs'].map((s) => got.indexOf(s));
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(order).not.toContain(-1);
        expect(got).toBe(good(addTaskPart(good(addPart(write(before, {}), doc, A)), part(), A)));
    });
    it('keeps the block as text of the person when the setting is off', () => {
        const note = good(addTaskPart(before, part(), A));
        const got = write(note, {});
        expect(got).toContain(part());
        expect(got.indexOf(TASKS_CLOSE)).toBeLessThan(got.indexOf('## At a glance'));
    });
});
