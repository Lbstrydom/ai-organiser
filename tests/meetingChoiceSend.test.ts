/** Someday and Project at Send: what is written, what is queued, what is refused, and what a second press does. */
import { describe, expect, it } from 'vitest';
import { getProjectService } from '../src/services/projects/projectService';
import { writeResult } from '../src/services/projects/projectResult';
import { hasResultFor } from '../src/services/projects/resultLink';
import { checkTask } from '../src/services/inboxSweep/sweepCommit';
import { decodeLedger, rememberRemote } from '../src/services/meetingPipeline/meetingActionsLedger';
import { somedayDestination } from '../src/services/meetingPipeline/meetingDestination';
import type { ActionChoice, Selection } from '../src/services/meetingPipeline/meetingActionsService';
import { ChoiceWorld, MEETING_PATH, PROJECT_ID, PROJECT_PATH, meetingText, projectText } from './helpers/choiceWorld';

const ON = { meetingActionChoices: true };
const STEP = 'Ask Kim for the cost sheet';
const project = (step = STEP, pick: { aioId: string } | { newName: string } = { aioId: PROJECT_ID }): ActionChoice => ({ kind: 'project', project: pick, step });

async function world(over: Record<string, unknown> = ON) {
    const w = new ChoiceWorld();
    const { plugin, service } = w.build(over);
    const read = async () => { const o = await service.open(); if (!o.ok) throw new Error(o.error); return o.value.meetings[0]; };
    const meeting = await read();
    const sel = (text: string, as?: ActionChoice): Selection => ({ meeting, row: meeting.rows.find((r) => r.line.text.startsWith(text))!, ...(as ? { as } : {}) });
    const send = async (list: Selection[]) => { const r = await service.send(list, '2027-01-05'); if (!r.ok) throw new Error(r.error); return r.value; };
    const tasks = () => w.settings.sweepApprovals.flatMap((a) => a.tasks);
    const record = () => { const r = decodeLedger(w.data['meeting-actions']); if (r.status !== 'ok') throw new Error(r.reason); return r.ledger; };
    return { w, plugin, service, meeting, sel, send, tasks, record };
}
const bullets = (text: string): string[] => text.split('\n').filter((l) => l.startsWith('- '));

describe('someday', () => {
    it('goes to the list the rule names, with no date, saying so in the report', async () => {
        const h = await world();
        expect(await h.send([h.sel('Book', { kind: 'someday' })])).toEqual({ sent: 1 });
        const [task] = h.tasks();
        expect(task).toMatchObject({ kind: 'someday_maybe', text: 'Someday: Book the room', target: { listId: 'LB' }, sourcePath: MEETING_PATH });
        expect(task.wire?.title).toBe('Book the room');
        expect(task.due).toBeUndefined();
        expect(task.wire).not.toHaveProperty('due');
        expect([...h.w.disk.values()].join('\n')).toContain('Someday: Book the room');
    });

    it.each([
        ['no rule', { tasksRoutingRules: [] }],
        ['a list that is gone', { tasksLists: [{ id: 'LA', title: 'Inbox', needsDate: false }] }],
        ['a list that needs a date', { tasksLists: [{ id: 'LA', title: 'Inbox', needsDate: false }, { id: 'LB', title: 'Some day', needsDate: true }] }],
    ])('is refused with %s, and nothing is recorded', async (_name, over) => {
        const h = await world({ ...ON, ...over });
        expect(somedayDestination(h.w.settings)).toBeNull();
        const out = await h.send([h.sel('Book', { kind: 'someday' })]);
        expect(out).toMatchObject({ sent: 0, refused: [{ code: 'someday-list-missing' }] });
        expect(h.w.data['meeting-actions']).toBeUndefined();
    });

    it('is refused while the switch is off, and nothing is written', async () => {
        const h = await world({});
        const before = new Map(h.w.disk);
        const out = await h.send([h.sel('Run', project()), h.sel('Book', { kind: 'someday' })]);
        expect(out.refused?.map((r) => r.code)).toEqual(['meeting-choices-off', 'meeting-choices-off']);
        expect([out.sent, h.w.disk]).toEqual([0, before]);
    });
});

describe('a project', () => {
    it('writes the result in the project note and sends only the step', async () => {
        const h = await world();
        expect(await h.send([h.sel('Run', project())])).toEqual({ sent: 1 });
        expect(h.w.disk.get(PROJECT_PATH)).toBe(`${projectText()}\n## Wanted results\n\n- Run an analysis across the three pilots [[0 Inbox/Pilot review#^aio-aaaaaa|Pilot review]]\n`);
        const [task] = h.tasks();
        expect(task).toMatchObject({ text: STEP, kind: 'next_action', sourcePath: PROJECT_PATH, projectId: PROJECT_ID, target: { listId: 'LA' } });
        expect(task.wire?.title).toBe(STEP);
        expect(task.wire?.notes.split('\n').slice(0, 2)).toEqual(['Project: Pilot programme', 'Result: Run an analysis across the three pilots']);
        expect(task.wire?.notes).toContain('Pilot%20programme.md');
        expect(Object.values(h.record().entries)[0].revisions[0]).toMatchObject({ project: true, decision: 'send', kind: 'next_action' });
    });

    it('keeps the date on the result only, and the line ends of the note', async () => {
        const h = await world();
        h.w.disk.set(PROJECT_PATH, projectText().replace(/\n/g, '\r\n'));
        await h.send([h.sel('Book', project())]);
        expect(h.w.disk.get(PROJECT_PATH)).toContain('\r\n## Wanted results\r\n\r\n- Book the room, by 1 February 2027 [[');
        expect(h.tasks()[0].due).toBeUndefined();
    });

    it.each([['an empty step', ''], ['301 characters', 'x'.repeat(301)], ['two lines', 'a\nb'], ['a someday line', 'Someday: x']])('refuses %s before any write', async (_name, step) => {
        const h = await world();
        const out = await h.send([h.sel('Run', project(step))]);
        expect(out.refused?.[0].code).toBe('meeting-step-invalid');
        expect(h.w.disk.get(PROJECT_PATH)).toBe(projectText());
        expect(h.tasks()).toEqual([]);
    });

    it('takes 300 characters', async () => {
        const h = await world();
        expect((await h.send([h.sel('Run', project('x'.repeat(300)))])).sent).toBe(1);
    });

    it('leaves the other rows going when one is refused', async () => {
        const h = await world();
        const out = await h.send([h.sel('Run', project(STEP, { aioId: '33333333-4444-4555-8666-777777777777' })), h.sel('Book')]);
        expect([out.sent, out.refused?.[0].code]).toEqual([1, 'project-not-found']);
        expect(h.tasks().map((t) => t.text)).toEqual(['Book the room']);
    });

    it.each([
        ['the project note is kept out', { sweepExcludedTerms: ['notes.'] }],
        ['the meeting note is kept out', { sweepExcludedTerms: ['send the deck'] }],
        ['the project folder is protected', { protectedFolders: ['1 Projects'] }],
    ])('writes nothing when %s', async (_name, over) => {
        // Kept out after the window read the meeting
        const h = await world(ON);
        Object.assign(h.w.settings, over);
        const out = await h.send([h.sel('Run', project())]);
        expect(out.sent).toBe(0);
        expect(h.w.disk.get(PROJECT_PATH)).toBe(projectText());
        expect(h.tasks()).toEqual([]);
    });

    it('sends when both notes are over 20,000 characters', async () => {
        const h = await world();
        const long = 'Filler.\n'.repeat(3000);
        h.w.disk.set(PROJECT_PATH, projectText() + long);
        h.w.disk.set(MEETING_PATH, meetingText() + long);
        expect((await h.send([h.sel('Run', project())])).sent).toBe(1);
        expect(await checkTask(h.plugin, h.tasks()[0])).toBe('ok');
    });

    it('does not write the result twice after a stop', async () => {
        const h = await world();
        h.w.disk.set(PROJECT_PATH, `${projectText()}\n## Wanted results\n\n- Reworded by hand [[0 Inbox/Pilot review#^aio-aaaaaa|x]]\n`);
        const before = h.w.disk.get(PROJECT_PATH);
        expect((await h.send([h.sel('Run', project())])).sent).toBe(1);
        expect(h.w.disk.get(PROJECT_PATH)).toBe(before);
    });

    it.each([
        ['another meeting\'s block of the same id', '## Wanted results\n\n- x [[0 Inbox/Other#^aio-aaaaaa|x]]\n'],
        ['a namesake meeting in another folder', '## Wanted results\n\n- x [[Archive/Pilot review#^aio-aaaaaa|x]]\n'],
        ['a mention outside the section', 'See [[0 Inbox/Pilot review#^aio-aaaaaa|x]]\n'],
    ])('is not taken as written by %s', async (_name, extra) => {
        const h = await world();
        h.w.disk.set(PROJECT_PATH, `${projectText()}\n${extra}`);
        await h.send([h.sel('Run', project())]);
        expect(h.w.disk.get(PROJECT_PATH)).toContain('- Run an analysis across the three pilots [[');
    });

    it('never writes a checkbox, whatever the words start with', async () => {
        const h = await world();
        const sel = h.sel('Run', project());
        await h.send([{ ...sel, row: { ...sel.row, line: { ...sel.row.line, text: '[ ] Deliver the pilot' } } }]);
        expect(h.w.disk.get(PROJECT_PATH)).toContain('\n- Deliver the pilot [[');
    });

    it('recognises its own result with Markdown links and parentheses in the meeting name', async () => {
        for (const pick of [{ aioId: PROJECT_ID }, { newName: 'Website renewal' }] as const) {
            const h = await world();
            const moved = '0 Inbox/Pilot review (part 2).md';
            h.w.add(moved, h.w.disk.get(MEETING_PATH)!);
            h.w.files.delete(MEETING_PATH);
            (h.plugin as unknown as { app: { fileManager: Record<string, unknown> } }).app.fileManager.generateMarkdownLink = (f: { path: string }, _from: string, sub: string, alias: string) => `[${alias}](${f.path.replace(/ /g, '%20')}${sub})`;
            const sel = h.sel('Run', project(STEP, pick));
            const there = { ...sel, meeting: { ...sel.meeting, notePath: moved } };
            const first = await h.send([there]);
            expect([first.sent, first.refused]).toEqual([1, undefined]);
            const path = h.tasks()[0].sourcePath;
            const before = h.w.disk.get(path)!;
            expect(before).toContain('](0%20Inbox/Pilot%20review%20(part%202).md#^aio-aaaaaa)');
            // Filing it again, as after a stop: recognised, not doubled
            const again = await writeResult(h.plugin, path, { words: 'x', blockId: 'aio-aaaaaa', meetingPath: moved });
            expect(again).toEqual({ ok: true, value: { already: true } });
            expect(h.w.disk.get(path)).toBe(before);
        }
    });

    it('recognises a link to the note itself, for a meeting note that is the project', async () => {
        const origin = { blockId: 'aio-aaaaaa', meetingPath: PROJECT_PATH };
        for (const link of ['[[#^aio-aaaaaa|x]]', '[x](#^aio-aaaaaa)']) {
            expect(hasResultFor(`## Wanted results\n\n- y ${link}\n`, origin, PROJECT_PATH, () => null)).toBe(true);
        }
    });

    it('sends each of two results with the same step', async () => {
        const h = await world();
        expect((await h.send([h.sel('Run', project()), h.sel('Book', project())])).sent).toBe(2);
        expect(bullets(h.w.disk.get(PROJECT_PATH)!)).toHaveLength(2);
    });

    it('checks the meeting note again at a retry, and follows it when it moved', async () => {
        const h = await world();
        await h.send([h.sel('Run', project())]);
        const [task] = h.tasks();
        const meeting = h.w.disk.get(MEETING_PATH)!;
        h.w.disk.set(MEETING_PATH, meeting.replace('aio-note-type: meeting', 'aio-note-type: meeting\ntags: [private]'));
        h.w.settings.sweepExcludedTags = ['private'];
        expect(await checkTask(h.plugin, task)).toBe('excluded');
        h.w.settings.sweepExcludedTags = [];
        h.w.files.delete(MEETING_PATH);
        expect(await checkTask(h.plugin, task)).toBe('missing');
        h.w.folder('Archive');
        h.w.add('Archive/Moved.md', meeting);
        expect(await checkTask(h.plugin, task)).toBe('ok');
        h.w.add('Archive/Copy.md', meeting);
        expect(await checkTask(h.plugin, task)).toBe('missing');
    });
});

describe('a new project', () => {
    const NEW = '1 Projects/Website renewal/Website renewal.md';

    it('is one folder and one note, with identity and the result, and serves a second row of the same send', async () => {
        const h = await world();
        const out = await h.send([h.sel('Run', project(STEP, { newName: 'Website renewal' })), h.sel('Book', project('Call the venue', { newName: 'website renewal' }))]);
        expect(out.sent).toBe(2);
        expect(out.made).toEqual([{ name: 'Website renewal', aioId: expect.any(String) }]);
        const text = h.w.disk.get(NEW)!;
        expect(text).toContain(`aio-id: ${out.made![0].aioId}`);
        expect(text).toContain('aio-role: project');
        expect(text).toContain('status: active');
        expect(text).toContain('# Website renewal');
        expect(bullets(text)).toHaveLength(2);
        expect(h.w.files.has('1 Projects/website renewal/website renewal.md')).toBe(false);
        expect(h.tasks().every((t) => t.sourcePath === NEW)).toBe(true);
        expect(getProjectService(h.plugin)!.resolveProject(out.made![0].aioId).ok).toBe(true);
    });

    it('is recognised as this action\'s own after a stop, and refused to another', async () => {
        const h = await world();
        const service = getProjectService(h.plugin)!;
        const made = await service.createProject('Website renewal', { blockId: 'aio-aaaaaa', meetingPath: MEETING_PATH }, async (_p, t) => ({ ok: true, value: `${t}\n## Wanted results\n\n- x [[Pilot review#^aio-aaaaaa|m]]\n` }));
        expect(made.ok).toBe(true);
        expect((await h.send([h.sel('Book', project(STEP, { newName: 'Website renewal' }))])).refused?.[0].code).toBe('project-name-taken');
        const before = h.w.disk.get(NEW);
        expect((await h.send([h.sel('Run', project(STEP, { newName: 'Website renewal' }))])).sent).toBe(1);
        expect(h.w.disk.get(NEW)).toBe(before);
    });

    it('is checked against the keep-out rules when an earlier try made it', async () => {
        const h = await world();
        const service = getProjectService(h.plugin)!;
        await service.createProject('Website renewal', { blockId: 'aio-aaaaaa', meetingPath: MEETING_PATH }, async (_p, t) => ({ ok: true, value: `${t}\n## Wanted results\n\n- x [[Pilot review#^aio-aaaaaa|m]]\n` }));
        h.w.disk.set(NEW, h.w.disk.get(NEW)!.replace('status: active', 'status: active\ntags: [private]'));
        h.w.settings.sweepExcludedTags = ['private'];
        const out = await h.send([h.sel('Run', project(STEP, { newName: 'Website renewal' }))]);
        expect([out.sent, out.refused?.[0].code]).toEqual([0, 'meeting-project-kept-out']);
    });

    it('takes an empty folder, and refuses a bad name, a taken one, no projects folder and a protected one', async () => {
        const h = await world();
        h.w.folder('1 Projects/Empty one');
        expect((await h.send([h.sel('Run', project(STEP, { newName: 'Empty one' }))])).sent).toBe(1);
        const code = async (name: string, over: Record<string, unknown> = ON) => {
            const x = await world(over);
            return (await x.send([x.sel('Run', project(STEP, { newName: name }))])).refused?.[0].code;
        };
        expect(await code('a/b')).toBe('project-name-invalid');
        expect(await code('PILOT PROGRAMME')).toBe('project-name-taken');
        expect(await code('New one', { ...ON, paraRoots: [] })).toBe('project-root-missing');
        expect(await code('New one', { ...ON, protectedFolders: ['1 Projects/New one'] })).toBe('protected-path');
    });
});

describe('a finished first step is not a finished result', () => {
    it('is not remembered as done, and an older plugin reads the record', async () => {
        const h = await world();
        await h.send([h.sel('Run', project())]);
        const l = h.record();
        const rev = Object.values(l.entries)[0].revisions[0];
        rev.state = 'sent';
        const after = rememberRemote(l, new Map([[rev.exportId!, 'completed']]));
        expect(Object.values(after.entries)[0].revisions[0].done).toBeUndefined();
        const lines = [h.sel('Run').row.line];
        h.w.data['meeting-actions'] = after;
        h.service.store.get().entries = after.entries;
        const standings = await h.service.standings([{ meetingId: h.meeting.meetingId!, lines }]);
        expect(standings.ok && [...standings.value.values()][0]).toMatchObject({ state: 'sent', project: true });
    });
});
