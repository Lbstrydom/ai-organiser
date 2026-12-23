// @vitest-environment happy-dom
/** The window of a remade note: the result first, the comparison when asked, the person's own lines on top. Invented. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const render = vi.hoisted(() => vi.fn(async (_app: unknown, md: string, el: HTMLElement) => { el.append(md); }));
vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        constructor(public app: unknown) {}
        onOpen(): void { /* the window's own */ }
        onClose(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { this.onClose(); this.modalEl.remove(); }
    }
    class DomSetting {
        constructor(private readonly el: HTMLElement) {}
        addButton(cb: (b: unknown) => void): this {
            const el = document.createElement('button');
            this.el.append(el);
            const b = { setButtonText: (x: string) => { el.textContent = x; return b; }, setWarning: () => b, setCta: () => b, onClick: (f: () => void) => { el.addEventListener('click', f); return b; } };
            cb(b);
            return this;
        }
    }
    return { ...real, Modal: DomModal, Setting: DomSetting, Component: class { load(): void { /* */ } unload(): void { /* */ } }, MarkdownRenderer: { render } };
});

import { en } from '../src/i18n/en';
import { countWords } from '../src/utils/changeResult';
import { showReviewOrApply } from '../src/utils/reviewEditsHelper';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { flush } from './helpers/testUtils';

const t = en.modals.reviewEdits;
const plugin = { app: {}, t: en, settings: { enableReviewedEdits: true } } as never;
const APP = '- [ ] Order the plants [due:: 2027-01-02] ^aio-aaaaaa\n- Paint the shed';
const OLD = `---\naio-x: 1\n---\n${APP}\n- My own point here`;
const NEW = '---\naio-x: 1\n---\n- [ ] Order the plants [due:: 2027-01-02] ^aio-aaaaaa\n- Buy the paint\n![[a.mp3]]';
const button = (text: string): HTMLButtonElement => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === text)!;
const show = (result?: { own: ReadonlyMap<string, number> | null }, apply = vi.fn()): { apply: typeof apply; done: Promise<string> } => ({ apply, done: showReviewOrApply(plugin, OLD, NEW, apply, undefined, result && { ...result, path: 'a.md' }) });

beforeEach(() => { installObsidianDomShims(); render.mockClear(); });
afterEach(() => { document.body.replaceChildren(); });

describe('a changed note as a result', () => {
    it('names the person\'s lines first, then what goes and what is new, and writes only on accept', async () => {
        const { apply, done } = show({ own: countWords(APP) });
        const heads = Array.from(document.querySelectorAll('h3')).map((h) => h.textContent);
        expect(heads).toEqual([`${t.resultYours} (1)`, `${t.resultGone} (1)`, `${t.resultChanged} (1)`, `${t.resultAdded} (1)`, t.resultNote]);
        expect(document.querySelector('.is-yours')!.textContent).toContain('My own point here');
        expect(document.body.textContent).toContain(t.resultNothingYet);
        expect(document.querySelector('.ai-organiser-diff-container')).toBeNull();
        expect(apply).not.toHaveBeenCalled();
        button(t.resultAccept).click();
        expect(await done).toBe('accept');
        expect(apply).toHaveBeenCalledTimes(1);
    });
    it('shows the note without properties, ids and embeds', () => {
        show({ own: null });
        expect(render.mock.calls[0][1].trim()).toBe('- [ ] Order the plants (due 2027-01-02)\n- Buy the paint\n[[a.mp3]]');
        expect(document.body.textContent).toContain(t.resultUnknown);
        expect(document.querySelector('.is-yours')).toBeNull();
    });
    it('the comparison is one click away and can be hidden', () => {
        show({ own: null });
        button(t.resultCompare).click();
        expect(document.querySelector('.ai-organiser-diff-container')).not.toBeNull();
        button(t.resultCompareHide).click();
        expect(document.querySelector('.ai-organiser-diff-container')).toBeNull();
    });
    it('a note that cannot be drawn is shown as text', async () => {
        render.mockRejectedValueOnce(new Error('x'));
        show({ own: null });
        await flush(5);
        expect(document.querySelector('.ai-organiser-result-note pre')!.textContent).toContain('Buy the paint');
    });
    it('keeping the old note, or closing the window, writes nothing', async () => {
        const { apply, done } = show({ own: null });
        button(t.resultKeep).click();
        expect(await done).toBe('reject');
        expect(apply).not.toHaveBeenCalled();
    });
    it('every other caller gets the comparison as before', () => {
        show();
        expect(document.querySelector('h2')!.textContent).toBe(t.title);
        expect(document.querySelector('.ai-organiser-result')).toBeNull();
        expect(document.querySelector('.ai-organiser-diff-container')).not.toBeNull();
        expect(Array.from(document.querySelectorAll('button')).map((b) => b.textContent)).toEqual([t.reject, t.copy, t.accept]);
    });
});
