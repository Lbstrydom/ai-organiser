// @vitest-environment happy-dom
/** The documents window in plain words: the choice per file, what the send line names, what is under Details, and the progress of each step. */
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
import type { DocumentsPorts } from '../src/services/meetingPipeline/meetingDocs/meetingDocumentsService';
import { MeetingDocumentsModal } from '../src/ui/modals/MeetingDocumentsModal';
import { longTalk, screenshot, SHOTS } from './helpers/longMeeting';
import { NOTE, TALK, world } from './helpers/meetingDocWorld';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { answer, kindOf, listWorld, PLAN, ROWS } from './helpers/taskListWorld';
import { plannerBook } from './helpers/taskListOffCases';
import { flush, pageButton as button, pageText as text } from './helpers/testUtils';

vi.setConfig({ testTimeout: 60_000 });

const DECK = 'C:\\invented\\plan.pptx';
const BOARD = 'C:\\invented\\board.png';
const LONG = 'This is a long meeting, so it may take a few minutes.';

async function open(service: Parameters<typeof makeModal>[0], paths: string[]): Promise<void> {
    picker.paths = paths;
    makeModal(service).open();
    await flush(60);
    button(en.meetingDocs.chooseFile).click();
    await flush(120);
}
const makeModal = (service: ConstructorParameters<typeof MeetingDocumentsModal>[2]): MeetingDocumentsModal =>
    new MeetingDocumentsModal({} as never, { t: en } as never, service, NOTE);
const send = async (): Promise<void> => { button(/^Send to /).click(); await flush(120); };
const status = (): string => document.body.querySelector('[role=status]')?.textContent ?? '';
const details = (): string => document.body.querySelector('details > summary[data-ctl="send-details"]')?.parentElement?.textContent ?? '';
/** What is read without opening Details. */
const visible = (): string => { const copy = document.body.cloneNode(true) as HTMLElement; copy.querySelectorAll('details').forEach((d) => d.remove()); return copy.textContent ?? ''; };
const sendLine = (): string => Array.from(document.body.querySelectorAll('p')).map((p) => p.textContent ?? '').filter((p) => p.startsWith('Sends ')).join(' | ');
const radios = (): Array<[string, boolean]> => Array.from(document.body.querySelectorAll<HTMLInputElement>('input[type=radio]'))
    .map((r) => [r.closest('label')?.textContent ?? '', r.checked]);
const radio = (label: string): HTMLInputElement => {
    const found = Array.from(document.body.querySelectorAll<HTMLInputElement>('input[type=radio]')).find((r) => r.closest('label')?.textContent === label);
    if (!found) throw new Error(`no choice ${label}`);
    return found;
};
const DOCUMENT = 'Agenda, slides or document';
const LIST = "Our team's to-do list (Planner or Excel)";
const HELP = 'Checks each task against what was said, and suggests which to close, move or give to someone else. Nothing is changed in your list.';

/** A meeting service that notes what the window's live region said while each request was out. */
async function watched(extra: Partial<DocumentsPorts> = {}) {
    const said: string[] = [];
    const w = await world({
        askText: async () => { said.push(status()); return { success: true, content: '{"links":[]}' }; },
        askPictures: async () => { said.push(status()); return { success: true, content: '{"pictures":[{"p":"P1","text":"Total 4.2 MEUR"}]}' }; },
        ...extra,
    });
    for (const path of SHOTS) w.state.disk.set(path, screenshot());
    w.state.disk.set(DECK, w.bytes);
    return { ...w, said };
}

beforeEach(() => { installObsidianDomShims(); });
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('what is this file', () => {
    it('starts as a document, and each choice does what the old tick did', async () => {
        const w = await listWorld();
        w.state.disk.set(BOARD, screenshot());
        const preview = vi.spyOn(w.service, 'preview');
        await open(w.service, [BOARD]);
        const group = document.body.querySelector('fieldset') as HTMLFieldSetElement;
        expect(group.querySelector('legend')?.textContent).toBe('What is this? board.png');
        expect(radios()).toEqual([[DOCUMENT, true], [LIST, false]]);
        expect(text()).not.toContain(HELP);
        expect(preview.mock.lastCall?.[0][0].list).toBeUndefined();
        radio(LIST).click();
        expect(radios()).toEqual([[DOCUMENT, false], [LIST, true]]);
        expect(document.getElementById(radio(LIST).getAttribute('aria-describedby') ?? '')?.textContent).toBe(HELP);
        expect(preview.mock.lastCall?.[0][0].list).toBeDefined();
        radio(DOCUMENT).click();
        expect(text()).not.toContain(HELP);
        expect(preview.mock.lastCall?.[0][0].list).toBeUndefined();
        expect(w.asked).toHaveLength(0);
    });

    it('is chosen beforehand as the team list for a Planner export, as before', async () => {
        const w = await listWorld();
        await open(w.service, [PLAN]);
        expect(radios()).toEqual([[DOCUMENT, false], [LIST, true]]);
    });

    it('gives each file its own choice', async () => {
        const w = await listWorld();
        w.state.disk.set(BOARD, screenshot());
        await open(w.service, [PLAN, BOARD]);
        const names = Array.from(document.body.querySelectorAll<HTMLInputElement>('input[type=radio]')).map((r) => r.name);
        expect([names.length, new Set(names).size]).toEqual([4, 2]);
    });

    it('is not asked while shared task lists are off', async () => {
        const w = await watched();
        w.state.disk.set(PLAN, plannerBook(ROWS));
        await open(w.service, [PLAN, SHOTS[0]]);
        expect(radios()).toEqual([]);
        expect(text()).not.toContain('What is this?');
    });
});

describe('the send line', () => {
    const cases: Array<[string, string[], string]> = [
        ['a deck with a picture', [DECK], 'Sends the text of 1 slide or page, 1 picture, the text read from it, and the transcript to your AI provider.'],
        ['two screenshots', SHOTS, 'Sends 2 pictures, the text read from them, and the transcript to your AI provider.'],
        ['a spreadsheet', [PLAN], 'Sends the text of 6 rows and the transcript to your AI provider.'],
        ['everything together', [DECK, PLAN, SHOTS[0]], 'Sends the text of 1 slide or page and 6 rows, 2 pictures, the text read from them, and the transcript to your AI provider.'],
    ];
    it.each(cases)('names everything sent for %s, with the counts folded away', async (_name, paths, line) => {
        const w = await watched();
        w.state.disk.set(PLAN, plannerBook(ROWS));
        await open(w.service, paths);
        expect(sendLine()).toBe(line);
        expect(visible()).not.toMatch(/Requests|times|is sent/);
        const box = document.body.querySelector('details') as HTMLDetailsElement;
        expect(box.open).toBe(false);
        expect(details()).toMatch(/^DetailsRequests: \d+\.The transcript is sent \d+ times?\.$/);
        expect(w.said).toEqual([]);
    });

    it('keeps Details open while the window is drawn again', async () => {
        const w = await watched();
        await open(w.service, [DECK]);
        const box = document.body.querySelector('details') as HTMLDetailsElement;
        box.open = true;
        box.dispatchEvent(new Event('toggle'));
        const tick = document.body.querySelector<HTMLInputElement>('input[data-ctl^="pictures-"]') as HTMLInputElement;
        tick.click();
        expect(sendLine()).toBe('Sends the text of 1 slide or page and the transcript to your AI provider.');
        expect(document.body.querySelector('details')?.open).toBe(true);
    });

    it('keeps the keep-out notice for pictures in view', async () => {
        const w = await watched();
        w.state.terms = ['zebra'];
        await open(w.service, [SHOTS[0]]);
        expect(visible()).toContain(en.meetingDocs.keepOutPictures);
    });

    it('names task names, actions and the transcript with speaker names for a team list', async () => {
        const w = await listWorld();
        await open(w.service, [PLAN]);
        expect(sendLine()).toBe('Sends 5 tasks of the shared task list, the names of all 6 tasks, 3 open actions of this note and the transcript with speaker names to your AI provider.');
        expect(visible()).not.toMatch(/Requests|times sent/);
        expect(details()).toMatch(/Requests for the shared task list: 2, then up to \d+ for checking\.For the shared task list the transcript is sent 1 time\./);
    });

    it('names the picture of a team list, what is read from it, the actions and the transcript', async () => {
        const w = await listWorld();
        w.state.disk.set(BOARD, screenshot());
        await open(w.service, [BOARD]);
        radio(LIST).click();
        expect(sendLine()).toBe('Sends the picture of a shared task list, what is read from it, 3 open actions of this note and the transcript with speaker names to your AI provider.');
        expect(details()).toContain('Requests for the shared task list:');
        expect(details()).not.toContain('transcript is sent');
    });

    it('says a meeting is long only when the transcript goes in parts', async () => {
        const w = await watched();
        await open(w.service, SHOTS);
        expect(text()).not.toContain(LONG);
        document.body.replaceChildren();
        w.state.files.set(TALK, longTalk(300));
        await open(w.service, SHOTS);
        expect(visible()).toContain(LONG);
    });
});

describe('progress, step by step', () => {
    it('counts 2 pictures, then the comparison, each with its own total', async () => {
        const w = await watched();
        w.state.files.set(TALK, longTalk(300));
        await open(w.service, SHOTS);
        expect(details()).toContain('Requests: 14.');
        await send();
        expect(w.said).toEqual([
            'Reading your 2 pictures… 1 of 2', 'Reading your 2 pictures… 2 of 2',
            ...Array.from({ length: 12 }, (_, i) => `Comparing with the meeting… part ${i + 1} of 12`),
        ]);
    });

    it('has no counter for a single picture and a single part', async () => {
        const w = await watched();
        await open(w.service, [SHOTS[0]]);
        await send();
        expect(w.said).toEqual(['Reading your picture…', 'Comparing with the meeting…']);
    });

    it('counts parts when one request reads several pictures, and says nothing of pictures when there are none', async () => {
        const w = await watched();
        await open(w.service, [DECK]);
        await send();
        expect(w.said).toEqual(['Reading your picture…', 'Comparing with the meeting…']);
        document.body.replaceChildren();
        w.said.length = 0;
        await open(w.service, [DECK]);
        (document.body.querySelector('input[data-ctl^="pictures-"]') as HTMLInputElement).click();
        await send();
        expect(w.said).toEqual(['Comparing with the meeting…']);
    });

    it('gives the agenda its own step', async () => {
        const w = await watched();
        w.state.disk.set('C:\\invented\\agenda.pptx', w.bytes);
        w.state.disk.set('C:\\invented\\review.pptx', new Uint8Array([...w.bytes]));
        await open(w.service, [DECK, 'C:\\invented\\agenda.pptx']);
        await send();
        expect(w.said.at(-1)).toBe('Comparing the agenda with the meeting…');
        expect(w.said.filter((s) => s.startsWith('Comparing with the meeting'))).toHaveLength(1);
    });

    it('counts the steps of a team list one by one', async () => {
        const said: string[] = [];
        const w = await listWorld();
        w.control.say = () => { said.push(status()); return undefined; };
        await open(w.service, [PLAN]);
        await send();
        const [first, second, ...checks] = said;
        expect([first, second]).toEqual([
            'Comparing the shared task list with the meeting… part 1 of 2', 'Comparing the shared task list with the meeting… part 2 of 2',
        ]);
        expect(checks).toEqual(checks.map((_, i) => (checks.length > 1 ? `Checking what was found… ${i + 1} of ${checks.length}` : 'Checking what was found…')));
        expect(checks.length).toBeGreaterThan(0);
    });

    it('reads the picture of a team list as its own step', async () => {
        const said: string[] = [];
        const rows = { p: 'P1', shows: ['who'], rows: [{ task: 'Supplier price list', who: ['Anna'] }, { task: 'Training plan', who: [] }], complete: true };
        const w = await listWorld({
            askPictures: async () => { said.push(status()); return { success: true, content: JSON.stringify(rows) }; },
            askText: async (prompt) => { said.push(status()); return { success: true, content: answer(kindOf(prompt), prompt) }; },
        });
        w.state.disk.set(BOARD, screenshot());
        await open(w.service, [BOARD]);
        radio(LIST).click();
        await send();
        expect(said[0]).toBe('Reading your picture of the shared task list…');
        expect(said[1]).toMatch(/^Comparing the shared task list with the meeting… part 1 of \d+$/);
    });
});
