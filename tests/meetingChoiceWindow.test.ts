// @vitest-environment happy-dom
/** Someday and Project… in Review meeting actions: where they are offered, the marks on a row, the project window, Send and closing. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        containerEl = document.createElement('div');
        constructor(public app: unknown) {}
        setTitle(title: string): void { this.modalEl.dataset.title = title; }
        onOpen(): void { /* the window's own */ }
        onClose(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { (this as unknown as { onClose(): void }).onClose(); this.modalEl.remove(); }
    }
    class ButtonComponent {
        private readonly el = document.createElement('button');
        constructor(host: HTMLElement) { host.append(this.el); }
        setButtonText(v: string) { this.el.textContent = v; return this; }
        setCta() { return this; }
        onClick(fn: () => void) { this.el.addEventListener('click', fn); return this; }
    }
    return { ...real, Modal: DomModal, ButtonComponent };
});
vi.mock('../src/commands/inboxSweepCommands', () => ({ runSendApproved: vi.fn(async () => undefined) }));

import { en } from '../src/i18n/en';
import { MeetingActionsReviewModal } from '../src/ui/modals/MeetingActionsReviewModal';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { flush } from './helpers/testUtils';
import { ChoiceWorld, MEETING_PATH, PROJECT_PATH, projectText } from './helpers/choiceWorld';

const t = en.meetingPipeline;

beforeEach(() => installObsidianDomShims());
afterEach(() => { document.body.replaceChildren(); });

async function open(over: Record<string, unknown> = { meetingActionChoices: true, tasksScriptUrl: 'x' }) {
    const w = new ChoiceWorld();
    const { plugin, service } = w.build(over);
    const modal = new MeetingActionsReviewModal({} as never, plugin, service, MEETING_PATH);
    modal.open();
    await flush(50);
    return { w, modal, service };
}
const row = (text: string): HTMLElement => Array.from(document.querySelectorAll('li.ai-organiser-meeting-row')).find((li) => li.textContent?.includes(text)) as HTMLElement;
const button = (label: string, host: ParentNode = document.body): HTMLButtonElement => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label) as HTMLButtonElement;
const press = async (label: string, host?: ParentNode): Promise<void> => { button(label, host).click(); await flush(50); };
const box = (text: string): HTMLInputElement => row(text).querySelector('input[type=checkbox]') as HTMLInputElement;
const type = (selector: string, value: string): void => { const i = document.querySelector(selector) as HTMLInputElement; i.value = value; i.dispatchEvent(new Event('input')); };
const choose = async (text: string, step: string): Promise<void> => {
    await press(t.choiceProjectButton, row(text));
    (document.querySelector('.ai-organiser-project-picker-button') as HTMLButtonElement).click();
    type('#ai-organiser-meeting-step-input', step);
    await press(t.projectUse);
};

describe('where the choices are offered', () => {
    it('on own and unowned actions, not on another person\'s', async () => {
        await open();
        expect(button(t.choiceSomedayButton, row('Run'))).toBeTruthy();
        expect(button(t.choiceProjectButton, row('Book'))).toBeTruthy();
        expect(button(t.choiceSomedayButton, row('Send the deck'))).toBeUndefined();
    });

    it.each([
        ['the switch is off', {}],
        ['nothing is set up', { meetingActionChoices: true, tasksRoutingRules: [], paraRoots: [] }],
    ])('not at all when %s', async (name, over) => {
        const h = await open(over);
        expect(button(t.choiceSomedayButton)).toBeUndefined();
        if (name === 'the switch is off') expect(button(t.choiceProjectButton)).toBeUndefined();
    });
});

describe('the marks on a row', () => {
    it('an unticked row keeps its choice when other rows are sent', async () => {
        const h = await open();
        await press(t.choiceSomedayButton, row('Book'));
        box('Book').checked = false;
        box('Book').dispatchEvent(new Event('change'));
        box('Run').checked = true;
        box('Run').dispatchEvent(new Event('change'));
        await press('Send 1 to Google Tasks', document.body);
        expect(row('Book').querySelector('[role=status]')).not.toBeNull();
    });

    it('Someday says where it goes and ticks the row; Undo puts the tick back', async () => {
        const h = await open();
        box('Book').checked = false;
        box('Book').dispatchEvent(new Event('change'));
        await press(t.choiceSomedayButton, row('Book'));
        expect(row('Book').querySelector('[role=status]')?.textContent).toBe('Someday: goes to "Some day" without a date');
        expect(box('Book').checked).toBe(true);
        expect(h.w.settings.sweepApprovals).toEqual([]);
        await press(t.choiceUndo, row('Book'));
        expect(box('Book').checked).toBe(false);
        expect(row('Book').querySelector('[role=status]')).toBeNull();
    });

    it('Project: Use this needs a project and a step, the row shows both, and Send does both halves', async () => {
        const h = await open();
        await press(t.choiceProjectButton, row('Run'));
        expect(button(t.projectUse).disabled).toBe(true);
        (document.querySelector('.ai-organiser-project-picker-button') as HTMLButtonElement).click();
        expect(button(t.projectUse).disabled).toBe(true);
        type('#ai-organiser-meeting-step-input', 'Someday: no');
        expect(button(t.projectUse).disabled).toBe(true);
        type('#ai-organiser-meeting-step-input', 'Ask Kim');
        expect(button(t.projectUse).disabled).toBe(false);
        await press(t.projectUse);
        expect(row('Run').querySelector('[role=status]')?.textContent).toBe('Project: Pilot programme. First step: Ask Kim');
        expect(document.activeElement?.textContent).toBe(t.choiceUndo);
        expect(h.w.disk.get(PROJECT_PATH)).toBe(projectText());
        await press('Send 2 to Google Tasks');
        expect(h.w.settings.sweepApprovals[0].tasks.map((x) => x.text)).toEqual(['Ask Kim', 'Book the room']);
        expect(h.w.disk.get(PROJECT_PATH)).toContain('## Wanted results');
        // Queued now: nothing left to choose or tick
        expect(row('Run').querySelector('.ai-organiser-meeting-choice')).toBeNull();
        expect(box('Run')).toBeNull();
    });

    it('a refused row stays with its choice and reason, the other goes', async () => {
        const h = await open();
        await choose('Run', 'Ask Kim');
        h.w.files.delete(PROJECT_PATH);
        await press('Send 2 to Google Tasks');
        expect(row('Run').querySelector('[role=status]')?.textContent).toContain('Ask Kim');
        expect(row('Run').querySelector('[role=alert]')?.textContent).toContain('could not be found');
        expect(box('Run').checked).toBe(true);
        expect(box('Book')).toBeNull();
        expect(h.w.settings.sweepApprovals[0].tasks.map((x) => x.text)).toEqual(['Book the room']);
    });

    it('asks before closing with a project chosen, not with someday', async () => {
        const h = await open();
        await press(t.choiceSomedayButton, row('Book'));
        h.modal.close();
        expect(document.querySelector('li')).toBeNull();
        const again = await open();
        await choose('Run', 'Ask Kim');
        again.modal.close();
        expect(document.body.textContent).toContain(t.choiceLeaveText);
        expect(row('Run')).toBeTruthy();
        await press(t.choiceLeaveYes);
        expect(document.querySelector('li')).toBeNull();
    });
});
