// @vitest-environment happy-dom
/** Under a result on the phone the first button keeps it; throwing it away is last and not red. The computer is as before. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const RED = vi.hoisted(() => ['mod-warning', 'mod-destructive', 'mod-cta']);

vi.mock('obsidian', async (orig) => {
    const real = await orig() as object;
    const { domObsidian, DomSetting } = await import('./helpers/domObsidian');
    class Setting extends DomSetting {
        setClass(): this { return this; }
        addButton(cb: (c: unknown) => unknown): this {
            return super.addButton((b) => {
                const button = b as { buttonEl: HTMLElement; setWarning?: () => unknown };
                // Obsidian before 1.16 adds the first class, 1.16 the other two
                button.setWarning = () => { button.buttonEl.classList.add(...RED); return button; };
                return cb(button);
            });
        }
    }
    class Component { load(): void { /* nothing to load */ } unload(): void { /* nothing */ } }
    return { ...domObsidian(real), Component, Setting, MarkdownRenderer: { render: async () => undefined } };
});

import { Platform } from 'obsidian';
import { en } from '../src/i18n/en';
import { ImprovePreviewModal } from '../src/ui/modals/ImprovePreviewModal';
import { SummaryResultModal } from '../src/ui/modals/SummaryResultModal';
import { installObsidianDomShims } from './helpers/obsidianDom';

const plugin = { t: en } as never;
const windows = {
    summary: () => new SummaryResultModal({} as never, plugin, 'Text', () => undefined),
    improve: () => new ImprovePreviewModal({} as never, plugin, 'Text', 'cursor', () => undefined),
};
const sr = en.modals.summaryResult;
const im = en.modals.improveNote;
const labels = {
    summary: [sr.discard, sr.copyToClipboard, sr.insertAtCursor],
    improve: [im.previewDiscard, im.previewCopy, im.previewInsert],
};

function buttons(which: keyof typeof windows): HTMLButtonElement[] {
    const modal = windows[which]();
    modal.open();
    return Array.from((modal.contentEl as HTMLElement).querySelectorAll('button'));
}

describe.each(['summary', 'improve'] as const)('the %s result', (which) => {
    beforeEach(() => { installObsidianDomShims(); document.body.replaceChildren(); });
    afterEach(() => { Object.assign(Platform, { isPhone: false }); });

    it('on a computer: discard, copy, keep', () => {
        expect(buttons(which).map((b) => b.textContent)).toEqual(labels[which]);
    });

    it('on a phone: keep first, discard last and not red', () => {
        Object.assign(Platform, { isPhone: true });
        const drawn = buttons(which);
        expect(drawn.map((b) => b.textContent)).toEqual([...labels[which]].reverse());
        expect(RED.filter((cls) => drawn[2].classList.contains(cls))).toEqual([]);
    });
});
