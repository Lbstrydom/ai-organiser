// @vitest-environment happy-dom
/** A label from a shared task list is information for the person: it changes no tick, no selection, no state and no id. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        constructor(public app: unknown) {}
        setTitle(): void { /* not looked at */ }
        onOpen(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { this.modalEl.remove(); }
    }
    return { ...real, Modal: DomModal };
});
vi.mock('../src/commands/inboxSweepCommands', () => ({ runSendApproved: vi.fn(async () => undefined) }));

import { en } from '../src/i18n/en';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { addTaskPart, inListActions, renderTaskPart, type Tool } from '../src/services/meetingPipeline/meetingDocs/taskBlock';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { emptyLedger } from '../src/services/meetingPipeline/meetingActionsLedger';
import { MeetingActionsService, type Selection } from '../src/services/meetingPipeline/meetingActionsService';
import { parseMeetingDocument } from '../src/services/meetingPipeline/meetingDocument';
import { buildTeamCopy } from '../src/services/meetingPipeline/teamCopy';
import { buildReviewModel, type ReviewModel } from '../src/services/meetingPipeline/reviewModel';
import { MeetingActionsReviewModal } from '../src/ui/modals/MeetingActionsReviewModal';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { ACTIONS } from './helpers/taskListOffCases';
import { task } from './helpers/taskListRows';
import { flush } from './helpers/testUtils';

const NOTE = `# Plan\n\n${ACTIONS}`;
const texts = ['Draft the training plan', 'Ask the printer for a quote', 'Send the price list'];
const ids = ['aio-aaaaaa', 'aio-bbbbbb', 'aio-cccccc'];
const coverage = { on: '2027-01-12', compared: 1, all: 3, picture: false, completed: 0, keptOut: 0, otherBuckets: 0, hiddenRows: 0, unnamed: 0, noState: 0, twoWays: false };
/** The note with a block that has the first `n` actions on the list. */
function listed(n: number, tool: Tool = 'planner'): string {
    const part = renderTaskPart({
        id: 'aaaaaaaaaaaa', talk: 'bbbbbbbbbbbb', name: 'Team plan.xlsx', tool, coverage, tasks: [], undecided: { tasks: [], actions: [] }, leftOut: { tasks: [], actions: [] }, changedMeanwhile: 0, noActions: false,
        actions: ids.slice(0, n).map((blockId, i) => ({ action: { id: `A${i + 1}`, blockId, text: texts[i], owner: '' }, is: 'in-list', row: task(i + 1, `Task ${i + 1}`) })),
    });
    const r = addTaskPart(NOTE, part, 'aaaaaaaaaaaa');
    if (!r.ok) throw new Error(r.error);
    return r.value;
}
const modelOf = (note: string, on = true): Promise<ReviewModel> => buildReviewModel([{
    notePath: 'n.md', title: 'Plan', recorded: '2027-01-12', meetingId: '11111111-2222-4333-8444-555555555555', voice: false, parsed: parseMeetingActions(note, ['Louis'], false), ...(on ? { inLists: inListActions(note) } : {}),
}], emptyLedger(), []);
/** Without what is only shown: the label, and the line numbers that a block above moves. */
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x: unknown) => (k === 'inList' || k === 'line' && typeof x === 'number' ? undefined : x)));

async function review(model: ReviewModel) {
    const sent: Selection[][] = [];
    const service = { open: async () => ({ ok: true, value: model }), reviewer: () => 'this', canSend: () => true, hasSecret: async () => true, files: { unreadable: 0, unshared: null }, send: async (s: Selection[]) => { sent.push(s); return { ok: true, value: { sent: s.length } }; }, afterSend: async () => undefined };
    new MeetingActionsReviewModal({} as never, { t: en, settings: DEFAULT_SETTINGS } as never, service as never, 'n.md').open();
    await flush(20);
    const boxes = (): boolean[] => Array.from(document.querySelectorAll<HTMLInputElement>('li input[type=checkbox]')).map((b) => b.checked);
    const opened = { text: document.body.textContent ?? '', boxes: boxes() };
    for (const d of Array.from(document.querySelectorAll('details'))) d.open = true;
    for (const b of Array.from(document.querySelectorAll<HTMLInputElement>('li input[type=checkbox]'))) if (!b.checked) b.click();
    await flush(20);
    const selected = boxes();
    document.querySelector<HTMLButtonElement>('button.mod-cta')?.click();
    await flush(20);
    document.body.replaceChildren();
    return { ...opened, selected, sent };
}

beforeEach(() => { installObsidianDomShims(); });
afterEach(() => { document.body.replaceChildren(); });

describe('actions that are on a shared list', () => {
    it.each([1, 3])('%s labelled: the same rows, ticks, selection and sent tasks as without the block', async (n) => {
        const [bare, marked] = [await modelOf(NOTE), await modelOf(listed(n))];
        expect(plain(marked)).toEqual(plain(bare));
        const [a, b] = [await review(bare), await review(marked)];
        expect(b.boxes).toEqual(a.boxes);
        expect(b.selected).toEqual(a.selected);
        expect(b.selected.every(Boolean)).toBe(true);
        expect(plain(b.sent)).toEqual(plain(a.sent));
        expect(b.sent[0]).toHaveLength(2);
        expect(a.text).not.toContain('Already');
        expect(b.text).toContain('Already in Planner: Task 1');
    });
    it('names another tool "the shared list"', async () => {
        const { text } = await review(await modelOf(listed(1, null)));
        expect(text).toContain('Already on the shared list: Task 1');
        expect(text).not.toContain('Planner');
    });
    it('loses the label when the action or the block was changed, and with the setting off', async () => {
        const label = async (note: string, on = true) => (await modelOf(note, on)).meetings[0].rows.map((r) => r.inList?.task);
        expect(await label(listed(2))).toEqual(['Task 1', 'Task 2', undefined]);
        expect(await label(listed(2).replace('- [ ] Draft the training plan', '- [ ] Draft the big training plan'))).toEqual([undefined, 'Task 2', undefined]);
        expect(await label(listed(2).replace('Compared on', 'Looked at on'))).toEqual([undefined, undefined, undefined]);
        expect(await label(listed(2), false)).toEqual([undefined, undefined, undefined]);
    });
});

describe('the setting', () => {
    it.each([[true, true, 1], [true, false, 0], [false, true, 0]])('documents %s and task lists %s: %s labelled', async (meetingDocuments, meetingTaskList, labelled) => {
        const note = listed(1).replace(/^/, '---\naio-meeting-id: 11111111-2222-4333-8444-555555555555\naio-note-type: meeting\n---\n');
        const file = { path: 'Meetings/n.md', basename: 'n', stat: { ctime: 0 } };
        const plugin = {
            settings: { ...DEFAULT_SETTINGS, featureFlags: { 'plaud-import': true }, meetingDocuments, meetingTaskList, meetingMyNames: ['Louis'] },
            app: { vault: { getMarkdownFiles: () => [file], cachedRead: async () => note }, metadataCache: { getFileCache: () => ({ frontmatter: { 'aio-meeting-id': '11111111-2222-4333-8444-555555555555' } }) } },
        };
        const [scanned] = await new MeetingActionsService(plugin as never).scan();
        expect(scanned.parsed.lines).toHaveLength(3);
        const model = await buildReviewModel([scanned], emptyLedger(), []);
        expect(JSON.stringify(model).split('"inList"').length - 1).toBe(labelled);
    });
});

describe('what leaves the note', () => {
    it('Copy for the team is the same with the block, and Word names it as left out', () => {
        expect(buildTeamCopy(listed(2), ['Louis'], false)).toEqual(buildTeamCopy(NOTE, ['Louis'], false));
        const word = (note: string) => { const r = parseMeetingDocument(note, { kind: 'meeting', basename: 'Plan', myNames: ['Louis'] }); if (!r.ok) throw new Error(r.error); return r.value; };
        expect(word(listed(2)).sections).toEqual(word(NOTE).sections);
        expect(word(listed(2)).leftOut).toContainEqual({ where: 'section', heading: 'Shared task list compared with the meeting' });
    });
});
