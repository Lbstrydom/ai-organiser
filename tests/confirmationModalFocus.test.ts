/**
 * @vitest-environment happy-dom
 */
/** Which button has the keyboard: Enter presses it, so a question about removing something puts it on the answer that keeps. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmationModal } from '../src/ui/modals/ConfirmationModal';
import { installObsidianDomShims } from './helpers/obsidianDom';

vi.mock('obsidian', () => ({
    Modal: class { containerEl = document.createElement('div'); contentEl = document.createElement('div'); close(): void {} },
    ButtonComponent: class {
        buttonEl = document.createElement('button');
        constructor(parent: HTMLElement) { parent.appendChild(this.buttonEl); }
        setButtonText(text: string): this { this.buttonEl.textContent = text; return this; }
        setCta(): this { return this; }
        onClick(run: () => void): this { this.buttonEl.addEventListener('click', run); return this; }
    },
}));

beforeEach(() => { installObsidianDomShims(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

/** Obsidian gives the first button the focus when it opens a window */
function opened(focusConfirm: boolean): string {
    const modal = new ConfirmationModal({} as never, 'Title', 'Body', () => {}, undefined, { confirm: 'Keep it', cancel: 'Bin it', focusConfirm });
    document.body.appendChild(modal.contentEl);
    modal.contentEl.querySelector('button')!.focus();
    modal.onOpen();
    vi.runAllTimers();
    return document.activeElement?.textContent ?? '';
}

describe('the focused button of a question', () => {
    it('is the confirm button when asked for', () => { expect(opened(true)).toBe('Keep it'); });
    it('is left alone otherwise', () => { expect(opened(false)).toBe('Bin it'); });
});
