// @vitest-environment happy-dom
/** The documents window with a shared task list: the tick, the options, the result, the answers, and that nothing of it shows without a list. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        constructor(public app: unknown) {}
        setTitle(t: string): void { this.modalEl.setAttribute('data-title', t); }
        onOpen(): void { /* the window's own */ }
        onClose(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { if (!this.modalEl.isConnected) return; this.modalEl.remove(); this.onClose(); }
    }
    return { ...real, Modal: DomModal };
});
const picker = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock('../src/ui/utils/filePickers', () => ({ tryNativeFilePicker: vi.fn(async () => picker.paths), openVaultFilePicker: vi.fn() }));

import { en } from '../src/i18n/en';
import { MeetingDocumentsModal } from '../src/ui/modals/MeetingDocumentsModal';
import { NOTE } from './helpers/meetingDocWorld';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { answer, before, listWorld, PLAN, ROWS, type ListWorld } from './helpers/taskListWorld';
import { action, task } from './helpers/taskListRows';
import { ListChoices } from '../src/ui/components/TaskListPanel';

const t = en.meetingDocs.tasks;
const flush = async (): Promise<void> => { for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 0)); };
const buttons = (): HTMLButtonElement[] => Array.from(document.body.querySelectorAll('button'));
const button = (name: string | RegExp): HTMLButtonElement => {
    const found = buttons().find((b) => (typeof name === 'string' ? b.textContent === name : name.test(b.textContent ?? '')));
    if (!found) throw new Error(`no button ${String(name)} in ${buttons().map((b) => b.textContent).join(' | ')}`);
    return found;
};
const boxes = (name: string | RegExp): HTMLInputElement[] => Array.from(document.body.querySelectorAll('label'))
    .filter((l) => (typeof name === 'string' ? l.textContent === name : name.test(l.textContent ?? ''))).flatMap((l) => Array.from(l.querySelectorAll<HTMLInputElement>('input[type=checkbox]')));
const box = (name: string | RegExp): HTMLInputElement => { const [b] = boxes(name); if (!b) throw new Error(`no checkbox ${String(name)}`); return b; };
const text = (): string => document.body.textContent ?? '';
const status = (): string => document.body.querySelector('[role=status]')?.textContent ?? '';
/** The heading above the row with this name. */
const groupOf = (name: string): string => boxes(name)[0]?.closest('.ai-organiser-task-list-group')?.querySelector('h5')?.textContent ?? '';

async function open(w: ListWorld, path = PLAN): Promise<MeetingDocumentsModal> {
    picker.paths = [path];
    const modal = new MeetingDocumentsModal({} as never, { t: en } as never, w.service, NOTE);
    modal.open();
    await flush();
    button(en.meetingDocs.chooseFile).click();
    await flush();
    return modal;
}
async function send(): Promise<void> { button(/^Send to /).click(); await flush(); }

beforeEach(() => { installObsidianDomShims(); });
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('the window with a shared task list', () => {
    it('ticks a Planner export beforehand, says what it sends, and sends only on the press', async () => {
        const w = await listWorld();
        await open(w);
        expect(box(/shared task list/i).checked).toBe(true);
        expect(text()).toContain('6 tasks · 1 completed · Planner export');
        expect(text()).toContain(t.ownActions);
        expect(text()).toContain('Sends 5 tasks of the shared task list, the names of all 6 tasks, 3 open actions of this note and the transcript');
        expect(text()).toContain('Requests: 2, then up to');
        expect(button(/^Send to claude/).disabled).toBe(false);
        expect(w.asked).toHaveLength(0);
    });

    it('treats the same file as a document again when the tick is taken away', async () => {
        const w = await listWorld();
        await open(w);
        box(/shared task list/i).click();
        expect(text()).not.toContain(t.ownActions);
        await send();
        expect(w.asked.map((a) => a.kind)).toEqual(['document']);
    });

    it('shows the groups, with a question unticked, and writes only what is ticked', async () => {
        const w = await listWorld();
        await open(w);
        await send();
        expect(status()).toContain('2 changes for the shared list.');
        expect(groupOf('Supplier price list')).toBe('Change in Planner (2)');
        expect(groupOf('Website texts')).toBe('Please check (1)');
        expect(box('Website texts').checked).toBe(false);
        expect(text()).toContain('Not found in the talk: 1 task');
        box('Supplier price list').click();
        button('Add to note').click();
        await flush();
        expect(w.note()).toContain('| Training plan |');
        expect(w.note()).not.toContain('| Supplier price list |');
        expect(text()).toContain(t.added);
        expect(w.note().slice(w.note().indexOf('## Actions'))).toBe(before.slice(before.indexOf('## Actions')));
    });

    it('what needs no decision has no tick, is not counted, and does not stand for a tick', () => {
        const row = (n: number, group: 'change' | 'not-found') => ({ row: task(n, `Work ${n}`), group, changes: [], questions: [], at: [] });
        const partly = { action: action(1, 'Call the printer'), is: 'partly' as const, row: task(3, 'Flyers') };
        const choices = (tasks: Array<ReturnType<typeof row>>) => new ListChoices({ name: 'x', tool: 'planner', picture: [], partial: false, all: 3, result: { tasks, actions: [partly] } });
        const some = choices([row(1, 'change'), row(2, 'not-found')]);
        expect([some.counts(), some.adds]).toEqual([{ changes: 1, questions: 0 }, true]);
        some.left.add('t:K1');
        expect(some.adds).toBe(false);
        // With nothing to tick, the person can still put it into the note.
        expect(choices([row(2, 'not-found')]).adds).toBe(true);
    });

    it('the date it heard stands in the box, and only the button makes a change of it', async () => {
        const w = await listWorld();
        w.control.say = (kind, prompt) => (kind === 'check' ? { success: true, content: answer(kind, prompt).replace('"how":"agreed","value":"","t":"T3"', '"how":"agreed","value":"2027-01-31","t":"T3"') } : undefined);
        await open(w);
        await send();
        expect(text()).toContain('New due date, perhaps 2027-01-31?');
        expect(document.body.querySelector<HTMLInputElement>('input[type=date]')?.value).toBe('2027-01-31');
        expect(groupOf('Website texts')).toBe('Please check (1)');
        button(t.useDate).click();
        expect(text()).toContain('Due date: 2027-01-31 (confirmed by you)');
    });

    it('turns a loose date into a change only with the date the person gives, and back', async () => {
        const w = await listWorld();
        await open(w);
        await send();
        const use = button(t.useDate);
        expect(use.disabled).toBe(true);
        const input = document.body.querySelector<HTMLInputElement>('input[type=date]');
        if (!input) throw new Error('no date');
        expect(input.value).toBe('');
        input.value = '2027-01-31';
        input.dispatchEvent(new Event('input'));
        button(t.useDate).click();
        expect(groupOf('Website texts')).toBe('Change in Planner (3)');
        expect(box('Website texts').checked).toBe(true);
        expect(text()).toContain('Due date: 2027-01-31 (confirmed by you)');
        button(t.undo).click();
        expect(groupOf('Website texts')).toBe('Please check (1)');
        expect(box('Website texts').checked).toBe(false);
    });

    it('offers no way to make an action of a task', async () => {
        const w = await listWorld();
        await open(w);
        await send();
        expect(buttons().map((b) => b.textContent).filter((b) => /action|google|task/i.test(b ?? ''))).toEqual([]);
    });

    it('asks for the column with the tasks, and then does not call the list Planner', async () => {
        const w = await listWorld({}, ROWS, ['Nr', 'Was', 'Wo', 'Stand', 'Wer', 'Bis', 'a', 'b']);
        await open(w);
        expect(box(/shared task list/i).checked).toBe(false);
        box(/shared task list/i).click();
        expect(button(/^Send to/).disabled).toBe(true);
        // Said once, beside the choice.
        expect(text().split('The column with the tasks is not known.')).toHaveLength(2);
        for (const [column, heading] of [['task', 'Was'], ['who', 'Wer'], ['due', 'Bis'], ['state', 'Stand']]) {
            const select = document.body.querySelector<HTMLSelectElement>(`select[data-ctl^="list-${column}-"]`);
            if (!select) throw new Error(column);
            select.value = heading;
            select.dispatchEvent(new Event('change'));
        }
        await send();
        expect(text()).toContain('Change in the shared list (2)');
        expect(text()).not.toContain('Planner');
    });

    it('lets the person choose parts of the list', async () => {
        const w = await listWorld();
        await open(w);
        box('People (2)').click();
        expect(text()).toContain('Sends 3 tasks of the shared task list, the names of all 6 tasks');
        box('Buying (3)').click();
        // No open task is left, but the actions can still be compared.
        expect(text()).toContain('The transcript is not sent.');
        expect(button(/^Send to/).disabled).toBe(false);
    });

    it('shows how many more requests are needed and sends them only after another press', async () => {
        const w = await listWorld();
        w.control.say = (_k, _p, n) => (n === 1 ? { success: false } : undefined);
        await open(w);
        await send();
        expect(document.body.querySelector('[role=alert]')?.textContent).toContain('The AI gave no complete answer.');
        expect(w.asked).toHaveLength(1);
        button(/^Send 2 more requests$/).click();
        await flush();
        expect(w.asked).toHaveLength(3);
        expect(status()).toContain('2 more requests are needed');
        button(/^Send 2 more requests$/).click();
        await flush();
        expect(button('Add to note')).toBeTruthy();
    });

    it('says nothing about shared lists when no list was added', async () => {
        const w = await listWorld();
        w.state.disk.set('C:\\invented\\plan.pptx', w.bytes);
        await open(w, 'C:\\invented\\plan.pptx');
        expect(text()).not.toMatch(/shared task list|shared list|Planner/i);
        await send();
        button('Add to note').click();
        await flush();
        expect(w.note()).not.toContain('aio:meeting-tasks');
        expect(text()).not.toMatch(/shared task list|shared list|Planner/i);
    });

    it('has a heading for every group and a name for every control', async () => {
        const w = await listWorld();
        await open(w);
        await send();
        for (const c of Array.from(document.body.querySelectorAll('input, select, button'))) {
            expect([c.outerHTML, (c.getAttribute('aria-label') ?? c.closest('label')?.textContent ?? c.textContent ?? '') !== '']).toEqual([c.outerHTML, true]);
        }
        const ctl = Array.from(document.body.querySelectorAll('[data-ctl]')).map((e) => e.getAttribute('data-ctl'));
        expect(new Set(ctl).size).toBe(ctl.length);
    });
});
