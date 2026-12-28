// @vitest-environment happy-dom
/**
 * "Suggest a folder" in the filing window. Off: the window is the same, byte for byte, as before the feature (golden recorded from
 * 76ae3416), and the index is not read. On: similar notes' folders, Ask AI with its scope, a late answer dropped, focus kept.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';

vi.mock('obsidian', async () => {
    const m = await import('./mocks/obsidian');
    class DomModal {
        contentEl: HTMLElement = document.createElement('div');
        titleEl: HTMLElement = document.createElement('div');
        constructor(public app: unknown) {}
        open(): void { (this as unknown as { onOpen(): void }).onOpen(); }
        close(): void { (this as unknown as { onClose(): void }).onClose(); }
    }
    class Notice { constructor(public text: unknown) { /* shown */ } hide(): void { /* no-op */ } }
    return { ...m, Modal: DomModal, Notice, TFile: m.TFile };
});

const fileNoteMock = vi.fn();
vi.mock('../src/services/filing/fileNote', () => ({ fileNote: (...a: unknown[]) => fileNoteMock(...a), undoMove: vi.fn() }));
const planInput = vi.fn();
vi.mock('../src/services/filing/filingContext', () => ({ planInputFor: (...a: unknown[]) => planInput(...a), standingFor: async () => ({ undecided: 0, sentTasks: false }) }));
const ORIGINAL_OFFERED = ['1 Projects/Scoring', '2 Areas/Partners', 'Work/Clients/Acme'];
let offered = ORIGINAL_OFFERED;
vi.mock('../src/services/filing/otherFolders', async (orig) => ({ ...(await orig<object>()), otherFolders: () => offered, pluginOwnedFolders: () => [] }));
vi.mock('../src/services/inboxSweep/sweepFiling', () => ({ filingFoldersFor: () => ['1 Projects/Scoring', '2 Areas/Partners'], pluginArchiveFolder: () => null }));
vi.mock('../src/services/filing/laterFolder', () => ({ setLaterAndPark: vi.fn(), undoLater: vi.fn() }));
vi.mock('../src/ui/views/processRefresh', () => ({ refreshProcessViews: vi.fn() }));
vi.mock('../src/ui/modals/MeetingActionsReviewModal', () => ({ MeetingActionsReviewModal: class { open(): void { /* no-op */ } } }));
const neighbours = vi.fn(async (): Promise<Array<{ path: string; score: number }>> => []);
vi.mock('../src/services/filing/similarFolders', async (orig) => ({ ...(await orig<object>()), similarNotesFor: () => neighbours() }));
const ask = vi.fn();
vi.mock('../src/services/filing/aiFolderSuggest', async (orig) => ({
    ...(await orig<object>()),
    filingTargets: () => ['1 Projects/Scoring', '2 Areas/Partners', '3 Reference/Markets', '3 Reference/Markets/Energy'],
    suggestFolderWithAi: (...a: unknown[]) => ask(...a),
}));

import { TFile } from 'obsidian';
import { createTFile } from './mocks/obsidian';
import { FileNoteModal } from '../src/ui/modals/FileNoteModal';
import { getTranslations } from '../src/i18n';
import { buttonsIn as buttons } from './helpers/testUtils';

type Opts = { text?: string; cls?: string; attr?: Record<string, string>; type?: string };
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
proto.createEl = function (this: HTMLElement, tag: string, o: Opts = {}) { const e = document.createElement(tag); if (o.text) e.textContent = o.text; if (o.cls) e.className = o.cls; if (o.type) (e as HTMLInputElement).type = o.type; for (const [k, v] of Object.entries(o.attr ?? {})) e.setAttribute(k, v); this.appendChild(e); return e; };
proto.addClass = function (this: HTMLElement, c: string) { this.classList.add(c); };
proto.createDiv = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('div', o); };
proto.createSpan = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('span', o); };
proto.empty = function (this: HTMLElement) { this.replaceChildren(); };
proto.setText = function (this: HTMLElement, t: string) { this.textContent = t; };
(globalThis as unknown as { activeDocument: Document }).activeDocument = document;

const INPUT = { title: 'Scoring workshop', created: 0, later: undefined, now: new Date('2026-12-17T12:00:00').getTime(), projectFolder: null, earlier: [], folders: ['1 Projects/Scoring', '2 Areas/Partners'], archive: '4 Archive', undecidedActions: false, haveRoots: true };
const ON = { noteFiling: true, filingAiSuggest: true, featureFlags: { 'inbox-sweep': true, provider: true, 'semantic-search': true }, enableSemanticSearch: false };

function open(over: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) {
    const file = createTFile('0 Inbox/Scoring workshop.md') as TFile & { stat: unknown };
    file.stat = { ctime: 0, mtime: 0, size: 1 };
    planInput.mockReturnValue({ ...INPUT, ...over });
    const store = { getDocumentsByFile: vi.fn() };
    const plugin = { t: getTranslations('en'), settings, vectorStore: store, app: { vault: { getAbstractFileByPath: () => file, read: async () => 'text' } } };
    const modal = new FileNoteModal(plugin.app as never, plugin as never, file.path, {});
    document.body.appendChild((modal as unknown as { contentEl: HTMLElement }).contentEl);
    modal.open();
    return { modal, store, el: (modal as unknown as { contentEl: HTMLElement }).contentEl };
}
const named = (el: HTMLElement, label: string): HTMLButtonElement => buttons(el).find((b) => b.textContent === label)!;
const listNamed = (el: HTMLElement, name: string): HTMLElement | undefined => Array.from(el.querySelectorAll('ul')).find((u) => document.getElementById(u.getAttribute('aria-labelledby') ?? '')?.textContent === name);
const golden = JSON.parse(fs.readFileSync('tests/fixtures/fileNoteModal-off.json', 'utf8')) as { withSuggestion: string; noSuggestion: string };
/** The container-name ids count up across the whole run; compare without them */
const noIds = (html: string): string => html.replace(/ai-organiser-name-\d+/g, 'ai-organiser-name-N');
const later = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => { offered = ORIGINAL_OFFERED; document.body.replaceChildren(); ask.mockReset(); neighbours.mockReset(); neighbours.mockResolvedValue([]); fileNoteMock.mockReset(); });

describe('Suggest a folder off', () => {
    it('the window is byte-identical to before the feature, and the index is not read', async () => {
        for (const settings of [{}, { ...ON, filingAiSuggest: false }, { ...ON, noteFiling: false }]) {
            const a = open({}, settings);
            const b = open({ title: 'European datacentre deep research' }, settings);
            await later();
            expect(noIds(a.el.innerHTML)).toBe(noIds(golden.withSuggestion));
            expect(noIds(b.el.innerHTML)).toBe(noIds(golden.noSuggestion));
            expect(neighbours).not.toHaveBeenCalled();
            expect(a.store.getDocumentsByFile).not.toHaveBeenCalled();
        }
    });
});

describe('Ask AI off', () => {
    it('there is no Ask AI button and nothing asks, with the feature off in any way', async () => {
        for (const settings of [{}, { ...ON, filingAiSuggest: false }, { ...ON, noteFiling: false }]) {
            const { el } = open({}, settings);
            offered = ['3 Reference/Markets'];
            await later();
            expect(buttons(el).some((b) => b.textContent === 'Ask AI' || (b.getAttribute('aria-label') ?? '').startsWith('Ask AI'))).toBe(false);
            expect(ask).not.toHaveBeenCalled();
        }
    });
});

describe('Ask AI on: the browse area is the one place to look', () => {
    const TREE = ['1 Projects', '1 Projects/Scoring', '2 Areas', '2 Areas/Partners', '3 Reference', '3 Reference/Markets', '3 Reference/Markets/Energy', '3 Reference/Markets/Power'];
    const openOn = (over: Record<string, unknown> = {}) => { offered = TREE; return open({ title: 'European datacentre deep research', ...over }, ON); };
    const askButton = (el: HTMLElement) => buttons(el).find((b) => b.textContent === 'Ask AI')!;
    /** Open each folder on the way down, from wherever the browser is */
    const into = (el: HTMLElement, folder: string): void => { for (const part of folder.split('/')) buttons(el).find((b) => b.getAttribute('aria-label') === `Open ${part}` && b.isConnected)?.click(); };
    const rowTitles = (el: HTMLElement) => Array.from(el.querySelectorAll('.ai-organiser-filing-browse-row .ai-organiser-action-row-title')).map((n) => n.textContent);

    it('the old Ask AI block is gone: no Look in, no chips, no Choose a folder, no two suggest buttons; one Ask AI button, one crumb each', () => {
        const { el } = openOn();
        const text = el.textContent ?? '';
        for (const gone of ['Look in', 'Choose a folder', 'Suggest a folder', 'Suggest a new folder here']) expect(text, gone).not.toContain(gone);
        expect(el.querySelector('select')).toBeNull();
        expect(el.querySelector('.ai-organiser-filing-chip')).toBeNull();
        expect(buttons(el).filter((b) => b.textContent === 'Ask AI')).toHaveLength(1);
        into(el, '3 Reference');
        expect(buttons(el).filter((b) => b.textContent === '3 Reference')).toHaveLength(1);
        const order = Array.from(el.querySelectorAll('h4, button')).map((n) => n.textContent);
        expect(order.indexOf('Ask AI')).toBeGreaterThan(order.indexOf('Browse folders'));
    });

    it('similar notes add their folder with the count after the rule suggestion', async () => {
        neighbours.mockResolvedValue([1, 2, 3].map((i) => ({ path: `3 Reference/Markets/n${i}.md`, score: 0.8 })));
        const { el } = openOn({ title: 'x' });
        await vi.waitFor(() => expect(el.textContent).toContain('3 Reference/Markets · 3 similar notes are here'));
    });

    it('shows none with semantic search off, whatever the old setting says', async () => {
        neighbours.mockResolvedValue([1, 2, 3].map((i) => ({ path: `3 Reference/Markets/n${i}.md`, score: 0.8 })));
        const { el } = open({}, { ...ON, featureFlags: { ...ON.featureFlags, 'semantic-search': false }, enableSemanticSearch: true });
        await later();
        expect(el.textContent).not.toContain('similar notes are here');
        expect(neighbours).not.toHaveBeenCalled();
    });

    it('the AI scope follows the browsed level: the top, then a folder, then a deeper one', async () => {
        ask.mockResolvedValue({ ok: true, value: { picks: [], newFolder: null } });
        const { el } = openOn();
        askButton(el).click();
        await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
        expect(ask.mock.calls[0][1]).toMatchObject({ scope: null });
        await vi.waitFor(() => expect(askButton(el).disabled).toBe(false));
        into(el, '3 Reference');
        askButton(el).click();
        await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
        expect(ask.mock.calls[1][1]).toMatchObject({ scope: '3 Reference' });
        await vi.waitFor(() => expect(askButton(el).disabled).toBe(false));
        into(el, '3 Reference/Markets');
        askButton(el).click();
        await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(3));
        expect(ask.mock.calls[2][1]).toMatchObject({ scope: '3 Reference/Markets' });
    });

    it('existing-folder picks are marked AI pick and move to the top of the level; filing there files', async () => {
        ask.mockResolvedValue({ ok: true, value: { picks: [{ folder: '3 Reference/Markets/Power', why: 'Prices' }], newFolder: null } });
        fileNoteMock.mockResolvedValue({ ok: false, error: 'filing-name-taken' });
        const { el } = openOn();
        into(el, '3 Reference/Markets');
        expect(rowTitles(el)).toEqual(['Markets', 'Energy', 'Power']);
        askButton(el).click();
        await vi.waitFor(() => expect(el.textContent).toContain('AI pick'));
        expect(rowTitles(el)).toEqual(['Markets', 'Power', 'Energy']);
        expect(el.textContent).toContain('AI pick · Prices');
        buttons(el).find((b) => b.getAttribute('aria-label') === 'File in 3 Reference/Markets/Power')!.click();
        await vi.waitFor(() => expect(fileNoteMock).toHaveBeenCalled());
        expect(fileNoteMock.mock.calls[0][1]).toEqual({ path: '0 Inbox/Scoring workshop.md', to: { type: 'move', folder: '3 Reference/Markets/Power' } });
    });

    it('a stale answer is dropped after navigating: the old level\'s picks never paint on the new one', async () => {
        const answers: Array<(v: unknown) => void> = [];
        ask.mockImplementation(() => new Promise((r) => { answers.push(r); }));
        const { el } = openOn();
        into(el, '3 Reference');
        askButton(el).click();
        const signal = (ask.mock.calls[0][1] as { signal: AbortSignal }).signal;
        into(el, '3 Reference/Markets');
        expect(signal.aborted).toBe(true);
        expect(askButton(el).disabled).toBe(false);
        expect(el.textContent).not.toContain('Looking at your folders…');
        answers[0]({ ok: true, value: { picks: [{ folder: '3 Reference/Markets/Energy', why: 'old' }], newFolder: null } });
        await later();
        expect(el.textContent).not.toContain('AI pick');
        // The new level asks afresh and shows its own answer
        askButton(el).click();
        expect(ask.mock.calls[1][1]).toMatchObject({ scope: '3 Reference/Markets' });
        answers[1]({ ok: true, value: { picks: [{ folder: '3 Reference/Markets/Power', why: 'new' }], newFolder: null } });
        await vi.waitFor(() => expect(el.textContent).toContain('AI pick · new'));
    });

    it('going back up and down clears the picks too', async () => {
        ask.mockResolvedValue({ ok: true, value: { picks: [{ folder: '3 Reference/Markets/Power', why: 'x' }], newFolder: null } });
        const { el } = openOn();
        into(el, '3 Reference/Markets');
        askButton(el).click();
        await vi.waitFor(() => expect(el.textContent).toContain('AI pick'));
        buttons(el).find((b) => b.textContent === 'Top')!.click();
        expect(el.textContent).not.toContain('AI pick');
        into(el, '3 Reference');
        expect(el.textContent).not.toContain('AI pick');
    });

    it('a new-folder pick only prefills the box for the person to edit; nothing is created', async () => {
        ask.mockResolvedValue({ ok: true, value: { picks: [], newFolder: { path: '3 Reference/Markets/Sites', typed: '3 Reference/Markets/Sites', why: 'Places' } } });
        const { el } = openOn();
        into(el, '3 Reference/Markets');
        askButton(el).click();
        await vi.waitFor(() => expect((el.querySelector('input[aria-label="Name of the new folder"]') as HTMLInputElement).value).toBe('Sites'));
        expect(el.textContent).toContain('AI suggests this new folder: Places');
        expect(fileNoteMock).not.toHaveBeenCalled();
        expect(buttons(el).filter((b) => b.textContent === 'Create and file here')).toHaveLength(1);
    });

    it('a twin says it already exists, and a folder of the same name elsewhere is listed as that, not as an AI pick', async () => {
        ask.mockResolvedValueOnce({ ok: true, value: { picks: [{ folder: '3 Reference/Markets/Energy', why: 'Power prices', how: 'exists' }], newFolder: null } });
        const { el } = openOn();
        into(el, '3 Reference/Markets');
        askButton(el).click();
        await vi.waitFor(() => expect(el.textContent).toContain('AI pick · Already exists: Power prices'));
        ask.mockResolvedValueOnce({ ok: true, value: { picks: [], newFolder: { path: '3 Reference/Markets/Scoring', typed: '3 Reference/Markets/Scoring', why: 'x' }, elsewhere: { folder: '1 Projects/Scoring', project: true } } });
        await vi.waitFor(() => expect(askButton(el).disabled).toBe(false));
        askButton(el).click();
        await vi.waitFor(() => expect(el.textContent).toContain('Or the project of the same name: 1 Projects/Scoring'));
        expect(el.textContent).not.toContain('AI pick');
    });

    it('a name the person is typing is never replaced by a proposal, or lost when the answer arrives', async () => {
        let answer!: (v: unknown) => void;
        ask.mockReturnValue(new Promise((r) => { answer = r; }));
        const { el } = openOn();
        into(el, '3 Reference/Markets');
        askButton(el).click();
        const box = () => el.querySelector('input[aria-label="Name of the new folder"]') as HTMLInputElement;
        box().value = 'My own name';
        box().dispatchEvent(new Event('input'));
        box().focus();
        answer({ ok: true, value: { picks: [], newFolder: { path: '3 Reference/Markets/Sites', typed: '3 Reference/Markets/Sites', why: 'Places' } } });
        await vi.waitFor(() => expect(askButton(el).disabled).toBe(false));
        expect(el.textContent).not.toContain('AI suggests this new folder');
        expect(box().value).toBe('My own name');
        expect(document.activeElement).toBe(box());
    });

    it('an emptied name box stays empty, and focus elsewhere in the window is left there', async () => {
        let answer!: (v: unknown) => void;
        ask.mockReturnValue(new Promise((r) => { answer = r; }));
        const { el } = openOn();
        into(el, '3 Reference/Markets');
        askButton(el).click();
        const box = () => el.querySelector('input[aria-label="Name of the new folder"]') as HTMLInputElement;
        box().value = '';
        box().dispatchEvent(new Event('input'));
        const search = el.querySelector('input[aria-label="Other folder"]') as HTMLInputElement;
        search.focus();
        answer({ ok: true, value: { picks: [], newFolder: { path: '3 Reference/Markets/Sites', typed: '3 Reference/Markets/Sites', why: 'Places' } } });
        await vi.waitFor(() => expect(askButton(el).disabled).toBe(false));
        expect(el.textContent).not.toContain('AI suggests this new folder');
        expect(box().value).toBe('');
        expect(document.activeElement).toBe(search);
    });

    it('at the top there is no New folder box to prefill, and a new-folder answer shows nothing', async () => {
        ask.mockResolvedValue({ ok: true, value: { picks: [], newFolder: { path: '3 Reference/New', typed: '3 Reference/New', why: 'x' } } });
        const { el } = openOn();
        expect(el.querySelector('input[aria-label="Name of the new folder"]')).toBeNull();
        askButton(el).click();
        await vi.waitFor(() => expect(askButton(el).disabled).toBe(false));
        expect(el.querySelector('input[aria-label="Name of the new folder"]')).toBeNull();
        expect(fileNoteMock).not.toHaveBeenCalled();
    });

    it('nothing fits says so; a refusal shows its own rule and names a folder or tag only', async () => {
        ask.mockResolvedValueOnce({ ok: true, value: { picks: [], newFolder: null } });
        const { el } = openOn();
        askButton(el).click();
        await vi.waitFor(() => expect(el.textContent).toContain('No folder here fits'));
        for (const [error, text] of [['filing-ai-out-term', 'A word you keep out'], ['filing-ai-out-tag', 'a tag you keep out'], ['filing-ai-out-protected', 'protected folder']] as const) {
            ask.mockResolvedValueOnce({ ok: false, error });
            askButton(el).click();
            await vi.waitFor(() => expect(el.textContent).toContain(text));
            expect(askButton(el).disabled).toBe(false);
        }
    });

    it('an answer after the window closed is dropped, and closing aborts the request', async () => {
        let answer!: (v: unknown) => void;
        ask.mockReturnValue(new Promise((r) => { answer = r; }));
        const { el, modal } = openOn();
        askButton(el).click();
        const signal = (ask.mock.calls[0][1] as { signal: AbortSignal }).signal;
        modal.close();
        expect(signal.aborted).toBe(true);
        answer({ ok: true, value: { picks: [{ folder: '2 Areas/Partners', why: 'late' }], newFolder: null } });
        await later();
        expect(el.textContent).not.toContain('late');
    });

    it('Archive, Later and Trash are unchanged', () => {
        const { el } = openOn();
        expect(buttons(el).some((b) => b.textContent === 'Archive')).toBe(true);
        expect(Array.from(el.querySelectorAll('h4')).map((h) => h.textContent)).toContain('Not yet: bring it back');
    });

    it('similar notes that arrive during a filing are not drawn', async () => {
        let give!: (v: Array<{ path: string; score: number }>) => void;
        neighbours.mockReturnValue(new Promise((r) => { give = r; }));
        fileNoteMock.mockReturnValue(new Promise(() => { /* still filing */ }));
        const { el } = open({}, ON);
        named(el, 'Archive').click();
        give([1, 2, 3].map((i) => ({ path: `3 Reference/Markets/n${i}.md`, score: 0.8 })));
        await later();
        expect(el.textContent).not.toContain('similar notes are here');
    });

    it('focus stays on the same folder when similar notes arrive', async () => {
        let give!: (v: Array<{ path: string; score: number }>) => void;
        neighbours.mockReturnValue(new Promise((r) => { give = r; }));
        const { el } = open({}, ON);
        const first = listNamed(el, 'Suggested folders')!.querySelector('button') as HTMLButtonElement;
        first.focus();
        give([1, 2, 3].map((i) => ({ path: `3 Reference/Markets/n${i}.md`, score: 0.8 })));
        await vi.waitFor(() => expect(el.textContent).toContain('similar notes are here'));
        expect((document.activeElement as HTMLElement).getAttribute('aria-label')).toBe('File in 1 Projects/Scoring');
        expect(document.activeElement).not.toBe(first);
    });
});
