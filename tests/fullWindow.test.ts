// @vitest-environment happy-dom
/** The full window as it is drawn: focus, pages, keys, stars, search and what happens when something fails. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        containerEl = document.createElement('div');
        constructor(public app: unknown) {}
        open(): void { document.body.append(this.containerEl); this.containerEl.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { this.onClose(); this.containerEl.remove(); }
        onOpen(): void { /* the picker's own */ }
        onClose(): void { /* the picker's own */ }
    }
    return { ...real, Modal: DomModal, prepareFuzzySearch: () => () => null };
});

vi.mock('../src/utils/noticeUtils', async (orig) => ({ ...await orig<typeof import('../src/utils/noticeUtils')>(), openSettingsSection: vi.fn(), openSettingsPage: vi.fn() }));
const saves = vi.hoisted(() => ({ fail: false, written: [] as string[][] }));
vi.mock('../src/core/pluginDataStore', async (orig) => ({
    ...await orig<typeof import('../src/core/pluginDataStore')>(),
    saveSettingsData: async (_p: unknown, s: { pickerPinnedCommandIds: string[] }) => { if (saves.fail) throw new Error('disk full'); saves.written.push([...s.pickerPinnedCommandIds]); },
}));

import { en } from '../src/i18n/en';
import { openSettingsPage, openSettingsSection } from '../src/utils/noticeUtils';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { CommandPickerModal, type WindowOptions } from '../src/ui/modals/CommandPickerModal';
import { buildWindow, type WindowInput } from '../src/ui/fullWindow/windowModel';
import { NAV_PAGES } from '../src/ui/fullWindow/pages';
import { about } from './helpers/windowFixtures';
import { readFileSync } from 'node:fs';
import { Platform } from 'obsidian';
import { installObsidianDomShims } from './helpers/obsidianDom';

function openWith(over: Partial<WindowInput> = {}, options: WindowOptions = {}, settings: Record<string, unknown> = {}) {
    const run = vi.fn();
    const own = { ...DEFAULT_SETTINGS, featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'audio-narration': true }, ...settings };
    const plugin = { t: en, settings: own, vectorStore: null, app: { workspace: { getActiveFile: () => null, activeEditor: null }, vault: { getMarkdownFiles: () => [] } } };
    const modal = new CommandPickerModal(plugin.app as never, plugin as never, buildWindow({ t: en, execute: run, settings: own, ...over }), options);
    modal.open();
    return { modal, run, settings: own };
}
const openPicker = (): CommandPickerModal => openWith().modal;
const input = (): HTMLInputElement => document.querySelector<HTMLInputElement>('input.prompt-input')!;

beforeEach(() => {
    installObsidianDomShims();
    (HTMLElement.prototype as unknown as { appendText(t: string): void }).appendText = function (this: HTMLElement, t: string) { this.append(t); };
    vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); saves.fail = false; saves.written.length = 0; Platform.isPhone = false; });

describe('command picker focus', () => {
    it('the search box comes before the close button, so it is the first thing Tab reaches', () => {
        openPicker();
        const first = document.querySelector<HTMLElement>('input, button');
        expect(first).toBe(input());
    });

    it('takes the focus back when Obsidian moves it to the close button after opening', () => {
        openPicker();
        document.querySelector<HTMLElement>('.ai-organiser-command-picker-close')!.focus();
        vi.runAllTimers();
        expect(document.activeElement).toBe(input());
    });

    it('takes the focus back when it fell to the page body', () => {
        openPicker();
        (document.activeElement as HTMLElement | null)?.blur();
        vi.runAllTimers();
        expect(document.activeElement).toBe(input());
    });

    it('leaves the focus where the person put it', () => {
        openPicker();
        const elsewhere = document.body.appendChild(document.createElement('button'));
        elsewhere.focus();
        vi.runAllTimers();
        expect(document.activeElement).toBe(elsewhere);
    });

    it('does not touch the focus after the window is closed', () => {
        const modal = openPicker();
        modal.close();
        const elsewhere = document.body.appendChild(document.createElement('button'));
        elsewhere.focus();
        vi.runAllTimers();
        expect(document.activeElement).toBe(elsewhere);
    });
});

describe('command picker on a phone or tablet', () => {
    const was = Platform.isMobile;
    beforeEach(() => { Platform.isMobile = true; });
    afterEach(() => { Platform.isMobile = was; });
    const list = (): HTMLElement => document.querySelector<HTMLElement>('#picker-grid')!;

    it('opens on the list, so no keyboard comes, also when Obsidian moves the focus to the search box', () => {
        const editor = document.body.appendChild(document.createElement('textarea'));
        editor.focus();
        openPicker();
        expect(document.activeElement).toBe(list());
        input().focus();
        vi.runAllTimers();
        expect(document.activeElement).toBe(list());
    });

    it('a tap in the search box keeps the focus there, also while the list is drawn again', () => {
        openPicker();
        vi.runAllTimers();
        input().focus();
        input().value = 'note';
        input().dispatchEvent(new Event('input', { bubbles: true }));
        vi.runAllTimers();
        expect(document.activeElement).toBe(input());
    });

    it('with a keyboard attached the arrows move on the list, and a letter goes to the search box', () => {
        openPicker();
        vi.runAllTimers();
        const first = list().getAttribute('aria-activedescendant');
        list().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        expect(list().getAttribute('aria-activedescendant')).not.toBe(first);
        expect(document.activeElement).toBe(list());
        list().dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
        expect(document.activeElement).toBe(input());
    });
});

describe('command picker layout', () => {
    // Obsidian lays a .prompt out as a sheet with its search box at the bottom: inside our window it ended under the keyboard, and the browser scrolled the menu out of it
    it('uses none of the layout classes of a .prompt', () => {
        openPicker();
        expect(document.querySelectorAll('.prompt, .prompt-input-container, .prompt-results')).toHaveLength(0);
    });

    it('the box cannot be scrolled, and what is placed inside a row belongs to the list', () => {
        const css = readFileSync('styles.css', 'utf8');
        const rule = (name: string): string => new RegExp(`^\\.${name} \\{([^}]*)\\}`, 'm').exec(css)?.[1] ?? '';
        expect(rule('ai-organiser-command-picker-box')).toMatch(/overflow: clip/);
        expect(rule('ai-organiser-command-picker-list')).toMatch(/position: relative/);
        expect(css).toMatch(/\.is-mobile \.ai-organiser-command-picker-container \{[^}]*--keyboard-height/);
    });
});

describe('what is typed in the search box', () => {
    const type = (text: string): void => { input().value = text; input().dispatchEvent(new Event('input', { bubbles: true })); vi.runAllTimers(); };
    const list = (): HTMLElement => document.querySelector<HTMLElement>('#picker-grid')!;
    const parts = (): Array<string | undefined> => Array.from(list().querySelectorAll<HTMLElement>('[role="rowgroup"]')).map((g) => g.querySelector('.ai-organiser-picker-part-title')?.textContent ?? undefined);
    const chosen = (): HTMLElement | null => list().querySelector<HTMLElement>('.is-selected');
    const cp = en.modals.commandPicker;

    const rowIn = (part: string, text: string): HTMLElement => Array.from(list().querySelectorAll<HTMLElement>('[role="rowgroup"]')).filter((g) => g.querySelector('.ai-organiser-picker-part-title')?.textContent === part)
        .flatMap((g) => Array.from(g.querySelectorAll<HTMLElement>('.ai-organiser-command-picker-item'))).find((r) => r.textContent?.includes(text))!;

    it('shows what works without a heading, then what is not ready, what is turned off and the settings', () => {
        const activated = vi.fn();
        const { run } = openWith({ isEnabled: (f) => f !== 'newsletter', onActivate: activated });
        type('audio');
        expect(parts()).toEqual([undefined, cp.partNotReady, cp.partOff, cp.categorySettings]);
        rowIn(cp.partOff, en.commands.newsletterAudio).click();
        expect(activated).toHaveBeenCalledWith('newsletter-audio');
        expect(run).not.toHaveBeenCalled();
    });

    it('a settings row opens that part of the settings', () => {
        const opened = vi.mocked(openSettingsSection);
        openPicker();
        type('api key');
        rowIn(cp.categorySettings, en.settings.llm.title).click();
        expect(opened).toHaveBeenCalledWith(expect.anything(), 'ai-provider');
    });

    it('the arrows go from row to row past the headings, down to the last one', () => {
        openPicker();
        type('note');
        const rows = list().querySelectorAll('.ai-organiser-command-picker-item');
        expect(parts().length).toBeGreaterThan(0);
        for (let i = 1; i < rows.length; i++) input().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        expect(chosen()).toBe(rows[rows.length - 1]);
        expect(list().querySelectorAll('.is-selected')).toHaveLength(1);
    });

    it('says that nothing was found, with the words as typed', () => {
        openPicker();
        type('zz$&zz');
        expect(list().textContent).toBe(cp.noMatch.replace('{query}', () => 'zz$&zz'));
    });

    it('a cleared box, or only spaces, shows the window as it was', () => {
        openPicker();
        const before = list().textContent;
        type('note');
        type('   ');
        expect(list().textContent).toBe(before);
    });

    it('an AI that cannot do it: the row says so under "Not ready yet", also the one for the open note, and a click opens what is missing', () => {
        const opened = vi.fn(), ran = vi.fn();
        const need = (id: string): string | null => (id === 'smart-summarize' ? 'Needs a key of a company that reads PDF files.' : null);
        openWith({ context: about([{ id: 'smart-summarize', title: 'Summarize this PDF', icon: 'x', run: ran }]), aiNeed: need, onAiNeed: opened });
        type('summarize this');
        expect(parts()[0]).toBe(cp.partNotReady);
        const row = list().querySelector<HTMLElement>('.ai-organiser-command-picker-item')!;
        expect(row.textContent).toContain('Needs a key');
        row.click();
        expect(opened).toHaveBeenCalledWith('smart-summarize');
        expect(ran).not.toHaveBeenCalled();
    });

    it('one row for the open note and the action itself, and it runs on the note', () => {
        const ran = vi.fn();
        const { run } = openWith({ context: about([{ id: 'chat-with-ai', title: 'Ask about this note', icon: 'x', run: ran }]) });
        type(en.commands.chatWithAI);
        const rows = Array.from(list().querySelectorAll<HTMLElement>('.ai-organiser-command-picker-item')).filter((r) => /Ask about this note|^Ask AI$/.test(r.querySelector('.ai-organiser-command-picker-name')?.textContent ?? ''));
        expect(rows.map((r) => r.querySelector('.ai-organiser-command-picker-name')?.textContent)).toEqual(['Ask about this note']);
        rows[0].click();
        expect(ran).toHaveBeenCalledOnce();
        expect(run).not.toHaveBeenCalled();
    });

    it('a row drawn under a resting mouse is not chosen, a move chooses it', () => {
        openPicker();
        type('note');
        const rows = list().querySelectorAll<HTMLElement>('.ai-organiser-command-picker-item');
        rows[1].dispatchEvent(new MouseEvent('mouseenter'));
        expect(chosen()).toBe(rows[0]);
        rows[1].dispatchEvent(new MouseEvent('mousemove'));
        expect(chosen()).toBe(rows[1]);
    });
});

describe('the pages', () => {
    const list = (): HTMLElement => document.querySelector<HTMLElement>('#picker-grid')!;
    const rows = (): HTMLElement[] => Array.from(list().querySelectorAll<HTMLElement>('.ai-organiser-command-picker-item'));
    const names = (): string[] => rows().map((r) => r.querySelector('.ai-organiser-command-picker-name')!.textContent!);
    const heads = (): string[] => Array.from(list().querySelectorAll('.ai-organiser-picker-part-title')).map((h) => h.textContent!);
    const row = (name: string): HTMLElement => rows()[names().indexOf(name)];
    const star = (name: string): HTMLElement => row(name).querySelector<HTMLElement>('.ai-organiser-command-picker-star')!;
    const nav = (): HTMLButtonElement[] => Array.from(document.querySelectorAll<HTMLButtonElement>('nav button'));
    const at = (): string | null => input().getAttribute('aria-activedescendant');
    const activeName = (): string => { const el = document.getElementById(at()!)!; return el.getAttribute('aria-label') ?? el.querySelector('.ai-organiser-command-picker-name')!.textContent!; };
    const key = (k: string, more: KeyboardEventInit = {}): void => { input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more })); };
    const w = en.pluginMenu.window;
    const places = en.settingsPages.pages;
    const note = about([{ id: 'smart-summarize', title: 'Summarize this note', icon: 'x', run: vi.fn() }, { id: 'export-note', title: 'Export this note', icon: 'x', run: vi.fn(), rest: true }], { label: 'Garden plan' });
    const settle = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0); };

    it('a computer has the places beside the list, and opens on this note', () => {
        openWith({ context: note });
        expect(nav().map((b) => b.textContent)).toEqual([en.pluginMenu.forThis.note, w.favourites, places.notes.name, places.meetings.name, places.tasks.name, places.files.name, places.ask.name, places.reading.name, places.making.name, places['ai-apps'].name, w.moreYouCanDo, en.modals.commandPicker.categorySettings]);
        expect(nav()[0].getAttribute('aria-current')).toBe('page');
        expect(names()).toEqual(['Summarize this note', 'Export this note']);
        expect(heads()).toEqual(['For "Garden plan"', places.making.name]);
    });
    it('with nothing open it is on the favourites, and the page of this note says what to do', () => {
        openWith();
        expect(nav().find((b) => b.getAttribute('aria-current'))!.textContent).toBe(w.favourites);
        nav()[0].click();
        expect(list().textContent).toContain(w.openFirst);
    });
    it('a place is chosen with a click, or with Alt and the arrows from the search field, and is told once', () => {
        openWith();
        nav()[2].click();
        expect(names()).toContain(en.commands.improveNote);
        expect(document.querySelector('[role="status"]')!.textContent).toBe(`${places.notes.name}, ${rows().length} rows`);
        key('ArrowDown', { altKey: true });
        expect(nav().find((b) => b.getAttribute('aria-current'))!.textContent).toBe(places.meetings.name);
        for (let i = 0; i < NAV_PAGES.length; i++) key('ArrowUp', { altKey: true });
        expect(nav().find((b) => b.getAttribute('aria-current'))!.textContent).toBe(places.meetings.name);
    });
    it('a row with a choice opens its page, whose first way is the active one; Back returns to the row', () => {
        const { run } = openWith({}, { page: 'place:notes' });
        row('Tags').click();
        expect(names()).toEqual([w.back, 'Tag notes', 'Remove tags']);
        expect(activeName()).toBe('Tag notes');
        expect(nav().find((b) => b.getAttribute('aria-current'))!.textContent).toBe(places.notes.name);
        row(w.back).click();
        expect(activeName()).toBe('Tags');
        row('Tags').click();
        row('Tag notes').querySelector<HTMLElement>('.ai-organiser-command-picker-cell')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        // It needs an open note, and none is open: it says so and runs nothing
        expect(run).not.toHaveBeenCalled();
    });
    it('a phone has one page with all of it, each place behind a row, also when it is on its side', () => {
        Platform.isPhone = true;
        openWith({ context: note });
        expect(nav()).toHaveLength(0);
        expect(names()).toEqual(['Summarize this note', `${w.everythingElse} (1)`, en.commands.recordAudio, en.commands.askAllNotes, ...NAV_PAGES.slice(2, 10).map(({ page }) => places[page.slice(6) as 'notes'].name), w.moreYouCanDo, en.modals.commandPicker.categorySettings]);
        row(`${w.everythingElse} (1)`).click();
        expect(names()).toEqual([w.back, 'Export this note']);
        row(w.back).click();
        row(en.modals.commandPicker.categorySettings).click();
        expect(vi.mocked(openSettingsPage)).toHaveBeenCalledWith(expect.anything(), null);
        expect(document.querySelector('#picker-grid')).toBeNull();
    });
    it('made narrow and wide again it keeps the page', () => {
        const wide = window.innerWidth;
        const resize = (px: number): void => { Object.defineProperty(window, 'innerWidth', { value: px, configurable: true }); window.dispatchEvent(new Event('resize')); };
        openWith({}, { page: 'place:notes' });
        resize(400);
        expect(names()[0]).toBe(w.back);
        expect(names()).toContain(en.commands.improveNote);
        row(w.back).click();
        expect(names()).toContain(places.notes.name);
        resize(wide);
        expect(nav().find((b) => b.getAttribute('aria-current'))!.textContent).toBe(w.favourites);
    });
    it('the keys: down to the next name, right to its star only from the end of the text, left back, Enter sets it', async () => {
        const { settings } = openWith({}, { page: 'place:notes' });
        key('ArrowDown'); // from the first of the place
        const name = activeName();
        input().value = 'a'; input().setSelectionRange(0, 0);
        key('ArrowRight');
        expect(activeName()).toBe(name);
        input().value = '';
        key('ArrowRight');
        expect(activeName()).toBe(w.star.replace('{name}', name));
        expect(document.getElementById(at()!)!.getAttribute('aria-pressed')).toBe('false');
        key('Enter');
        await settle();
        expect(settings.pickerPinnedCommandIds).toHaveLength(1);
        expect(saves.written).toEqual([settings.pickerPinnedCommandIds]);
        expect(activeName()).toBe(w.star.replace('{name}', name));
        expect(document.getElementById(at()!)!.getAttribute('aria-pressed')).toBe('true');
        key('ArrowLeft');
        expect(activeName()).toBe(name);
        key('ArrowRight'); key('ArrowDown');
        expect(activeName()).not.toContain('Favourite');
    });
    it('Enter while a word is still being written chooses nothing', () => {
        const { modal } = openWith({}, { page: 'place:notes' });
        const close = vi.spyOn(modal, 'close');
        key('Enter', { isComposing: true });
        expect(close).not.toHaveBeenCalled();
    });
    it('a star that cannot be saved goes back, and the ones set after it stay', async () => {
        const { settings } = openWith({}, { page: 'place:notes' }, { pickerPinnedCommandIds: ['smart-summarize', 'enhance-note', 'quick-peek'] });
        saves.fail = true;
        star(en.commands.improveNote).click();
        star(en.commands.translate).click();
        expect(settings.pickerPinnedCommandIds).toEqual(['smart-summarize', 'quick-peek', 'smart-translate']);
        await settle();
        expect(settings.pickerPinnedCommandIds).toEqual(['smart-summarize', 'enhance-note', 'quick-peek']);
        expect(star(en.commands.improveNote).getAttribute('aria-pressed')).toBe('true');
        saves.fail = false;
        star(en.commands.improveNote).click();
        await settle();
        expect(settings.pickerPinnedCommandIds).toEqual(['smart-summarize', 'quick-peek']);
    });
    it('a favourite taken off its own page makes the next one active', () => {
        openWith({}, { page: 'favourites' }, { pickerPinnedCommandIds: ['smart-summarize', 'enhance-note', 'quick-peek'] });
        star(en.commands.improveNote).click();
        expect(names()).toEqual([w.back, en.commands.summarize, en.commands.quickPeek].slice(1));
        expect(activeName()).toContain(en.commands.quickPeek);
    });
    it('a click on a star never runs its row', () => {
        const { run } = openWith({}, { page: 'place:meetings' });
        star(en.commands.recordAudio).click();
        expect(run).not.toHaveBeenCalled();
        expect(document.querySelector('#picker-grid')).not.toBeNull();
        row(en.commands.recordAudio).click();
        expect(run).toHaveBeenCalledWith('ai-organiser:record-audio');
        expect(document.querySelector('#picker-grid')).toBeNull();
    });
    it('what waits: a button with the number, only above zero, which closes this window first', () => {
        const open = vi.fn(() => expect(document.querySelector('#picker-grid')).toBeNull());
        openWith({}, { waiting: { count: 5, open } });
        const button = document.querySelector<HTMLButtonElement>('.ai-organiser-command-picker-waiting')!;
        expect([button.textContent, button.getAttribute('aria-label')]).toEqual(['5 waiting', "What's waiting for me (5)"]);
        button.click();
        expect(open).toHaveBeenCalledOnce();
        openWith({}, { waiting: { count: 0, open } });
        expect(document.querySelector('.ai-organiser-command-picker-waiting')).toBeNull();
    });
    it('a page that cannot be shown says so, with Try again as the active row and a way out', () => {
        let broken = true;
        const jobs = [{ id: 'j', title: 'A job', desc: 'd', icon: 'x' }];
        const { modal } = openWith({ jobs });
        const model = (modal as unknown as { model: { jobs: unknown } }).model;
        const real = model.jobs;
        Object.defineProperty(model, 'jobs', { get: () => { if (broken) throw new Error('x'); return real; } });
        (modal as unknown as { goTo(p: string): void }).goTo('jobs');
        expect(list().textContent).toContain(w.failed);
        expect(names()).toEqual([w.tryAgain, w.backTo.replace('{page}', w.favourites)]);
        expect(activeName()).toBe(w.tryAgain);
        expect(document.querySelector('[role="status"]')!.textContent).toBe(w.failed);
        row(w.backTo.replace('{page}', w.favourites)).click();
        expect(heads()).toEqual([w.toStartWith]);
        (modal as unknown as { goTo(p: string): void }).goTo('jobs');
        broken = false;
        key('Enter');
        expect(names()).toEqual([w.back, 'A job']);
    });
    it('is a grid whose rows have a name and a star, and the search field drives it', () => {
        openWith({}, { page: 'place:notes' });
        expect(input().getAttribute('aria-controls')).toBe(list().id);
        expect([input().getAttribute('role'), input().getAttribute('aria-haspopup'), list().getAttribute('role')]).toEqual(['combobox', 'grid', 'grid']);
        for (const r of rows()) {
            const cells = Array.from(r.querySelectorAll('[role="gridcell"]'));
            expect(r.getAttribute('role')).toBe('row');
            expect(cells.length === 2 || cells[0].getAttribute('aria-colspan') === '2', r.textContent!).toBe(true);
        }
        expect(new Set(rows().map((r) => r.querySelector('[role="gridcell"]')!.id)).size).toBe(rows().length);
    });
});

describe('after the last review', () => {
    const rowEl = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-row="${id}"]`)!;
    const starOf = (id: string): HTMLElement => rowEl(id).querySelector<HTMLElement>('.ai-organiser-command-picker-star')!;
    it('a page of choices says of what, and a star there has the whole name of its action', () => {
        openWith({}, { page: 'place:notes' });
        rowEl('page:entry:keep-for-later').click();
        expect(document.querySelector('.ai-organiser-picker-part-title')!.textContent).toBe(en.pluginMenu.entries['keep-for-later']);
        expect(starOf('quick-add-url-pending').getAttribute('aria-label')).toContain(en.commands.quickAddUrlPending);
    });
    it('the first star of all leaves the same row active, although its part has another name now', async () => {
        Platform.isPhone = true;
        openWith();
        const cell = rowEl('record-audio').querySelector<HTMLElement>('.ai-organiser-command-picker-star-cell')!;
        cell.click();
        await vi.runAllTimersAsync();
        expect(document.getElementById(input().getAttribute('aria-activedescendant')!)!.closest('[data-row]')!.getAttribute('data-row')).toBe('record-audio');
    });
    it('a row that is missing something does what it says, not what its AI needs', () => {
        const ran = vi.fn(), need = vi.fn();
        openWith({ aiNeed: () => 'An AI', onAiNeed: need, context: { kind: 'note', label: 'a.md', items: [{ id: 'enhance-note', title: 'Turn on X', icon: 'power', run: ran, missing: 'off' } as never] } });
        rowEl('context:enhance-note').click();
        expect(ran).toHaveBeenCalledOnce();
        expect(need).not.toHaveBeenCalled();
    });
    it('a favourite whose own setting is off keeps its row and star, says so and does not run', () => {
        const { run } = openWith({}, { page: 'favourites' }, { pickerPinnedCommandIds: ['update-meeting-note'] });
        const chip = rowEl('update-meeting-note').querySelector('.ai-organiser-command-picker-requires')!;
        expect(chip.textContent).toContain(en.modals.commandPicker.chipHidden);
        expect(starOf('update-meeting-note').getAttribute('aria-pressed')).toBe('true');
        rowEl('update-meeting-note').click();
        expect(run).not.toHaveBeenCalled();
    });
    it('a feature turned on behind the window: the action is checked like any other before it runs', () => {
        let on = false;
        const { run } = openWith({ isEnabled: () => on }, { page: 'place:making' });
        on = true;
        rowEl('export-note').click();
        expect(run).not.toHaveBeenCalled();
    });
});
