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
    return { ...real, Modal: DomModal, prepareFuzzySearch: () => () => ({ score: 0, matches: [] }) };
});

import { en } from '../src/i18n/en';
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
