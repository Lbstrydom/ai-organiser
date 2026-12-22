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
vi.mock('../src/services/filing/otherFolders', async (orig) => ({ ...(await orig<object>()), otherFolders: () => ['1 Projects/Scoring', '2 Areas/Partners', 'Work/Clients/Acme'], pluginOwnedFolders: () => [] }));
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
    filingScopes: () => [{ path: '1 Projects', kind: 'projects' }, { path: '3 Reference', kind: 'reference' }],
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
const ON = { noteFiling: true, filingAiSuggest: true, featureFlags: { 'inbox-sweep': true, provider: true }, enableSemanticSearch: true };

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

beforeEach(() => { document.body.replaceChildren(); ask.mockReset(); neighbours.mockReset(); neighbours.mockResolvedValue([]); fileNoteMock.mockReset(); });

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

describe('Suggest a folder on', () => {
    it('offers Ask AI under Where does it go?, with All pressed and one chip per PARA root', () => {
        const { el } = open({ title: 'European datacentre deep research' }, ON);
        const order = Array.from(el.querySelectorAll('h4, button')).map((n) => n.textContent);
        expect(order.indexOf('Suggest a folder')).toBeGreaterThan(order.indexOf('Where does it go?'));
        expect(order.indexOf('Suggest a folder')).toBeLessThan(order.indexOf('Other folder'));
        const chips = ['All', '1 Projects', '3 Reference'].map((l) => named(el, l));
        expect(chips.map((c) => c.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
    });

    it('similar notes add their folder with the count after the rule suggestion', async () => {
        neighbours.mockResolvedValue([1, 2, 3].map((i) => ({ path: `3 Reference/Markets/n${i}.md`, score: 0.8 })));
        const { el } = open({}, ON);
        await vi.waitFor(() => expect(el.textContent).toContain('3 Reference/Markets · 3 similar notes are here'));
        const list = listNamed(el, 'Suggested folders')!;
        expect(Array.from(list.querySelectorAll('button')).map((b) => b.getAttribute('aria-label'))).toEqual(['File in 1 Projects/Scoring', 'File in 3 Reference/Markets']);
    });

    it('asking shows the status, then up to three AI rows in their own list; File here files there', async () => {
        let answer!: (v: unknown) => void;
        ask.mockReturnValue(new Promise((r) => { answer = r; }));
        fileNoteMock.mockResolvedValue({ ok: false, error: 'filing-name-taken' });
        const { el } = open({ title: 'European datacentre deep research' }, ON);
        named(el, 'Suggest a folder').click();
        expect(named(el, 'Suggest a folder').disabled).toBe(true);
        expect(el.textContent).toContain('Looking at your folders…');
        answer({ ok: true, value: { picks: [{ folder: '3 Reference/Markets', why: 'Prices and sites' }, { folder: '2 Areas/Partners', why: '' }, { folder: '1 Projects/Scoring', why: 'x' }], newFolder: null } });
        await vi.waitFor(() => expect(listNamed(el, 'Suggested by AI')).toBeDefined());
        const list = listNamed(el, 'Suggested by AI')!;
        expect(list.querySelectorAll('button')).toHaveLength(3);
        expect(list.textContent).toContain('3 Reference/Markets · AI: Prices and sites');
        expect(el.textContent).not.toContain('Looking at your folders…');
        (list.querySelector('button') as HTMLButtonElement).click();
        await vi.waitFor(() => expect(fileNoteMock).toHaveBeenCalled());
        expect(fileNoteMock.mock.calls[0][1]).toEqual({ path: '0 Inbox/Scoring workshop.md', to: { type: 'move', folder: '3 Reference/Markets' } });
    });

    it('a mixed result: three suggested folders and three AI picks, each list its own three', async () => {
        neighbours.mockResolvedValue([...[1, 2, 3].map((i) => ({ path: `3 Reference/Markets/n${i}.md`, score: 0.8 }))]);
        ask.mockResolvedValue({ ok: true, value: { picks: ['3 Reference/Markets', '2 Areas/Partners', '1 Projects/Scoring'].map((folder) => ({ folder, why: 'r' })), newFolder: null } });
        const { el } = open({ projectFolder: '2 Areas/Partners' }, ON);
        await vi.waitFor(() => expect(listNamed(el, 'Suggested folders')!.querySelectorAll('button')).toHaveLength(3));
        named(el, 'Suggest a folder').click();
        await vi.waitFor(() => expect(listNamed(el, 'Suggested by AI')!.querySelectorAll('button')).toHaveLength(3));
    });

    it('a new folder is its own row with Create and file here', async () => {
        ask.mockResolvedValue({ ok: true, value: { picks: [], newFolder: { path: '3 Reference/Markets/Europe', typed: '3 Reference/Markets/Europe', why: 'A new region' } } });
        const { el } = open({ title: 'x' }, ON);
        named(el, 'Suggest a folder').click();
        await vi.waitFor(() => expect(el.textContent).toContain('New folder: 3 Reference/Markets/Europe'));
        expect(buttons(el).find((b) => b.getAttribute('aria-label') === 'Create 3 Reference/Markets/Europe and file here')).toBeDefined();
    });

    it('nothing fits, or a failure: says so, and the button comes back', async () => {
        ask.mockResolvedValue({ ok: true, value: { picks: [], newFolder: null } });
        const { el } = open({ title: 'x' }, ON);
        named(el, 'Suggest a folder').click();
        await vi.waitFor(() => expect(el.textContent).toContain('No folder fits.'));
        ask.mockResolvedValue({ ok: false, error: 'filing-ai-kept-out' });
        named(el, 'Suggest a folder').click();
        await vi.waitFor(() => expect(el.textContent).toContain('keep-out rules'));
        expect(named(el, 'Suggest a folder').disabled).toBe(false);
    });

    it('changing the scope mid-request ends it: the button is back, a new request can start, the old answer changes nothing', async () => {
        const answers: Array<(v: unknown) => void> = [];
        ask.mockImplementation(() => new Promise((r) => { answers.push(r); }));
        const { el } = open({ title: 'x' }, ON);
        named(el, 'Suggest a folder').click();
        const signal = (ask.mock.calls[0][1] as { signal: AbortSignal }).signal;
        named(el, '3 Reference').click();
        expect(signal.aborted).toBe(true);
        expect(named(el, 'Suggest a folder').disabled).toBe(false);
        expect(el.textContent).not.toContain('Looking at your folders…');
        expect(named(el, '3 Reference').getAttribute('aria-pressed')).toBe('true');
        named(el, 'Suggest a folder').click();
        expect((ask.mock.calls[1][1] as { scope: string }).scope).toBe('3 Reference');
        answers[0]({ ok: true, value: { picks: [{ folder: '2 Areas/Partners', why: 'old' }], newFolder: null } });
        await later();
        expect(listNamed(el, 'Suggested by AI')).toBeUndefined();
        answers[1]({ ok: true, value: { picks: [{ folder: '3 Reference/Markets', why: 'new' }], newFolder: null } });
        await vi.waitFor(() => expect(listNamed(el, 'Suggested by AI')!.textContent).toContain('new'));
    });

    it('an answer after the window closed is dropped, and closing aborts the request', async () => {
        let answer!: (v: unknown) => void;
        ask.mockReturnValue(new Promise((r) => { answer = r; }));
        const { el, modal } = open({ title: 'x' }, ON);
        named(el, 'Suggest a folder').click();
        const signal = (ask.mock.calls[0][1] as { signal: AbortSignal }).signal;
        modal.close();
        expect(signal.aborted).toBe(true);
        answer({ ok: true, value: { picks: [{ folder: '2 Areas/Partners', why: 'late' }], newFolder: null } });
        await later();
        expect(el.textContent).not.toContain('late');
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

describe('Suggest a folder at the level the person is at', () => {
    const select = (el: HTMLElement): HTMLSelectElement | null => el.querySelector('select[aria-label="Look inside"]');
    const choose = (s: HTMLSelectElement, value: string): void => { s.value = value; s.dispatchEvent(new Event('change')); };

    it('at the top there is no level row and no new-folder button', () => {
        const { el } = open({ title: 'European datacentre deep research' }, ON);
        expect(select(el)).toBeNull();
        expect(named(el, 'Suggest a new folder here')).toBeUndefined();
    });

    it('a root shows where you are and the folders inside; going deeper keeps the root chip pressed and the way back', () => {
        const { el } = open({ title: 'European datacentre deep research' }, ON);
        named(el, '3 Reference').click();
        expect(el.querySelector('[aria-current="true"]')?.textContent).toBe('3 Reference');
        expect(Array.from(select(el)!.options).map((o) => o.value)).toEqual(['', '3 Reference/Markets']);
        choose(select(el)!, '3 Reference/Markets');
        expect(el.querySelector('[aria-current="true"]')?.textContent).toBe('Markets');
        expect(named(el, '3 Reference').getAttribute('aria-pressed')).toBe('true');
        expect(Array.from(select(el)!.options).map((o) => o.value)).toEqual(['', '3 Reference/Markets/Energy']);
        const crumbs = buttons(el).filter((b) => b.textContent === '3 Reference');
        crumbs[crumbs.length - 1].click();
        expect(el.querySelector('[aria-current="true"]')?.textContent).toBe('3 Reference');
    });

    it('Suggest a folder asks within the level; Suggest a new folder here asks for one new folder there', async () => {
        ask.mockResolvedValue({ ok: true, value: { picks: [], newFolder: { path: '3 Reference/Markets/Datacentres', typed: '3 Reference/Markets/Datacentres', why: 'Sites and power' } } });
        const { el } = open({ title: 'European datacentre deep research' }, ON);
        named(el, '3 Reference').click();
        choose(select(el)!, '3 Reference/Markets');
        named(el, 'Suggest a folder').click();
        await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
        expect(ask.mock.calls[0][1]).toMatchObject({ scope: '3 Reference/Markets', kind: 'pick' });
        await vi.waitFor(() => expect(named(el, 'Suggest a new folder here').disabled).toBe(false));
        named(el, 'Suggest a new folder here').click();
        expect(named(el, 'Suggest a folder').disabled).toBe(true);
        await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
        expect(ask.mock.calls[1][1]).toMatchObject({ scope: '3 Reference/Markets', kind: 'new' });
        await vi.waitFor(() => expect(el.textContent).toContain('New folder: 3 Reference/Markets/Datacentres'));
    });

    it('a new-folder answer that names a folder already there offers that folder; none says so', async () => {
        ask.mockResolvedValueOnce({ ok: true, value: { picks: [{ folder: '3 Reference/Markets/Energy', why: 'Power prices', how: 'exists' }], newFolder: null } });
        const { el } = open({ title: 'European datacentre deep research' }, ON);
        named(el, '3 Reference').click();
        choose(select(el)!, '3 Reference/Markets');
        named(el, 'Suggest a new folder here').click();
        await vi.waitFor(() => expect(el.textContent).toContain('3 Reference/Markets/Energy · Already exists: Power prices'));
        ask.mockResolvedValueOnce({ ok: true, value: { picks: [], newFolder: null } });
        named(el, 'Suggest a new folder here').click();
        await vi.waitFor(() => expect(el.textContent).toContain('No new folder needed here.'));
    });

    it('a folder of the same name elsewhere comes after the new folder, with its whole path, never as "Already exists"', async () => {
        ask.mockResolvedValueOnce({ ok: true, value: { picks: [], newFolder: { path: '3 Reference/Markets/Bridge', typed: '3 Reference/Markets/Bridge', why: 'Bridge costs' }, elsewhere: { folder: '1 Projects/Bridge', project: true } } });
        const { el } = open({ title: 'European datacentre deep research' }, ON);
        named(el, '3 Reference').click();
        choose(select(el)!, '3 Reference/Markets');
        named(el, 'Suggest a new folder here').click();
        await vi.waitFor(() => expect(el.textContent).toContain('Or the project of the same name: 1 Projects/Bridge'));
        const text = el.textContent ?? '';
        expect(text.indexOf('New folder: 3 Reference/Markets/Bridge')).toBeGreaterThan(-1);
        expect(text.indexOf('New folder: 3 Reference/Markets/Bridge')).toBeLessThan(text.indexOf('Or the project of the same name'));
        expect(text).not.toContain('Already exists');
        ask.mockResolvedValueOnce({ ok: true, value: { picks: [], newFolder: { path: '3 Reference/Markets/Photos', typed: '3 Reference/Markets/Photos', why: 'x' }, elsewhere: { folder: '3 Reference/Photos', project: false } } });
        named(el, 'Suggest a new folder here').click();
        await vi.waitFor(() => expect(el.textContent).toContain('Or the folder of the same name: 3 Reference/Photos'));
    });
});
