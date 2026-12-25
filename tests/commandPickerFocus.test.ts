// @vitest-environment happy-dom
/** The picker takes typing as soon as it opens: Obsidian moves the focus after onOpen, so the input takes it back. */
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

vi.mock('../src/utils/noticeUtils', async (orig) => ({ ...await orig<typeof import('../src/utils/noticeUtils')>(), openSettingsSection: vi.fn() }));

import { en } from '../src/i18n/en';
import { openSettingsSection } from '../src/utils/noticeUtils';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { CommandPickerModal, buildCommandCategories } from '../src/ui/modals/CommandPickerModal';
import { readFileSync } from 'node:fs';
import { Platform } from 'obsidian';
import { installObsidianDomShims } from './helpers/obsidianDom';

function openPicker(): CommandPickerModal {
    const plugin = { t: en, settings: { ...DEFAULT_SETTINGS }, vectorStore: null, app: { workspace: { getActiveFile: () => null, activeEditor: null }, vault: { getMarkdownFiles: () => [] } } };
    const modal = new CommandPickerModal(plugin.app as never, plugin as never, en, buildCommandCategories(en, vi.fn()));
    modal.open();
    return modal;
}
const input = (): HTMLInputElement => document.querySelector<HTMLInputElement>('input.prompt-input')!;

beforeEach(() => {
    installObsidianDomShims();
    (HTMLElement.prototype as unknown as { appendText(t: string): void }).appendText = function (this: HTMLElement, t: string) { this.append(t); };
    vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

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
    const list = (): HTMLElement => document.querySelector<HTMLElement>('#picker-listbox')!;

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
    const list = (): HTMLElement => document.querySelector<HTMLElement>('#picker-listbox')!;
    const parts = (): Array<string | undefined> => Array.from(list().querySelectorAll<HTMLElement>('[role="group"]')).map((g) => g.querySelector('.ai-organiser-picker-part-title')?.textContent ?? undefined);
    const chosen = (): HTMLElement | null => list().querySelector<HTMLElement>('.is-selected');
    const cp = en.modals.commandPicker;

    const rowIn = (part: string, text: string): HTMLElement => Array.from(list().querySelectorAll<HTMLElement>('[role="group"]')).filter((g) => g.querySelector('.ai-organiser-picker-part-title')?.textContent === part)
        .flatMap((g) => Array.from(g.querySelectorAll<HTMLElement>('.ai-organiser-command-picker-item'))).find((r) => r.textContent?.includes(text))!;

    it('shows what works without a heading, then what is not ready, what is turned off and the settings', () => {
        const activated = vi.fn();
        const run = openWith({ isEnabled: (f) => f !== 'newsletter', onActivate: activated });
        type('audio');
        expect(list().firstElementChild?.classList.contains('ai-organiser-command-picker-item')).toBe(true);
        expect(parts()).toEqual([cp.partNotReady, cp.partOff, cp.categorySettings]);
        rowIn(cp.partOff, en.commands.newsletterAudio).click();
        expect(activated).toHaveBeenCalledWith('newsletter-audio');
        expect(run).not.toHaveBeenCalled();
    });

    it('a settings row opens that part of the settings', () => {
        const opened = vi.mocked(openSettingsSection);
        openPicker();
        type('api key');
        rowIn(cp.categorySettings, en.settings.llm.title).click();
        expect(opened).toHaveBeenCalledWith(expect.anything(), 'ai-provider', 'ai-provider');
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

    const openWith = (options: Parameters<typeof buildCommandCategories>[3], run = vi.fn()): ReturnType<typeof vi.fn> => {
        const plugin = { t: en, settings: { ...DEFAULT_SETTINGS, featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'audio-narration': true } }, vectorStore: null, app: { workspace: { getActiveFile: () => null, activeEditor: null }, vault: { getMarkdownFiles: () => [] } } };
        new CommandPickerModal(plugin.app as never, plugin as never, en, buildCommandCategories(en, run, [], options)).open();
        return run;
    };

    it('an AI that cannot do it: the row says so under "Not ready yet", also the one for the open note, and a click opens what is missing', () => {
        const opened = vi.fn(), ran = vi.fn();
        const need = (id: string): string | null => (id === 'smart-summarize' ? 'Needs a key of a company that reads PDF files.' : null);
        openWith({ context: { label: 'x', items: [{ id: 'smart-summarize', title: 'Summarize this PDF', icon: 'x', run: ran }] }, aiNeed: need, onAiNeed: opened });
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
        const run = openWith({ context: { label: 'x', items: [{ id: 'chat-with-ai', title: 'Ask about this note', icon: 'x', run: ran }] } });
        type(en.commands.chatWithAI);
        const rows = Array.from(list().querySelectorAll<HTMLElement>('.ai-organiser-command-picker-item')).filter((r) => /Ask about this note|Chat with AI/.test(r.querySelector('.ai-organiser-command-picker-name')?.textContent ?? ''));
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
