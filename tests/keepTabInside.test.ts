// @vitest-environment happy-dom
/** Tab from the last button of a window goes to its first control, not to the app behind it. */
import { describe, expect, it } from 'vitest';
import { keepTabInside } from '../src/ui/utils/domUtils';

describe('Tab in a window', () => {
    const win = document.createElement('div');
    win.innerHTML = '<button id="a">x</button><button id="b">y</button><button id="c">Cancel</button>';
    document.body.append(win);
    keepTabInside(win);
    const press = (from: string, shiftKey = false) => {
        const el = win.querySelector<HTMLElement>(`#${from}`)!;
        el.focus();
        const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
        el.dispatchEvent(e);
        return [document.activeElement!.id, e.defaultPrevented];
    };
    it('goes round', () => {
        expect(press('c')).toEqual(['a', true]);
        expect(press('a', true)).toEqual(['c', true]);
    });
    it('is left alone in between', () => {
        expect(press('b')).toEqual(['b', false]);
    });
});
