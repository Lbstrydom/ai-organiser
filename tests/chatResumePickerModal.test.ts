// @vitest-environment happy-dom
/** The rename control is a real keyboard control and never opens the conversation row beneath it. */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { makeActivatable } from '../src/ui/utils/activatable';

function rig() {
    const row = document.createElement('div');
    const btn = document.createElement('span');
    row.appendChild(btn);
    const rowClick = vi.fn();
    row.addEventListener('click', rowClick);
    const rowKey = vi.fn();
    row.addEventListener('keydown', rowKey);
    const act = vi.fn();
    makeActivatable(btn, act);
    return { btn, act, rowClick, rowKey };
}
const key = (el: HTMLElement, k: string) => {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e;
};

describe('makeActivatable', () => {
    it('is a button in the tab order', () => {
        const { btn } = rig();
        expect(btn.getAttribute('role')).toBe('button');
        expect(btn.tabIndex).toBe(0);
    });
    it('Enter and Space activate once, prevent the default and stay out of the row', () => {
        for (const k of ['Enter', ' ']) {
            const { btn, act, rowKey } = rig();
            const e = key(btn, k);
            expect(act).toHaveBeenCalledTimes(1);
            expect(e.defaultPrevented).toBe(true);
            expect(rowKey).not.toHaveBeenCalled();
        }
    });
    it('another key does nothing', () => {
        const { btn, act } = rig();
        key(btn, 'a');
        expect(act).not.toHaveBeenCalled();
    });
    it('a click activates without opening the row', () => {
        const { btn, act, rowClick } = rig();
        btn.click();
        expect(act).toHaveBeenCalledTimes(1);
        expect(rowClick).not.toHaveBeenCalled();
    });
});

describe('the rename control is wired and reachable', () => {
    it('the modal uses it, and the stylesheet does not remove it from the tab order', () => {
        const src = readFileSync(resolve(__dirname, '..', 'src/ui/modals/ChatResumePickerModal.ts'), 'utf8');
        expect(src).toMatch(/makeActivatable\(renameBtn,/);
        const css = readFileSync(resolve(__dirname, '..', 'styles.css'), 'utf8');
        const rule = /\.ai-organiser-resume-row-rename\s*\{([^}]*)\}/.exec(css);
        expect(rule![1]).not.toMatch(/display:\s*none/);
        expect(css).toMatch(/\.ai-organiser-resume-conv-row:focus-within \.ai-organiser-resume-row-rename/);
    });
});
