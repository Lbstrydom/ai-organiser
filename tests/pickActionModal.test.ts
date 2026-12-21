// @vitest-environment happy-dom
/** One menu item for related jobs ("Share this meeting…", "Add to this meeting…"): nothing, one choice at once, or a pick. */
import { describe, expect, it, vi } from 'vitest';

const opened: HTMLElement[] = [];
vi.mock('obsidian', async () => {
    const m = await import('./mocks/obsidian');
    class DomModal {
        contentEl = document.createElement('div');
        constructor(public app: unknown) {}
        setTitle(): void { /* not looked at */ }
        open(): void { opened.push(this.contentEl); (this as unknown as { onOpen(): void }).onOpen(); }
        close(): void { (this as unknown as { onClose(): void }).onClose(); }
    }
    return { ...m, Modal: DomModal, setIcon: () => undefined };
});

import { pickAndRun } from '../src/ui/modals/PickActionModal';
import { installObsidianDomShims } from './helpers/obsidianDom';

installObsidianDomShims();
const option = (label: string) => ({ label, desc: `${label} does this`, icon: 'x', run: vi.fn() });

describe('pickAndRun', () => {
    it('with nothing to offer does nothing, and with one choice runs it without asking', () => {
        pickAndRun({} as never, 'Share', []);
        expect(opened).toHaveLength(0);
        const one = option('Copy');
        pickAndRun({} as never, 'Share', [one]);
        expect(one.run).toHaveBeenCalledTimes(1);
        expect(opened).toHaveLength(0);
    });
    it('with more lists each with what it does, and runs only the one picked', () => {
        const [copy, word] = [option('Copy'), option('Word')];
        pickAndRun({} as never, 'Share', [copy, word]);
        const el = opened.at(-1)!;
        const buttons = Array.from(el.querySelectorAll('button'));
        expect(buttons.map((b) => b.textContent)).toEqual(['CopyCopy does this', 'WordWord does this']);
        buttons[1].click();
        expect(word.run).toHaveBeenCalledTimes(1);
        expect(copy.run).not.toHaveBeenCalled();
        expect(el.childElementCount).toBe(0);
    });
});
