// @vitest-environment happy-dom
/** "Bring back on…": one small window that knows a path; the date choices are the shared component the filing window uses too. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('obsidian', async () => {
    const m = await import('./mocks/obsidian');
    class DomModal {
        contentEl: HTMLElement = document.createElement('div');
        titleEl: HTMLElement = document.createElement('div');
        closed = false;
        constructor(public app: unknown) {}
        open(): void { (this as unknown as { onOpen(): void }).onOpen(); }
        close(): void { this.closed = true; (this as unknown as { onClose(): void }).onClose(); }
    }
    class Notice { constructor(public text: unknown) { notices.push(text); } hide(): void { /* no-op */ } }
    return { ...m, Modal: DomModal, Notice, TFile: m.TFile };
});

const notices: unknown[] = [];
const setLaterMock = vi.fn();
const bringBackMock = vi.fn();
vi.mock('../src/services/filing/laterNote', () => ({ setLater: (...a: unknown[]) => setLaterMock(...a), bringBack: (...a: unknown[]) => bringBackMock(...a), firstFailure: (r: { errors: Array<{ error: string }> }) => r.errors[0]?.error ?? null }));
let liveText = 'Body';
vi.mock('../src/services/filing/liveText', () => ({ readLive: async () => liveText }));
vi.mock('../src/ui/views/processRefresh', () => ({ refreshProcessViews: vi.fn() }));

import { createTFile } from './mocks/obsidian';
import { BringBackModal } from '../src/ui/modals/BringBackModal';
import { describeDay } from '../src/services/rhythm/bringBackOn';
import { validateLaterDay } from '../src/services/filing/laterDate';
import { getTranslations } from '../src/i18n';
import { DEFAULT_SETTINGS } from '../src/core/settings';

type Opts = { text?: string; cls?: string; attr?: Record<string, string>; type?: string };
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
proto.createEl = function (this: HTMLElement, tag: string, o: Opts = {}) { const e = document.createElement(tag); if (o.text) e.textContent = o.text; if (o.cls) e.className = o.cls; if (o.type) (e as HTMLInputElement).type = o.type; for (const [k, v] of Object.entries(o.attr ?? {})) e.setAttribute(k, v); this.appendChild(e); return e; };
proto.addClass = function (this: HTMLElement, c: string) { this.classList.add(c); };
proto.createDiv = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('div', o); };
proto.createSpan = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('span', o); };
proto.empty = function (this: HTMLElement) { this.replaceChildren(); };
proto.setText = function (this: HTMLElement, t: string) { this.textContent = t; };
(globalThis as unknown as { activeDocument: Document }).activeDocument = document;

function open() {
    const file = createTFile('Projects/plan.md');
    const plugin = { t: getTranslations('en'), settings: { ...DEFAULT_SETTINGS }, app: { vault: { getAbstractFileByPath: () => file } } };
    const modal = new BringBackModal(plugin.app as never, plugin as never, file.path);
    modal.open();
    return { modal, el: (modal as unknown as { contentEl: HTMLElement }).contentEl };
}
const buttons = (el: HTMLElement): HTMLButtonElement[] => Array.from(el.querySelectorAll('button'));
const named = (el: HTMLElement, label: string): HTMLButtonElement | undefined => buttons(el).find((b) => b.textContent === label);
const settle = () => new Promise((r) => setTimeout(r, 5));

beforeEach(() => { setLaterMock.mockReset(); bringBackMock.mockReset(); notices.length = 0; liveText = 'Body'; });

describe('Bring back on… closed while the note is read', () => {
    it('draws nothing after the window is closed', async () => {
        const { el, modal } = open();
        modal.close();
        await settle();
        expect(buttons(el)).toHaveLength(0);
    });
});

describe('Bring back on…', () => {
    it('a note with no date offers tomorrow, next week and a date, and no Remove', async () => {
        const { el } = open();
        await settle();
        for (const l of ['Tomorrow', 'Next week', 'Pick a date']) expect(named(el, l), l).toBeDefined();
        expect(named(el, 'Remove the date')).toBeUndefined();
        expect(el.textContent).not.toContain('Comes back on');
    });

    it('a note with a date says when it comes back and can remove it', async () => {
        liveText = '---\naio-later: "2027-03-01"\n---\nBody';
        bringBackMock.mockResolvedValue({ items: [{ path: 'Projects/plan.md', state: 'changed' }], errors: [], warnings: [], isPartial: false });
        const { el, modal } = open();
        await vi.waitFor(() => expect(el.textContent).toContain('Comes back on 1 March 2027'));
        named(el, 'Remove the date')!.click();
        await vi.waitFor(() => expect(bringBackMock).toHaveBeenCalledWith(expect.anything(), ['Projects/plan.md']));
        await vi.waitFor(() => expect((modal as unknown as { closed: boolean }).closed).toBe(true));
    });

    it('choosing tomorrow sets that day and closes with a notice', async () => {
        setLaterMock.mockResolvedValue({ ok: true, value: null });
        const { el, modal } = open();
        await settle();
        named(el, 'Tomorrow')!.click();
        await vi.waitFor(() => expect(setLaterMock).toHaveBeenCalledTimes(1));
        expect(setLaterMock.mock.calls[0][1]).toBe('Projects/plan.md');
        expect(setLaterMock.mock.calls[0][2]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        await vi.waitFor(() => expect((modal as unknown as { closed: boolean }).closed).toBe(true));
        expect(String(notices[0])).toContain('Comes back on');
    });

    it('a refused date stays in the window with what to do next', async () => {
        setLaterMock.mockResolvedValue({ ok: false, error: 'filing-later-invalid' });
        const { el, modal } = open();
        await settle();
        named(el, 'Pick a date')!.click();
        const input = el.querySelector('input[type="date"]') as HTMLInputElement;
        input.value = '2020-01-01';
        named(el, 'Set aside')!.click();
        await vi.waitFor(() => expect(el.textContent).toContain('That date cannot be used'));
        expect((modal as unknown as { closed: boolean }).closed).toBe(false);
    });

    it('a day years ahead is fine, a day that has gone is not', () => {
        const now = new Date('2026-12-17T12:00:00').getTime();
        expect(validateLaterDay('2031-05-01', now).ok).toBe(true);
        expect(validateLaterDay('2026-12-17', now).ok).toBe(false);
        expect(validateLaterDay('2026-12-01', now).ok).toBe(false);
    });

    it('says a day the way a person does', () => {
        expect(describeDay('2027-03-01')).toBe('1 March 2027');
    });
});
