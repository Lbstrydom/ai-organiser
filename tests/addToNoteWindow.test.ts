// @vitest-environment happy-dom
/** "Add to a note…" in the filing window and in the capture review: where it is offered, what follows, and Undo from the place it is shown. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ notices: [] as unknown[], picked: [] as { choose(f: unknown): void; only(f: unknown): boolean }[], refusal: null as string | null, plan: {} as Record<string, unknown>, offered: ['1 Projects/Boats'], filingOn: true }));
vi.mock('obsidian', async (orig) => {
    const base = (await import('./helpers/domObsidian')).domObsidian(await orig() as object);
    return { ...base, Notice: class { constructor(t: unknown) { h.notices.push(t); } hide(): void { /* nothing */ } } };
});
const add = vi.fn(), undo = vi.fn(), file = vi.fn(), unfile = vi.fn();
vi.mock('../src/services/filing/addToNote', () => ({ addToNote: (...a: unknown[]) => add(...a), undoAdd: (...a: unknown[]) => undo(...a), canUndo: (a: { had: boolean; receipt: { captureBefore: string; captureAfter: string } }) => !a.had || a.receipt.captureBefore !== a.receipt.captureAfter, addRefusal: () => h.refusal, mayTake: () => () => true }));
vi.mock('../src/ui/modals/KeepTargetPicker', () => ({ KeepTargetPicker: class { constructor(_a: unknown, _p: unknown, private readonly pick: (f: unknown) => void, private readonly only: (f: unknown) => boolean) {} open(): void { h.picked.push({ choose: this.pick, only: this.only }); } } }));
vi.mock('../src/services/filing/fileNote', () => ({ fileNote: (...a: unknown[]) => file(...a), undoMove: (...a: unknown[]) => unfile(...a) }));
vi.mock('../src/services/filing/filingContext', () => ({ planInputFor: () => h.plan, standingFor: async () => ({ undecided: 0, sentTasks: false }) }));
vi.mock('../src/services/filing/otherFolders', () => ({ otherFolders: () => h.offered }));
vi.mock('../src/services/filing/filingGate', () => ({ noteFilingOn: () => h.filingOn }));
vi.mock('../src/ui/views/processRefresh', () => ({ refreshProcessViews: vi.fn() }));

import { createTFile } from './mocks/obsidian';
import { FileNoteModal } from '../src/ui/modals/FileNoteModal';
import { CaptureReviewModal } from '../src/ui/modals/CaptureReviewModal';
import { getTranslations } from '../src/i18n';
import { describeError } from '../src/core/friendlyErrors';
import { upsertEntry } from '../src/services/captureInbox/captureJournal';
import { emptyJournal } from '../src/services/captureInbox/captureTypes';
import { captureEntry } from './helpers/captureFixtures';
import { flush, pageButton, pageButtons, pageText } from './helpers/testUtils';
import { openWindows } from './helpers/domObsidian';
import { installObsidianDomShims } from './helpers/obsidianDom';

(globalThis as unknown as { activeDocument: Document }).activeDocument = document;
const T = getTranslations('en');
const inbox = createTFile('0 Inbox/Paint.md'), boats = createTFile('1 Projects/Boats/Boats.md');
Object.assign(boats, { parent: { path: '1 Projects/Boats' } });
const plugin = { t: T, settings: {}, app: { vault: { getAbstractFileByPath: () => inbox, read: async () => 'x' } } };
const result = (kind: 'text' | 'link', over = {}) => ({ ok: true, value: { kind, target: boats, had: false, marked: kind === 'text', receipt: { undone: false }, ...over } });
/** The last notice: its words and its buttons. */
const said = () => h.notices.at(-1) as DocumentFragment | string;
const words = () => { const n = said(); return typeof n === 'string' ? n : n.textContent ?? ''; };
const inNotice = (name: string) => Array.from((said() as DocumentFragment).querySelectorAll('button')).find((b) => b.textContent === name)!;
const has = (name: string) => pageButtons().some((b) => b.textContent === name);
const choose = async () => { pageButton('Add to a note…').click(); h.picked.at(-1)!.choose(boats); await flush(2); };

beforeEach(() => {
    installObsidianDomShims();
    for (const w of [...openWindows]) (w as { close(): void }).close();
    document.body.replaceChildren();
    h.notices.length = 0; h.picked.length = 0; h.refusal = null; h.offered = ['1 Projects/Boats']; h.filingOn = true;
    h.plan = { title: 'Paint', created: 0, later: undefined, now: 0, projectFolder: '2 Areas/Home', earlier: [], folders: ['2 Areas/Home'], archive: null, undecidedActions: false, haveRoots: true };
    for (const f of [add, undo, file, unfile]) f.mockReset();
    undo.mockResolvedValue({ ok: true, value: undefined }); unfile.mockResolvedValue({ ok: true, value: undefined });
});
const filing = (opts = {}) => { new FileNoteModal(plugin.app as never, plugin as never, inbox.path, opts).open(); };

describe('in the filing window', () => {
    it('is offered only for a note that may go, and nothing happens before a note is chosen', () => {
        filing();
        pageButton('Add to a note…').click();
        expect([h.picked.length, add.mock.calls.length]).toEqual([1, 0]);
        (openWindows[0] as { close(): void }).close(); h.refusal = 'add-not-here'; filing();
        expect(has('Add to a note…')).toBe(false);
    });
    it('a short one closes the window and says where it is, with Undo', async () => {
        add.mockResolvedValue(result('text'));
        filing(); await choose();
        expect([openWindows.length, words().includes('Added to Boats.')]).toEqual([0, true]);
        inNotice('Undo').click(); await flush(2);
        expect([undo.mock.calls.length, words()]).toEqual([1, 'Taken back.']);
    });
    it('the notice says it when it was there already or still waits', async () => {
        add.mockResolvedValue(result('text', { had: true })); filing(); await choose();
        expect(words()).toContain('already in Boats');
        // Nothing was changed, so there is nothing to take back
        expect(inNotice('Undo')).toBeUndefined();
        add.mockResolvedValue(result('text', { marked: false })); filing(); await choose();
        expect(words()).toContain('stays on your list');
    });
    it('a long one stays in the window, with the folder of the other note first', async () => {
        add.mockResolvedValue(result('link'));
        filing(); await choose();
        expect([openWindows.length, h.notices.length, has('Add to a note…')]).toEqual([1, 0, false]);
        expect(pageText()).toContain('Boats now has a link to this note.');
        expect(pageText().indexOf('Beside Boats')).toBeGreaterThan(0);
        expect(pageText().indexOf('Beside Boats')).toBeLessThan(pageText().indexOf('2 Areas/Home'));
    });
    it('a folder that may not be chosen is not offered', async () => {
        h.offered = []; add.mockResolvedValue(result('link'));
        filing(); await choose();
        expect(pageText()).not.toContain('Beside');
    });
    it('Undo in the window takes the link out and offers the choice again', async () => {
        add.mockResolvedValue(result('link'));
        filing(); await choose();
        pageButton('Undo').click(); await flush(2);
        expect([undo.mock.calls.length, pageText().includes('Taken back.'), has('Add to a note…'), pageText().includes('Beside')]).toEqual([1, true, true, false]);
        (openWindows.at(-1) as { close(): void }).close();
        expect(h.notices).toEqual([]);
    });
    it('closed without filing it still offers Undo', async () => {
        add.mockResolvedValue(result('link'));
        filing(); await choose();
        (openWindows.at(-1) as { close(): void }).close();
        expect(words()).toContain('Boats now has a link');
        expect(inNotice('Undo')).toBeDefined();
    });
    it('filed beside it: one notice, and one Undo takes both back', async () => {
        add.mockResolvedValue(result('link'));
        file.mockResolvedValue({ ok: true, value: { kind: 'moved', receipt: { file: inbox, from: 'a', to: 'b', later: null } } });
        filing(); await choose();
        pageButton('File here').click(); await flush(3);
        expect([h.notices.length, words().includes('Filed in 1 Projects/Boats, with a link in Boats.'), file.mock.calls[0].includes('1 Projects/Boats') || JSON.stringify(file.mock.calls[0].slice(1)).includes('1 Projects/Boats')]).toEqual([1, true, true]);
        inNotice('Undo').click(); await flush(3);
        expect(words()).toBe('Put back.');
        expect([unfile.mock.calls.length, undo.mock.calls.length]).toEqual([1, 1]);
    });
    it('filed, and the note cannot go back: the link can still be removed', async () => {
        add.mockResolvedValue(result('link')); unfile.mockResolvedValue({ ok: false, error: 'filing-undo-unavailable' });
        file.mockResolvedValue({ ok: true, value: { kind: 'moved', receipt: { file: inbox, from: 'a', to: 'b', later: null } } });
        filing(); await choose();
        pageButton('File here').click(); await flush(3);
        inNotice('Undo').click(); await flush(3);
        expect([words().includes(describeError(T, 'filing-undo-unavailable').message), undo.mock.calls.length]).toEqual([true, 0]);
        inNotice('Remove the link').click(); await flush(3);
        expect([undo.mock.calls.length, words()]).toEqual([1, 'Taken back.']);
    });
    it('a save that failed offers Undo again', async () => {
        add.mockResolvedValue(result('text')); undo.mockResolvedValueOnce({ ok: false, error: 'add-failed' });
        filing(); await choose();
        inNotice('Undo').click(); await flush(2);
        expect(words()).toContain(describeError(T, 'add-failed').message);
        inNotice('Undo').click(); await flush(2);
        expect(words()).toBe('Taken back.');
    });
    it('put in the trash after all: the link goes too', async () => {
        add.mockResolvedValue(result('link'));
        file.mockResolvedValue({ ok: true, value: { kind: 'trashed' } });
        filing(); await choose();
        pageButton('Trash').click();
        await vi.waitFor(() => expect(has(T.filing.cancel)).toBe(true));
        pageButton(T.filing.trashConfirm).click();
        await vi.waitFor(() => expect(openWindows).toHaveLength(0));
        expect([file.mock.calls.length, undo.mock.calls.length, openWindows.length]).toEqual([1, 1, 0]);
    });
    it('put in the trash, and the link could not go: that is said', async () => {
        add.mockResolvedValue(result('link')); undo.mockResolvedValue({ ok: false, error: 'add-undo-target-changed' });
        file.mockResolvedValue({ ok: true, value: { kind: 'trashed' } });
        filing(); await choose();
        pageButton('Trash').click();
        await vi.waitFor(() => expect(has(T.filing.cancel)).toBe(true));
        pageButton(T.filing.trashConfirm).click();
        await vi.waitFor(() => expect(h.notices.some((n) => typeof n === 'string' && n.includes(describeError(T, 'add-undo-target-changed').message))).toBe(true));
    });
    it('a refusal is said in the window, which stays usable', async () => {
        add.mockResolvedValue({ ok: false, error: 'add-busy' });
        filing(); await choose();
        expect(pageText()).toContain(describeError(T, 'add-busy').message);
        expect(pageButton('Add to a note…').disabled).toBe(false);
    });
});

describe('in the capture review', () => {
    const review = (over = {}) => {
        let journal = upsertEntry(emptyJournal(), captureEntry(inbox.path, 'awaiting_review', { source: 'note-text', noteText: 'Blue paint.', ...over }));
        const listeners = new Set<() => void>();
        const ctl = { folderOptions: () => [], sweepAvailable: () => false, sweepFeatureOn: () => false, store: { get: () => journal, subscribe: (f: () => void) => { listeners.add(f); return () => listeners.delete(f); } } };
        new CaptureReviewModal(plugin.app as never, plugin as never, ctl as never, inbox.path).open();
        return () => { journal = emptyJournal(); for (const f of [...listeners]) f(); };
    };
    it('waits for Accept when there is machine text to check', () => {
        review({ source: 'transcript', text: 'Heard.' });
        expect(has('Add to a note…')).toBe(false);
    });
    it('a short one closes the window', async () => {
        const gone = review();
        add.mockImplementation(async () => { gone(); return result('text'); });
        await choose();
        expect([openWindows.length, h.notices.length, words().includes('Added to Boats.')]).toEqual([0, 1, true]);
    });
    it('a long one goes on in the filing window, or says it when filing is off', async () => {
        add.mockResolvedValue(result('link'));
        review(); await choose();
        expect([openWindows.length, openWindows[0] instanceof FileNoteModal, pageText().includes('Beside Boats')]).toEqual([1, true, true]);
        (openWindows[0] as { close(): void }).close(); h.notices.length = 0; h.filingOn = false;
        review(); await choose();
        expect([openWindows.length, words().includes('has a link')]).toEqual([0, true]);
    });
    it('a refusal leaves the window open', async () => {
        add.mockResolvedValue({ ok: false, error: 'add-target' });
        review(); await choose();
        expect([openWindows.length, words().includes(describeError(T, 'add-target').message), pageButton('Add to a note…').disabled]).toEqual([1, true, false]);
    });
});
