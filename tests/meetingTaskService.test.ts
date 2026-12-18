/** One comparison of a shared task list, over the real service with a scripted model: what is sent, when it stops, and what the note gets. */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { en } from '../src/i18n/en';
import type { ComparisonRun, ListDecision, ListsState } from '../src/services/meetingPipeline/meetingDocs/meetingDocumentsService';
import { NOTE, signal, TALK } from './helpers/meetingDocWorld';
import { answer, before, LINES, listWorld, picked, ROWS, talkFile, type ListWorld } from './helpers/taskListWorld';

const all = (): ListDecision => ({ left: new Set(), answers: new Map() });
const nothing = (): void => undefined;

async function start(w: ListWorld, change: object = {}) {
    const p = await picked(w, change);
    const run = w.service.confirm(p.chosen);
    if (!run.ok) throw new Error(run.error);
    return { ...p, run: run.value };
}
const go = (w: ListWorld, run: ComparisonRun, approve = false) => w.service.compareLists(run, signal(), nothing, approve);
async function ready(w: ListWorld, run: ComparisonRun): Promise<Extract<ListsState, { at: 'ready' }>> {
    const state = await go(w, run);
    if (!state.ok) throw new Error(state.error);
    if (state.value.at !== 'ready') throw new Error('not ready');
    return state.value;
}
const groups = (s: Extract<ListsState, { at: 'ready' }>): Record<string, string> => Object.fromEntries(s.lists[0].result.tasks.map((t) => [t.row.name, t.group]));

describe('a shared task list: before Send', () => {
    it('is recognised as a Planner export, and says what would be sent without sending it', async () => {
        const w = await listWorld();
        const { chosen, planner } = await picked(w);
        expect(planner).toBe(true);
        const preview = w.service.preview(chosen);
        expect(preview.ok && preview.value.lists).toMatchObject({ first: 2, talkSends: 1, actions: 3, files: [{ compared: 5, all: 6, keptOut: 0 }] });
        expect(w.asked).toHaveLength(0);
    });

    it('takes out a task with a keep-out word and sends nothing of it', async () => {
        const w = await listWorld();
        w.state.terms = ['warehouse'];
        const { run } = await start(w);
        expect(run.preview.lists?.files[0]).toMatchObject({ compared: 4, all: 5, keptOut: 1 });
        await ready(w, run);
        expect(w.asked.some((a) => /warehouse/i.test(a.prompt))).toBe(false);
    });

    it('compares a list whose tasks are all completed with the actions, without the talk', async () => {
        const w = await listWorld({}, ROWS.map((r) => r.map((c, i) => (i === 3 ? 'Completed' : c))));
        const { run } = await start(w);
        await ready(w, run);
        expect(w.asked.map((a) => a.kind)).toEqual(['pairs', 'check-actions']);
        expect(w.asked.some((a) => a.prompt.includes('went out on Monday'))).toBe(false);
    });

    it('refuses when there is neither an open task nor an action', async () => {
        const w = await listWorld({}, ROWS.slice(5));
        w.state.files.set(NOTE, before.slice(0, before.indexOf('## Actions')));
        const { chosen } = await picked(w);
        expect(w.service.preview(chosen)).toEqual({ ok: false, error: 'meeting-tasks-nothing-open' });
    });

    it('refuses too many requests and names the parts to choose from', async () => {
        const many = Array.from({ length: 900 }, (_, i) => [`t${i}`, `Invented piece of work number ${i} ${'x'.repeat(80)}`, i % 2 ? 'One' : 'Two', 'Not started', '', '', '', '']);
        const w = await listWorld({}, many);
        w.state.files.set(TALK, talkFile(Array.from({ length: 3000 }, (_, i) => ['Anna Example', `sentence ${i} ${'word '.repeat(18)}`])));
        const { chosen, file } = await picked(w);
        expect(w.service.preview(chosen)).toEqual({ ok: false, error: 'meeting-tasks-too-many' });
        const facts = w.service.listFacts(file, chosen[0].list);
        expect(facts.ok && facts.value.buckets).toEqual([{ name: 'Two', open: 450 }, { name: 'One', open: 450 }]);
    });

    it('asks for the column of the tasks when the headings are not known', async () => {
        const w = await listWorld({}, ROWS, ['Nr', 'Was', 'Wo', 'Stand', 'Wer', 'Bis', 'a', 'b']);
        const { file, chosen, planner } = await picked(w);
        expect(planner).toBe(false);
        expect(w.service.listFacts(file, { ...chosen[0].list, columns: {} })).toEqual({ ok: false, error: 'meeting-tasks-no-column' });
        const facts = w.service.listFacts(file, { ...chosen[0].list, columns: { task: 'Was', who: 'Wer' } });
        expect(facts.ok && [facts.value.tool, facts.value.tasks, facts.value.noState]).toEqual([null, 6, 6]);
    });
});

describe('a shared task list: the run', () => {
    it('reads twice and puts every open task into one group', async () => {
        const w = await listWorld();
        const { run } = await start(w);
        const state = await ready(w, run);
        expect(w.asked.map((a) => a.kind)).toEqual(['find', 'pairs', 'check', 'check-actions']);
        expect(groups(state)).toEqual({ 'Supplier price list': 'change', 'Training plan': 'change', 'Website texts': 'question', 'Budget sheet': 'same', 'Warehouse labels': 'not-found' });
        expect(state.lists[0].result.actions.map((a) => [a.action.text, a.is])).toEqual([['Draft the training plan', 'in-list'], ['Ask the printer for a quote', 'not-in-list'], ['Send the price list', 'not-in-list']]);
    });

    it('never sends more than was approved, and asks again with the new number', async () => {
        // A small answer limit: few tasks per check, so more checks than were expected.
        const w = await listWorld({ outputLimit: () => 2_000 }, Array.from({ length: 60 }, (_, i) => [`t${i}`, `Work ${i}`, 'One', 'Not started', '', '', '', '']));
        w.control.say = (kind, prompt) => (kind === 'find' ? { success: true, content: JSON.stringify({ tasks: [...prompt.matchAll(/^(K\d+) Work/gm)].map(([, k]) => ({ k, t: ['T4'], c: [] })), more: false }) } : undefined);
        const { run } = await start(w);
        const lists = run.preview.lists;
        const state = await go(w, run);
        if (!state.ok || state.value.at !== 'approve' || !lists) throw new Error('expected a question');
        expect(w.asked).toHaveLength(lists.first);
        expect(state.value).toMatchObject({ found: 60 });
        expect(state.value.extra).toBeGreaterThan(lists.checks);
        expect(w.service.listRequestsLeft(run)).toBe(state.value.extra);
        const sent = w.asked.length;
        let next = await go(w, run, true);
        // One press covers 24 at most.
        if (next.ok && next.value.at === 'approve') { expect(w.asked).toHaveLength(sent + 24); next = await go(w, run, true); }
        expect(next.ok && next.value.at).toBe('ready');
        expect(w.asked).toHaveLength(sent + state.value.extra);
    });

    it('sends only what is missing on Try again', async () => {
        const w = await listWorld();
        w.control.say = (_kind, _prompt, n) => (n === 2 ? { success: false } : undefined);
        const { run } = await start(w);
        expect(await go(w, run)).toEqual({ ok: false, error: 'meeting-tasks-failed' });
        expect(w.service.listRequestsLeft(run)).toBe(1);
        let state = await go(w, run, true);
        // The checks were not in the number of that press.
        if (state.ok && state.value.at === 'approve') state = await go(w, run, true);
        expect(state.ok && state.value.at).toBe('ready');
        expect(w.asked.map((a) => a.kind)).toEqual(['find', 'pairs', 'pairs', 'check', 'check-actions']);
    });

    it('cuts a request in two when its answer did not fit', async () => {
        const w = await listWorld();
        w.control.say = (kind, prompt, n) => (n === 1 ? { success: true, content: answer(kind, prompt), truncated: true } : undefined);
        const { run } = await start(w);
        expect(await go(w, run)).toEqual({ ok: false, error: 'meeting-tasks-failed' });
        // Two halves of the list instead of one, and the actions.
        expect(w.service.listRequestsLeft(run)).toBe(3);
    });

    it('makes a question of what is cut off however small it is asked, instead of asking for ever', async () => {
        const w = await listWorld();
        w.control.say = (kind, prompt) => (kind === 'check' || kind === 'check-actions' ? { success: true, content: answer(kind, prompt), truncated: true } : undefined);
        const { run } = await start(w);
        let state = await go(w, run);
        for (let i = 0; i < 10 && !(state.ok && state.value.at === 'ready'); i++) state = await go(w, run, true);
        if (!state.ok || state.value.at !== 'ready') throw new Error('never ready');
        const { tasks, actions } = state.value.lists[0].result;
        expect(tasks.slice(0, 4).map((t) => [t.group, t.questions[0]?.reason])).toEqual(Array.from({ length: 4 }, () => ['question', 'many-places']));
        expect(actions[0].is).toBe('question');
    });

    it.each([
        ['the recipient changed', 'meeting-docs-recipient-changed', (w: ListWorld) => { w.state.provider = 'openai'; }],
        ['the transcript changed', 'meeting-docs-transcript-changed', (w: ListWorld) => { w.state.files.set(TALK, talkFile([...LINES.slice(1), ['Anna Example', 'something else entirely was said']])); }],
        ['a speaker got another name', 'meeting-docs-transcript-changed', (w: ListWorld) => { w.control.names = LINES.map(([, t]) => ['Dora Example', t]); }],
        ['a task holds a new keep-out word', 'meeting-docs-kept-out', (w: ListWorld) => { w.state.terms = ['warehouse']; }],
        ['the setting was turned off', 'meeting-docs-run-ended', (w: ListWorld) => { w.control.on = false; }],
    ])('ends when %s in the middle', async (_what, code, change) => {
        const w = await listWorld();
        w.control.say = (_k, _p, n) => { if (n === 1) change(w); return undefined; };
        const { run } = await start(w);
        expect(await go(w, run)).toEqual({ ok: false, error: code });
        expect(w.asked).toHaveLength(1);
        expect(await go(w, run, true)).toEqual({ ok: false, error: 'meeting-docs-run-ended' });
        expect(w.note()).toBe(before);
    });

    it('stops at Cancel and writes nothing', async () => {
        const w = await listWorld();
        const stop = new AbortController();
        w.control.say = () => { stop.abort(); return undefined; };
        const { run } = await start(w);
        expect(await w.service.compareLists(run, stop.signal, nothing)).toEqual({ ok: false, error: 'meeting-docs-cancelled' });
        expect(w.asked).toHaveLength(1);
        expect(w.note()).toBe(before);
    });

    it('uses the names the person confirmed', async () => {
        const w = await listWorld();
        w.control.names = LINES.map(([, t], i) => [i === 1 ? 'Dora Example' : 'Anna Example', t]);
        const { run } = await start(w);
        await ready(w, run);
        expect(w.asked[0].prompt).toContain('Dora Example: for the training plan');
        expect(w.asked[0].prompt).not.toMatch(/T2 \[[^\]]+\] Ben Example/);
    });
});

describe('a shared task list: the note', () => {
    it('gets the groups in its own block, and the actions stay byte for byte', async () => {
        const w = await listWorld();
        const { run } = await start(w);
        await ready(w, run);
        expect(await w.service.add(run, [], {}, [all()])).toEqual({ ok: true, value: { added: 0, lists: 1 } });
        const note = w.note();
        expect(note.slice(note.indexOf('## Actions'))).toBe(before.slice(before.indexOf('## Actions')));
        expect(note).toContain('**Change in Planner (2)**');
        expect(note).toContain('Mark as completed');
        expect(note).toContain('Due date: 2027-02-03');
        expect(note).toContain('**Already in Planner (1)**');
        expect(note).toMatch(/Not found in the talk[^\n]*1 task/);
        expect(note).toContain('Warehouse labels');
        expect(note).toContain('Left out: 1 completed.');
        const again = await w.service.open(NOTE);
        expect(again.ok && again.value.lists?.sources).toMatchObject([{ name: 'Team plan.xlsx', changed: false, older: false }]);
        w.control.names = LINES.map(([, t]) => ['Dora Example', t]);
        const later = await w.service.open(NOTE);
        expect(later.ok && later.value.lists?.sources[0].older).toBe(true);
        expect((await w.service.remove(NOTE, again.ok ? again.value.lists?.sources[0].id ?? '' : '', true)).ok).toBe(true);
        expect(w.note().trim()).toBe(before.trim());
    });

    it('an action that is a step of a task goes in with what is ticked, and makes no block alone', async () => {
        const w = await listWorld();
        w.control.say = (kind, prompt) => (kind === 'check-actions' ? { success: true, content: answer(kind, prompt).replace(/same work/g, 'part of') } : undefined);
        const { run } = await start(w);
        const { tasks, actions } = (await ready(w, run)).lists[0].result;
        expect(actions[0].is).toBe('partly');
        const left = new Set([...tasks.map((t) => `t:${t.row.key}`), ...actions.map((a) => `a:${a.action.id}`)]);
        await w.service.add(run, [], {}, [{ left, answers: new Map() }]);
        expect(w.note()).toBe(before);
        left.delete('t:K1');
        expect((await w.service.add(run, [], {}, [{ left, answers: new Map() }])).ok).toBe(true);
        expect(w.note()).toContain('> - [[#^aio-aaaaaa|Draft the training plan]]: Training plan');
    });

    it('leaves out what was not ticked, and names what is open and what was taken out', async () => {
        const w = await listWorld();
        const { run } = await start(w);
        await ready(w, run);
        await w.service.add(run, [], {}, [{ left: new Set(['t:K2', 't:K3', 'a:A2']), answers: new Map() }]);
        expect(w.note()).toContain('**Change in Planner (1)**');
        expect(w.note()).not.toContain('| Training plan |');
        expect(w.note()).toContain('**Still to decide (1)**: Website texts');
        expect(w.note()).toContain('**Left out by you (2)**: Training plan; [[#^aio-bbbbbb|Ask the printer for a quote]]');
    });

    it('writes an answered question as a change confirmed by the person', async () => {
        const w = await listWorld();
        const { run } = await start(w);
        await ready(w, run);
        await w.service.add(run, [], {}, [{ left: new Set(), answers: new Map([['K3', new Map([[0, { day: { y: 2027, m: 1, d: 31 } }]])]]) }]);
        expect(w.note()).toContain('Due date: 2027-01-31 (confirmed by you)');
    });

    it('leaves out an action that went to somebody else meanwhile', async () => {
        const w = await listWorld();
        const { run } = await start(w);
        await ready(w, run);
        const moved = before.replace(/- \[ \] Draft the training plan[^\n]*\n/, '');
        const line = /- \[ \] Draft the training plan[^\n]*/.exec(before)?.[0] ?? '';
        w.state.files.set(NOTE, `${moved.trimEnd()}\n\n### Somebody else\n${line}\n`);
        expect((await w.service.add(run, [], {}, [all()])).ok).toBe(true);
        expect(w.note()).not.toContain('Already in Planner (');
        expect(w.note()).toMatch(/1 action/);
    });

    it('leaves out an action that was edited meanwhile', async () => {
        const w = await listWorld();
        const { run } = await start(w);
        await ready(w, run);
        w.state.files.set(NOTE, `${before.replace('Draft the training plan', 'Draft the new training plan')}\nTyped meanwhile.\n`);
        expect((await w.service.add(run, [], {}, [all()])).ok).toBe(true);
        expect(w.note()).not.toContain('Already in Planner (');
        expect(w.note()).toMatch(/1 action/);
        expect(w.note()).toContain('Typed meanwhile.');
    });

    it('is not written when the transcript or the setting changed after the last answer', async () => {
        for (const change of [(w: ListWorld) => { w.control.on = false; }, (w: ListWorld) => { w.state.files.set(TALK, talkFile(LINES.slice(1))); }]) {
            const w = await listWorld();
            const { run } = await start(w);
            await ready(w, run);
            change(w);
            expect((await w.service.add(run, [], {}, [all()])).ok).toBe(false);
            expect(w.note()).toBe(before);
        }
    });

    it('takes documents and a list in one run, with one edit for both', async () => {
        const w = await listWorld();
        const p = await picked(w);
        const doc = await w.service.read({ vaultPath: 'Docs/plan.pptx' }, { notes: false, hidden: false });
        if (!doc.ok) throw new Error(doc.error);
        const run = w.service.confirm([{ picked: doc.value, pictures: false }, ...p.chosen]);
        if (!run.ok) throw new Error(run.error);
        expect(run.value.preview.files).toHaveLength(1);
        const found = await w.service.find(run.value, signal(), nothing);
        if (!found.ok) throw new Error(found.error);
        await ready(w, run.value);
        expect((await w.service.add(run.value, found.value.links.map((l) => l.id), {}, [all()])).ok).toBe(true);
        expect(w.note()).toContain('<!-- aio:meeting-docs -->');
        expect(w.note()).toContain('<!-- aio:meeting-tasks -->');
    });

    it('a picture: reads the list first, and calls it the shared list', async () => {
        const w = await listWorld();
        const rows = { p: 'P1', shows: ['who'], rows: [{ task: 'Supplier price list', who: ['Anna'] }, { task: 'Training plan', who: [] }, { task: 'Website texts', who: [] }, { task: 'Budget sheet', who: [] }], complete: true };
        w.state.pictureReply = JSON.stringify(rows);
        w.state.disk.set('C:\\invented\\board.png', new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 3, 32, 0, 0, 2, 88, 8, 6, 0, 0, 0]));
        await w.service.open(NOTE);
        const file = await w.service.read({ diskPath: 'C:\\invented\\board.png' }, { notes: false, hidden: false });
        if (!file.ok) throw new Error(file.error);
        const list = w.service.suggestList(file.value);
        if (!list) throw new Error('no list');
        const run = w.service.confirm([{ picked: file.value, pictures: true, list: list.options }]);
        if (!run.ok) throw new Error(run.error);
        let state = await go(w, run.value);
        if (state.ok && state.value.at === 'approve') state = await go(w, run.value, true);
        expect(state.ok && state.value.at).toBe('ready');
        expect(w.state.pictures).toBe(1);
        await w.service.add(run.value, [], {}, [all()]);
        expect(w.note()).toContain('read by AI from the picture');
        expect(w.note()).toContain('Not found among the tasks compared');
        expect(w.note()).not.toContain('Planner');
    });
});

describe('a shared task list and the own actions', () => {
    it('has no way to the ledger, the outbox or Google Tasks', () => {
        const dir = 'src/services/meetingPipeline/meetingDocs';
        const files = [...readdirSync(dir).filter((f) => f.startsWith('task')).map((f) => `${dir}/${f}`), 'src/ui/components/TaskListPanel.ts', 'src/services/prompts/meetingTaskPrompts.ts'];
        expect(files.length).toBeGreaterThan(6);
        for (const f of files) expect([f, /from '[^']*(ledger|outbox|google|inboxSweep)/i.test(readFileSync(f, 'utf8'))]).toEqual([f, false]);
    });

    it('is never called just a task list', () => {
        for (const text of Object.values(en.meetingDocs.tasks)) expect(text.replace(/shared task list/gi, '')).not.toMatch(/task list/i);
        for (const [code, g] of Object.entries(en.guidance ?? {})) if (code.startsWith('meeting-tasks-')) expect(`${g.message} ${g.nextStep}`.replace(/shared task list/gi, '')).not.toMatch(/task list/i);
    });

});

describe('gate C5: a note whose actions heading is unclear', () => {
    const unclear = before.replace('aio-note-type: meeting\n', 'aio-note-type: meeting\naio-layout: wide\n');
    it('is refused at opening with the layout guidance, not shown as a note with no actions', async () => {
        const w = await listWorld();
        w.state.files.set(NOTE, unclear);
        expect(await w.service.open(NOTE)).toEqual({ ok: false, error: 'meeting-note-layout-unclear' });
        expect(en.guidance['meeting-note-layout-unclear'].nextStep).toMatch(/Repair/);
    });
    it('is refused at the write, and the note stays as it is', async () => {
        const w = await listWorld();
        const { run } = await start(w);
        await ready(w, run);
        w.state.files.set(NOTE, unclear);
        expect(await w.service.add(run, [], {}, [all()])).toEqual({ ok: false, error: 'meeting-note-layout-unclear' });
        expect(w.note()).toBe(unclear);
    });
});
