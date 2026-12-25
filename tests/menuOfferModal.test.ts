// @vitest-environment happy-dom
/** The window behind "…: turn on…" and "…: set up…": it says what is missing, runs nothing by itself, and can be told not to come back. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as obsidian from 'obsidian';

vi.mock('obsidian', async (orig) => (await import('./helpers/domObsidian')).domObsidian(await orig()));

import { MenuOfferModal, type MenuOffer, type OfferState } from '../src/ui/modals/MenuOfferModal';
import { en } from '../src/i18n/en';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { pageButtons } from './helpers/testUtils';

installObsidianDomShims();
const { mockNotices, clearMockNotices } = obsidian as unknown as { mockNotices: string[]; clearMockNotices: () => void };
const o = en.pluginMenu.offer;
const NAME = 'Summarize this PDF';
beforeEach(() => { document.body.replaceChildren(); clearMockNotices(); });

async function open(state: OfferState | Error, over: Partial<MenuOffer> = {}) {
    const offer = { title: NAME, description: 'What it does.', state: vi.fn(async () => { if (state instanceof Error) throw state; return state; }), turnOn: vi.fn(), openSettings: vi.fn(), run: vi.fn(), hide: vi.fn(async () => true), ...over };
    const modal = new MenuOfferModal({} as never, en, offer);
    modal.open();
    await vi.waitFor(() => expect(pageButtons().length).toBeGreaterThan(0));
    return { offer, modal, names: pageButtons().map((b) => b.textContent), text: document.body.textContent ?? '', click: (name: string) => pageButtons().find((b) => b.textContent === name)!.click() };
}

describe('MenuOfferModal', () => {
    it('the feature is off and the AI misses something: both are said, and "Turn on…" goes on to what that switches on', async () => {
        const w = await open({ off: 'Summaries', ai: 'Needs a key from Gemini.' });
        expect(w.text).toContain('Summaries is turned off.');
        expect(w.text).toContain('Needs a key from Gemini.');
        expect(w.names).toEqual([o.hide, o.cancel, o.settings, o.turnOn]);
        w.click(o.turnOn);
        expect(w.offer.turnOn).toHaveBeenCalledTimes(1);
        expect(w.offer.run).not.toHaveBeenCalled();
        expect(document.body.children).toHaveLength(0);
    });
    it('only the AI misses something: the way to its settings, nothing to turn on', async () => {
        const w = await open({ off: null, ai: 'Needs a key from Gemini.' });
        expect(w.names).toEqual([o.hide, o.cancel, o.settings]);
        w.click(o.settings);
        expect(w.offer.openSettings).toHaveBeenCalledTimes(1);
    });
    it('nothing is missing any more: it says so, and only the button with its name runs it', async () => {
        const w = await open({ off: null, ai: null });
        expect(w.text).toContain(o.ready);
        expect(w.names).toEqual([o.cancel, NAME]);
        expect(w.offer.run).not.toHaveBeenCalled();
        w.click(NAME);
        expect(w.offer.run).toHaveBeenCalledTimes(1);
    });
    it('a failed look-up claims nothing and runs nothing', async () => {
        const w = await open(new Error('locked'));
        expect(w.text).toContain(o.unknown);
        expect(w.names).toEqual([o.hide, o.cancel, o.settings]);
    });
    it('"Don\'t show" says where the action still is; when that could not be saved the window stays', async () => {
        const off = await open({ off: 'Summaries', ai: null });
        off.click(o.hide);
        await vi.waitFor(() => expect(mockNotices).toEqual([o.hiddenOff]));
        expect(document.body.children).toHaveLength(0);
        clearMockNotices();
        const failed = await open({ off: null, ai: 'Needs a key.' }, { hide: async () => false });
        failed.click(o.hide);
        await vi.waitFor(() => expect(mockNotices).toEqual([en.features.saveError]));
        expect(pageButtons()).toHaveLength(3);
    });
    it('closed before the look-up is done: nothing is drawn', async () => {
        let answer!: (s: OfferState) => void;
        const modal = new MenuOfferModal({} as never, en, { title: NAME, description: '', state: () => new Promise((r) => { answer = r; }), turnOn: vi.fn(), openSettings: vi.fn(), run: vi.fn(), hide: vi.fn() });
        modal.open();
        modal.close();
        answer({ off: null, ai: null });
        await Promise.resolve();
        expect(pageButtons()).toHaveLength(0);
    });
});
