// @vitest-environment happy-dom
/** The filing window: what it offers, that a choice locks it while it runs, and that Trash asks first. */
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
const fileNoteMock = vi.fn();
vi.mock('../src/services/filing/fileNote', () => ({ fileNote: (...a: unknown[]) => fileNoteMock(...a), undoMove: vi.fn() }));
const planInput = vi.fn();
vi.mock('../src/services/filing/filingContext', () => ({ planInputFor: (...a: unknown[]) => planInput(...a) }));
vi.mock('../src/services/inboxSweep/sweepFiling', () => ({ filingFoldersFor: () => ['1 Projects/Scoring', '2 Areas/Partners'] }));
vi.mock('../src/services/filing/laterNote', () => ({ setLater: vi.fn(async () => ({ ok: true, value: null })), bringBack: vi.fn() }));
vi.mock('../src/ui/views/processRefresh', () => ({ refreshProcessViews: vi.fn() }));

import { TFile } from 'obsidian';
import { createTFile } from './mocks/obsidian';
import { FileNoteModal } from '../src/ui/modals/FileNoteModal';
import { getTranslations } from '../src/i18n';

type Opts = { text?: string; cls?: string; attr?: Record<string, string>; type?: string };
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
proto.createEl = function (this: HTMLElement, tag: string, o: Opts = {}) { const e = document.createElement(tag); if (o.text) e.textContent = o.text; if (o.cls) e.className = o.cls; if (o.type) (e as HTMLInputElement).type = o.type; for (const [k, v] of Object.entries(o.attr ?? {})) e.setAttribute(k, v); this.appendChild(e); return e; };
proto.createDiv = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('div', o); };
proto.createSpan = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('span', o); };
proto.empty = function (this: HTMLElement) { this.replaceChildren(); };
proto.setText = function (this: HTMLElement, t: string) { this.textContent = t; };
(globalThis as unknown as { activeDocument: Document }).activeDocument = document;

const INPUT = { title: 'Scoring workshop', created: 0, later: undefined, now: new Date('2026-12-17T12:00:00').getTime(), projectFolder: null, earlier: [], folders: ['1 Projects/Scoring', '2 Areas/Partners'], archive: '4 Archive', undecidedActions: false, haveRoots: true };

function open(over = {}) {
    const file = createTFile('0 Inbox/Scoring workshop.md') as TFile & { stat: unknown };
    file.stat = { ctime: 0, mtime: 0, size: 1 };
    planInput.mockReturnValue({ ...INPUT, ...over });
    const plugin = { t: getTranslations('en'), settings: {}, app: { vault: { getAbstractFileByPath: () => file, read: async () => 'text' } } };
    const modal = new FileNoteModal(plugin.app as never, plugin as never, file.path, {});
    modal.open();
    return { modal, el: (modal as unknown as { contentEl: HTMLElement }).contentEl };
}
const buttons = (el: HTMLElement): HTMLButtonElement[] => Array.from(el.querySelectorAll('button'));
const named = (el: HTMLElement, label: string): HTMLButtonElement => buttons(el).find((b) => b.textContent === label)!;

beforeEach(() => { fileNoteMock.mockReset(); notices.length = 0; });

describe('the filing window', () => {
    it('offers the suggestion with its reason, the archive, later, and trash', () => {
        const { el } = open();
        expect(el.textContent).toContain('1 Projects/Scoring · Its name is in the title');
        for (const label of ['Scoring', 'Archive', 'Tomorrow', 'Next week', 'Pick a date', 'Trash']) expect(named(el, label), label).toBeDefined();
    });

    it('with an action still to decide there is no Trash, and it says why', () => {
        const { el } = open({ undecidedActions: true });
        expect(named(el, 'Trash')).toBeUndefined();
        expect(el.textContent).toContain('Decide its actions first');
    });

    it('a choice starts at once, locks every button while it runs and says Filing…; a second click does nothing', async () => {
        let finish!: (v: unknown) => void;
        fileNoteMock.mockReturnValue(new Promise((r) => { finish = r; }));
        const { el } = open();
        named(el, 'Archive').click();
        expect(buttons(el).every((b) => b.disabled)).toBe(true);
        expect(el.querySelector('[role="status"]')!.textContent).toBe('Filing…');
        named(el, 'Scoring').click();
        expect(fileNoteMock).toHaveBeenCalledTimes(1);
        finish({ ok: true, value: { kind: 'moved', receipt: { file: {}, from: 'a', to: 'b', later: null } } });
        await vi.waitFor(() => expect(notices).toHaveLength(1));
    });

    it('a refusal stays in the window with what to do next, and the buttons come back', async () => {
        fileNoteMock.mockResolvedValue({ ok: false, error: 'filing-name-taken' });
        const { el } = open();
        named(el, 'Archive').click();
        await vi.waitFor(() => expect(buttons(el).every((b) => !b.disabled)).toBe(true));
        expect(el.querySelector('[role="status"]')!.textContent).toContain('already has a note with the same name');
    });

    it('trash asks first and only the second yes moves it; Cancel goes back', async () => {
        fileNoteMock.mockResolvedValue({ ok: true, value: { kind: 'trashed' } });
        const { el } = open();
        named(el, 'Trash').click();
        await vi.waitFor(() => expect(el.textContent).toContain('Move this note to the trash?'));
        expect(fileNoteMock).not.toHaveBeenCalled();
        named(el, 'Cancel').click();
        expect(named(el, 'Trash')).toBeDefined();
        named(el, 'Trash').click();
        await vi.waitFor(() => expect(named(el, 'Move to trash')).toBeDefined());
        named(el, 'Move to trash').click();
        await vi.waitFor(() => expect(fileNoteMock).toHaveBeenCalledTimes(1));
        expect(fileNoteMock.mock.calls[0][1]).toMatchObject({ to: { type: 'trash' } });
    });
});
