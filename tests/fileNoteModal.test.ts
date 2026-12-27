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
let noteText = 'text';
const fileNoteMock = vi.fn();
vi.mock('../src/services/filing/fileNote', () => ({ fileNote: (...a: unknown[]) => fileNoteMock(...a), undoMove: vi.fn() }));
const planInput = vi.fn();
const standing = vi.fn(async () => ({ undecided: 0, sentTasks: false }));
vi.mock('../src/services/filing/filingContext', () => ({ planInputFor: (...a: unknown[]) => planInput(...a), standingFor: () => standing() }));
const DEFAULT_OFFERED = ['1 Projects/Scoring', '2 Areas/Partners', 'Work/Clients/Acme'];
let offered = [...DEFAULT_OFFERED];
vi.mock('../src/services/filing/otherFolders', () => ({ otherFolders: () => offered }));
vi.mock('../src/services/inboxSweep/sweepFiling', () => ({ filingFoldersFor: () => ['1 Projects/Scoring', '2 Areas/Partners'] }));
const bringBackMock = vi.fn();
const setLaterAndParkMock = vi.fn(async (_p: unknown, path: string, day: string) => ({ ok: true, value: { file: {}, from: path, to: null, dayBefore: null, daySet: day } }));
vi.mock('../src/services/filing/laterFolder', () => ({ setLaterAndPark: (...a: [unknown, string, string]) => setLaterAndParkMock(...a), undoLater: (...a: unknown[]) => bringBackMock(...a) }));
vi.mock('../src/services/filing/laterNote', () => ({ firstFailure: (r: { errors: Array<{ error: string }> }) => r.errors[0]?.error ?? null, changedCount: (r: { items: Array<{ state: string }> }) => r.items.filter((i) => i.state === 'changed').length }));
vi.mock('../src/ui/views/processRefresh', () => ({ refreshProcessViews: vi.fn() }));
const reviewOpened: string[] = [];
vi.mock('../src/ui/modals/MeetingActionsReviewModal', () => ({ MeetingActionsReviewModal: class { constructor(_a: unknown, _p: unknown, _s: unknown, private readonly path: string) {} open(): void { reviewOpened.push(this.path); } } }));

import { TFile } from 'obsidian';
import { createTFile } from './mocks/obsidian';
import { FileNoteModal } from '../src/ui/modals/FileNoteModal';
import { getTranslations } from '../src/i18n';
import { flush, buttonsIn as buttons } from './helpers/testUtils';
import { undoMove } from '../src/services/filing/fileNote';
import { createTFolder } from './mocks/obsidian';
import { describeError, formatGuidance } from '../src/core/friendlyErrors';

type Opts = { text?: string; cls?: string; attr?: Record<string, string>; type?: string };
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
proto.createEl = function (this: HTMLElement, tag: string, o: Opts = {}) { const e = document.createElement(tag); if (o.text) e.textContent = o.text; if (o.cls) e.className = o.cls; if (o.type) (e as HTMLInputElement).type = o.type; for (const [k, v] of Object.entries(o.attr ?? {})) e.setAttribute(k, v); this.appendChild(e); return e; };
proto.addClass = function (this: HTMLElement, c: string) { this.classList.add(c); };
proto.createDiv = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('div', o); };
proto.createSpan = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('span', o); };
proto.empty = function (this: HTMLElement) { this.replaceChildren(); };
proto.setText = function (this: HTMLElement, t: string) { this.textContent = t; };
(globalThis as unknown as { activeDocument: Document }).activeDocument = document;

const INPUT = { title: 'Scoring workshop', created: 0, later: undefined, now: new Date('2026-12-17T12:00:00').getTime(), projectFolder: null, earlier: [], folders: ['1 Projects/Scoring', '2 Areas/Partners'], archive: '4 Archive', undecidedActions: false, haveRoots: true };

function open(over = {}, actions?: unknown) {
    const file = createTFile('0 Inbox/Scoring workshop.md') as TFile & { stat: unknown };
    file.stat = { ctime: 0, mtime: 0, size: 1 };
    planInput.mockReturnValue({ ...INPUT, ...over });
    const plugin = { t: getTranslations('en'), settings: {}, ...(actions ? { meetingActions: actions } : {}), app: { vault: { getAbstractFileByPath: () => file, read: async () => noteText } } };
    const modal = new FileNoteModal(plugin.app as never, plugin as never, file.path, {});
    modal.open();
    return { modal, el: (modal as unknown as { contentEl: HTMLElement }).contentEl };
}
const named = (el: HTMLElement, label: string): HTMLButtonElement => buttons(el).find((b) => b.textContent === label)!;

beforeEach(() => { offered = [...DEFAULT_OFFERED]; fileNoteMock.mockReset(); notices.length = 0; noteText = 'text'; });

describe('the filing window', () => {
    it('offers the suggestion with its reason, the archive, later, and trash', () => {
        const { el } = open();
        expect(el.textContent).toContain('1 Projects/Scoring · Its name is in the title');
        for (const label of ['File here', 'Archive', 'Tomorrow', 'Next week', 'Pick a date', 'Trash']) expect(named(el, label), label).toBeDefined();
    });

    it('Later has its own line under "Not yet: bring it back", after the Other folder search and before Trash', () => {
        const { el } = open();
        const heads = Array.from(el.querySelectorAll('h4')).map((h) => h.textContent);
        expect(heads).toEqual(['Where does it go?', 'Other folder', 'Not yet: bring it back']);
        const order = Array.from(el.querySelectorAll('h4, button')).map((n) => n.textContent);
        const at = (label: string): number => order.indexOf(label);
        expect(at('Other folder')).toBeLessThan(at('Not yet: bring it back'));
        expect(at('Not yet: bring it back')).toBeLessThan(at('Tomorrow'));
        expect(at('Pick a date')).toBeLessThan(at('Trash'));
        // Later is no longer among the where-does-it-go choices
        expect(at('Archive')).toBeLessThan(at('Not yet: bring it back'));
        // Suggested folders, then the Other folder search, then the Archive
        expect(at('Other folder')).toBeLessThan(at('Archive'));
        expect(at('File here')).toBeLessThan(at('Other folder'));
        expect(named(el, 'Tomorrow').parentElement).not.toBe(named(el, 'Archive').parentElement);
    });

    it('with archiveFirst the Archive stays at the top as the main button', () => {
        const { el } = open({ later: '2026-12-01' });
        const order = Array.from(el.querySelectorAll('h4, button')).map((n) => n.textContent);
        expect(order.indexOf('Archive')).toBeLessThan(order.indexOf('Other folder'));
        expect(order.indexOf('Archive')).toBeLessThan(order.indexOf('File here'));
        expect(named(el, 'Archive').classList.contains('mod-cta')).toBe(true);
    });

    it('Later says when the note stayed in the inbox because it could not be moved', async () => {
        setLaterAndParkMock.mockResolvedValueOnce({ ok: true, value: { file: {}, from: 'x', to: null, dayBefore: null, daySet: '2026-12-18', parkRefused: 'filing-name-taken' } } as never);
        const { el } = open();
        named(el, 'Tomorrow').click();
        await vi.waitFor(() => expect(notices).toHaveLength(1));
        const said = (notices[0] as DocumentFragment).textContent;
        expect(said).toContain('It stayed in the inbox.');
        expect(said).toContain('already has a note with the same name');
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
        named(el, 'File here').click();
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


describe('review: failures are not hidden, and the window is clear', () => {
    it('5. a window closed during a filing still gets the failure, as a notice', async () => {
        let finish!: (v: unknown) => void;
        fileNoteMock.mockReturnValue(new Promise((r) => { finish = r; }));
        const { el, modal } = open();
        named(el, 'Archive').click();
        modal.close();
        finish({ ok: false, error: 'filing-name-taken' });
        await vi.waitFor(() => expect(notices.length).toBeGreaterThan(0));
        expect(String(notices[0])).toContain('already has a note with the same name');
    });

    it('6. Undo of Later says Put back only when it worked', async () => {
        bringBackMock.mockResolvedValue({ items: [{ path: 'x', state: 'failed' }], errors: [{ source: 'x', error: 'filing-failed' }], warnings: [], isPartial: false });
        const { el } = open();
        named(el, 'Tomorrow').click();
        await vi.waitFor(() => expect(notices).toHaveLength(1));
        const frag = notices[0] as DocumentFragment;
        (Array.from(frag.querySelectorAll('button')).find((b) => b.textContent === 'Undo') as HTMLButtonElement).click();
        await vi.waitFor(() => expect(notices).toHaveLength(2));
        // The undo went through the Later undo path with the receipt, and a failure is said with guidance (and a second Undo), never "Put back."
        expect(bringBackMock).toHaveBeenCalledTimes(1);
        expect(bringBackMock.mock.calls[0][1]).toMatchObject({ daySet: expect.any(String) });
        const said = notices[1] instanceof DocumentFragment ? (notices[1] as DocumentFragment).textContent : String(notices[1]);
        expect(said).toContain('The note could not be filed.');
        expect(said).not.toContain('Put back.');
        bringBackMock.mockReset();
    });

    it('12. Pick a date adds one row, directly under Later, however often it is clicked', () => {
        const { el } = open();
        named(el, 'Pick a date').click();
        named(el, 'Pick a date').click();
        expect(el.querySelectorAll('input[type="date"]')).toHaveLength(1);
        const laterRow = named(el, 'Tomorrow').parentElement!;
        expect(laterRow.nextElementSibling!.querySelector('input[type="date"]')).not.toBeNull();
    });

    it('13. every folder button says File here, with the folder in its name; only the first suggestion is primary; an empty search says so', async () => {
        const { el } = open({ suggestions: undefined });
        const fileHere = buttons(el).filter((b) => b.textContent === 'File here');
        expect(fileHere.length).toBeGreaterThan(0);
        expect(fileHere[0].getAttribute('aria-label')).toContain('Scoring');
        const input = el.querySelector('.ai-organiser-filing-search input') as HTMLInputElement;
        input.value = 'zzz'; input.dispatchEvent(new Event('input'));
        // With no match the window offers (or refuses) a new folder in place of "No folder matches"
        expect(el.textContent).toContain('New folder');
        expect(el.textContent).not.toContain('No folder matches');
        input.value = 'acme'; input.dispatchEvent(new Event('input'));
        // The browser is folded, so the first list is the suggestions alone; one folder matches acme
        expect(buttons(el).filter((b) => b.textContent === 'File here').length).toBe(fileHere.length + 1);
        expect(fileHere.filter((b) => b.classList.contains('mod-cta'))).toHaveLength(1);
    });

    it('15. the trash question focuses Cancel, not Move to trash', async () => {
        const { el } = open();
        document.body.appendChild(el);
        named(el, 'Trash').click();
        await vi.waitFor(() => expect(named(el, 'Move to trash')).toBeDefined());
        expect(document.activeElement).toBe(named(el, 'Cancel'));
    });

    it('16. a trashed note offers Next in its notice, and does not open the next window by itself', async () => {
        fileNoteMock.mockResolvedValue({ ok: true, value: { kind: 'trashed' } });
        const next = vi.fn();
        const file = createTFile('0 Inbox/Scoring workshop.md') as TFile & { stat: unknown };
        file.stat = { ctime: 0, mtime: 0, size: 1 };
        planInput.mockReturnValue({ ...INPUT });
        const plugin = { t: getTranslations('en'), settings: {}, app: { vault: { getAbstractFileByPath: () => file, read: async () => 'text' } } };
        const modal = new FileNoteModal(plugin.app as never, plugin as never, file.path, { next });
        modal.open();
        const el = (modal as unknown as { contentEl: HTMLElement }).contentEl;
        named(el, 'Trash').click();
        await vi.waitFor(() => expect(named(el, 'Move to trash')).toBeDefined());
        named(el, 'Move to trash').click();
        await vi.waitFor(() => expect(notices).toHaveLength(1));
        expect(next).not.toHaveBeenCalled();
        const frag = notices[0] as DocumentFragment;
        expect(Array.from(frag.querySelectorAll('button')).some((b) => b.textContent === 'Next')).toBe(true);
    });

    it('9 and 10. says what stays on the list, and that earlier Google Tasks links stop working, only when true', async () => {
        standing.mockResolvedValue({ undecided: 3, sentTasks: true });
        const { el } = open({ undecidedActions: true });
        await flush();
        expect(el.textContent).toContain('3 actions are not reviewed yet. They stay on your list.');
        expect(el.textContent).toContain('Earlier Google Tasks links to this note will stop working');
        standing.mockResolvedValue({ undecided: 0, sentTasks: false });
        const again = open();
        await flush();
        expect(again.el.textContent).not.toContain('not reviewed yet');
        expect(again.el.textContent).not.toContain('Earlier Google Tasks');
    });
});

describe('a meeting with actions still open: clear them or review them from the filing window', () => {
    const DISMISSED = [{ sel: { row: { key: 'k1' } }, receipt: { rev: 2 } }];
    function service() {
        const calls: string[] = [];
        return {
            calls,
            holdReviewed: vi.fn((p: string) => { calls.push('hold ' + p); }),
            releaseReviewed: vi.fn(async (p: string[]) => { calls.push('release ' + p.join()); return { ok: true, value: { meetings: [], pending: 0 } }; }),
            clearMeeting: vi.fn(async (p: string) => { calls.push('clear ' + p); return { ok: true, value: DISMISSED }; }),
            undoDismissed: vi.fn(async () => { calls.push('undo'); return { ok: true, value: undefined }; }),
        };
    }
    const T = getTranslations('en');

    it('offers both only for a meeting with actions waiting', async () => {
        standing.mockResolvedValueOnce({ undecided: 2, sentTasks: false });
        const { el } = open({ undecidedActions: true }, service());
        await flush();
        expect(named(el, T.meetingPipeline.nothingToTrack)).toBeDefined();
        expect(named(el, T.filing.reviewThem)).toBeDefined();
        standing.mockResolvedValueOnce({ undecided: 0, sentTasks: false });
        const none = open({}, service());
        await flush();
        expect(named(none.el, T.meetingPipeline.nothingToTrack)).toBeUndefined();
        standing.mockResolvedValueOnce({ undecided: 2, sentTasks: false });
        const noPipeline = open({ undecidedActions: true });
        await flush();
        expect(named(noPipeline.el, T.meetingPipeline.nothingToTrack)).toBeUndefined();
    });

    it('clearing holds the mark, says so with Undo, and then offers Trash; Undo brings the actions and the block on Trash back', async () => {
        const s = service();
        standing.mockResolvedValueOnce({ undecided: 2, sentTasks: false });
        const { el } = open({ undecidedActions: true }, s);
        await flush();
        expect(named(el, 'Trash')).toBeUndefined();
        standing.mockResolvedValueOnce({ undecided: 0, sentTasks: false });
        named(el, T.meetingPipeline.nothingToTrack).click();
        await flush();
        expect(s.calls).toEqual(['hold 0 Inbox/Scoring workshop.md', 'clear 0 Inbox/Scoring workshop.md']);
        expect(el.textContent).toContain(T.filing.clearedHere);
        expect(named(el, 'Trash')).toBeDefined();
        expect(named(el, T.meetingPipeline.nothingToTrack)).toBeUndefined();
        standing.mockResolvedValueOnce({ undecided: 2, sentTasks: false });
        named(el, T.filing.undo).click();
        await flush();
        expect(s.undoDismissed).toHaveBeenCalledWith(DISMISSED);
        expect(named(el, 'Trash')).toBeUndefined();
        expect(el.textContent).not.toContain(T.filing.clearedHere);
        expect(named(el, T.meetingPipeline.nothingToTrack)).toBeDefined();
    });

    it('a choice lets go of the mark before it files, and closing does once', async () => {
        const s = service();
        standing.mockResolvedValueOnce({ undecided: 2, sentTasks: false });
        fileNoteMock.mockImplementation(async () => { s.calls.push('file'); return { ok: true, value: { kind: 'moved', receipt: { file: {}, from: 'a', to: 'b', later: null } } }; });
        const { el } = open({ undecidedActions: true }, s);
        await flush();
        standing.mockResolvedValueOnce({ undecided: 0, sentTasks: false });
        named(el, T.meetingPipeline.nothingToTrack).click();
        await flush();
        named(el, 'Archive').click();
        await vi.waitFor(() => expect(s.calls).toContain('file'));
        expect(s.calls.slice(2)).toEqual(['release 0 Inbox/Scoring workshop.md', 'file']);
        await flush();
        expect(s.releaseReviewed).toHaveBeenCalledTimes(1);
    });

    it('trash after a clear writes the mark before it asks, so the note is not found changed', async () => {
        const s = service();
        standing.mockResolvedValueOnce({ undecided: 1, sentTasks: false });
        const { el } = open({ undecidedActions: true }, s);
        await flush();
        standing.mockResolvedValueOnce({ undecided: 0, sentTasks: false });
        named(el, T.meetingPipeline.nothingToTrack).click();
        await flush();
        s.releaseReviewed.mockImplementation(async (p: string[]) => { s.calls.push('release ' + p.join()); noteText = 'aio-actions: reviewed'; return { ok: true, value: { meetings: [], pending: 0 } }; });
        named(el, 'Trash').click();
        await vi.waitFor(() => expect(el.textContent).toContain(T.filing.trashAsk));
        expect(s.calls.at(-1)).toBe('release 0 Inbox/Scoring workshop.md');
        fileNoteMock.mockResolvedValue({ ok: true, value: { kind: 'trashed' } });
        named(el, T.filing.trashConfirm).click();
        await vi.waitFor(() => expect(fileNoteMock).toHaveBeenCalled());
        const { buildSnapshot } = await import('../src/services/inboxSweep/noteSnapshot');
        const sent = fileNoteMock.mock.calls[0][1] as { to: { expectedHash: string } };
        expect(sent.to.expectedHash).toBe((await buildSnapshot('0 Inbox/Scoring workshop.md', 'aio-actions: reviewed', '')).contentHash);
    });

    it('closing while a clear runs lets go of the mark only after the clear is written', async () => {
        const s = service();
        let finish!: () => void;
        s.clearMeeting.mockImplementationOnce(() => new Promise((r) => { finish = () => { s.calls.push('clear done'); r({ ok: true, value: DISMISSED }); }; }) as never);
        standing.mockResolvedValueOnce({ undecided: 2, sentTasks: false });
        const { el, modal } = open({ undecidedActions: true }, s);
        await flush();
        named(el, T.meetingPipeline.nothingToTrack).click();
        await flush();
        modal.close();
        await flush();
        expect(s.releaseReviewed).not.toHaveBeenCalled();
        finish();
        await vi.waitFor(() => expect(s.releaseReviewed).toHaveBeenCalledTimes(1));
        expect(s.calls.indexOf('clear done')).toBeLessThan(s.calls.indexOf('release 0 Inbox/Scoring workshop.md'));
    });

    it('a refused clear says why and changes nothing; Review them opens the review on this meeting', async () => {
        const s = service();
        s.clearMeeting.mockResolvedValueOnce({ ok: false, error: 'meeting-actions-other-device' } as never);
        standing.mockResolvedValueOnce({ undecided: 2, sentTasks: false });
        const { el, modal } = open({ undecidedActions: true }, s);
        await flush();
        named(el, T.meetingPipeline.nothingToTrack).click();
        await flush();
        expect(el.querySelector('[role="status"]')!.textContent).not.toBe('');
        expect(named(el, 'Trash')).toBeUndefined();
        named(el, T.filing.reviewThem).click();
        expect(reviewOpened.at(-1)).toBe('0 Inbox/Scoring workshop.md');
        expect((modal as unknown as { closed: boolean }).closed).toBe(true);
    });
});

describe('spellings corrected in a meeting note', () => {
    const ID = '11111111-2222-4333-8444-555555555555';
    const PAIRS = [{ from: 'Kelvaro', to: 'Kalvero', count: 3 }, { from: 'Kelvero', to: 'Kalvero', count: 3 }, { from: 'Bruno', to: 'Carla', count: 1 }];
    function openMeeting(found: unknown[], remember = vi.fn(async () => ({ ok: true }))) {
        const file = createTFile('0 Inbox/Scoring workshop.md') as TFile & { stat: unknown };
        file.stat = { ctime: 0, mtime: 0, size: 1 };
        planInput.mockReturnValue(INPUT);
        const names = {
            presentNames: () => ['Bruno Lind'],
            // As the corrections list decides: a word in somebody's name is never corrected everywhere
            rememberable: (fixes: Array<{ from: string; to: string }>) => ({ rows: fixes.map((f) => ({ ...f, state: f.from === 'Bruno' ? 'name' : 'free' })), lines: [] }),
            remember,
        };
        const plugin = { t: getTranslations('en'), settings: {}, plaudImport: { processing: { editedSpellings: vi.fn(async () => found) }, names }, app: { vault: { getAbstractFileByPath: () => file, read: async () => noteText }, metadataCache: { getFileCache: () => ({ frontmatter: { 'aio-meeting-id': ID, 'aio-note-type': 'meeting' } }) } } };
        const modal = new FileNoteModal(plugin.app as never, plugin as never, file.path, {});
        modal.open();
        return { el: (modal as unknown as { contentEl: HTMLElement }).contentEl, remember, plugin, modal };
    }
    it('offers each wrong spelling as one button, leaves out a name, and remembers the one clicked', async () => {
        const { el, remember } = openMeeting(PAIRS);
        await flush();
        expect(el.textContent).toContain('Spellings you corrected');
        expect(el.textContent).toContain('3 places in this note');
        expect(el.textContent).not.toContain('Bruno');
        expect(el.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
        // Nothing is remembered until a button is clicked
        expect(remember).not.toHaveBeenCalled();
        named(el, 'Always correct Kelvero to Kalvero').click();
        await flush();
        expect(remember).toHaveBeenCalledTimes(1);
        expect(remember).toHaveBeenCalledWith([PAIRS[1]], new Set(['Kelvero']), ['Bruno Lind']);
        expect(el.textContent).toContain('Later meetings say Kalvero for Kelvero.');
        // The other stays on offer
        expect(named(el, 'Always correct Kelvaro to Kalvero').disabled).toBe(false);
        expect(el.textContent).not.toContain('Always correct Kelvero to Kalvero');
    });

    it('says so when one could not be remembered, and the button can be tried again', async () => {
        const { el } = openMeeting(PAIRS, vi.fn(async () => ({ ok: false, error: 'unknown' })));
        await flush();
        const button = named(el, 'Always correct Kelvaro to Kalvero');
        button.click();
        await flush();
        expect(el.textContent).toContain('Not remembered. The note is not affected.');
        expect(button.disabled).toBe(false);
    });

    it('a note gone since the window opened says it was not remembered', async () => {
        const { el, remember, plugin } = openMeeting(PAIRS);
        await flush();
        plugin.app.vault.getAbstractFileByPath = () => null as never;
        named(el, 'Always correct Kelvaro to Kalvero').click();
        await flush();
        expect(remember).not.toHaveBeenCalled();
        expect(el.textContent).toContain('Not remembered. The note is not affected.');
    });

    it('a redraw while one saves keeps it saving, and shows how it ended', async () => {
        let finish: (r: { ok: boolean }) => void = () => undefined;
        const remember = vi.fn(() => new Promise<{ ok: boolean }>((r) => { finish = r; }));
        const { el, modal } = openMeeting(PAIRS, remember as never);
        await flush();
        named(el, 'Always correct Kelvaro to Kalvero').click();
        await flush();
        (FileNoteModal.prototype as unknown as { drawSpellings: () => void }).drawSpellings.call(modal);
        expect(named(el, 'Always correct Kelvaro to Kalvero').disabled).toBe(true);
        named(el, 'Always correct Kelvaro to Kalvero').click();
        finish({ ok: true });
        await flush();
        expect(remember).toHaveBeenCalledTimes(1);
        expect(el.textContent).toContain('Later meetings say Kalvero for Kelvaro.');
    });

    it('with nothing corrected the window is as it was', async () => {
        const without = open().el.innerHTML;
        const { el } = openMeeting([]);
        await flush();
        expect(el.textContent).not.toContain('Spellings you corrected');
        const ids = (h: string): string => h.replace(/ai-organiser-name-\d+/g, 'id');
        expect(ids(el.innerHTML)).toBe(ids(without));
    });
});

describe('filing into a folder that does not exist yet', () => {
    function openWithVault(folders: string[], settings: Record<string, unknown> = {}) {
        const file = createTFile('0 Inbox/Scoring workshop.md') as TFile & { stat: unknown };
        file.stat = { ctime: 0, mtime: 0, size: 1 };
        planInput.mockReturnValue({ ...INPUT });
        const entries = new Map<string, unknown>([[file.path, file]]);
        const add = (path: string) => { const f = createTFolder(path); entries.set(path, f); (entries.get(path.slice(0, path.lastIndexOf('/'))) as { children: unknown[] } | undefined)?.children.push(f); return f; };
        folders.forEach(add);
        const made: string[] = [];
        const trashed: string[] = [];
        let loads = 0;
        const vault = {
            getAbstractFileByPath: (p: string) => entries.get(p) ?? null,
            getAllLoadedFiles: () => { loads++; return [...entries.values()]; },
            read: async () => noteText,
            createFolder: async (p: string) => { add(p); made.push(p); },
        };
        const fileManager = { trashFile: async (f: { path: string }) => { entries.delete(f.path); trashed.push(f.path); const parent = entries.get(f.path.slice(0, f.path.lastIndexOf('/'))) as { children: unknown[] } | undefined; if (parent) parent.children = parent.children.filter((c) => c !== f); } };
        const plugin = { t: getTranslations('en'), settings: { paraRoots: [{ path: '1 Projects', kind: 'projects' }], protectedFolders: [], sweepInboxFolders: ['0 Inbox'], laterFolder: '', feedsFolder: '', ...settings }, app: { vault, fileManager } };
        const modal = new FileNoteModal(plugin.app as never, plugin as never, file.path, {});
        modal.open();
        const el = (modal as unknown as { contentEl: HTMLElement }).contentEl;
        const type = (text: string): void => { const input = el.querySelector('.ai-organiser-filing-search input') as HTMLInputElement; input.value = text; input.dispatchEvent(new Event('input')); };
        return { el, type, made, trashed, entries, add, loads: () => loads };
    }
    const MOVED = { ok: true, value: { kind: 'moved', receipt: { file: {}, from: '0 Inbox/Scoring workshop.md', to: '1 Projects/Scoring/Phase two/x.md', later: null, renames: 0 } } };

    it('the new-folder row appears only when nothing matches, and marks the part that does not exist yet', () => {
        const { el, type } = openWithVault(['1 Projects', '1 Projects/Scoring']);
        type('acme');
        expect(el.querySelector('.ai-organiser-filing-new')).toBeNull();
        expect(el.textContent).not.toContain('New folder');
        type('1 Projects/Scoring/Phase two');
        const row = el.querySelector('.ai-organiser-filing-new')!;
        expect(row.textContent).toContain('New folder');
        expect(row.querySelector('.ai-organiser-filing-new-path')!.textContent).toBe('1 Projects/Scoring/Phase two');
        expect(row.querySelector('.ai-organiser-filing-new-part')!.textContent).toBe('Phase two');
        expect(named(el, 'Create and file here')).toBeDefined();
        // the existing folder's close match still lists first and has no new-folder row
        type('Scoring');
        expect(el.querySelector('.ai-organiser-filing-new')).toBeNull();
    });

    it('a refused path says why under the row and offers no button', () => {
        const { el, type } = openWithVault(['1 Projects']);
        type('Elsewhere/Thing');
        expect(el.querySelector('.ai-organiser-filing-new')!.textContent).toContain('not inside one of your main folders');
        expect(named(el, 'Create and file here')).toBeUndefined();
        const none = openWithVault(['1 Projects'], { paraRoots: [] });
        none.type('1 Projects/Thing');
        expect(none.el.textContent).toContain('none is set up yet');
        expect(named(none.el, 'Create and file here')).toBeUndefined();
    });

    it('Create and file here makes exactly the missing levels and files into the last', async () => {
        fileNoteMock.mockResolvedValue(MOVED);
        const { el, type, made } = openWithVault(['1 Projects', '1 Projects/Scoring']);
        type('1 Projects/Scoring/Phase two/Notes');
        named(el, 'Create and file here').click();
        await vi.waitFor(() => expect(notices).toHaveLength(1));
        expect(made).toEqual(['1 Projects/Scoring/Phase two', '1 Projects/Scoring/Phase two/Notes']);
        expect(fileNoteMock.mock.calls[0][1]).toEqual({ path: '0 Inbox/Scoring workshop.md', to: { type: 'move', folder: '1 Projects/Scoring/Phase two/Notes' } });
        expect((notices[0] as DocumentFragment).textContent).toContain('1 Projects/Scoring/Phase two/Notes');
    });

    it('a failed move removes the folders just made and says what to do', async () => {
        fileNoteMock.mockResolvedValue({ ok: false, error: 'filing-name-taken' });
        const { el, type, made, trashed } = openWithVault(['1 Projects']);
        type('1 Projects/A/B');
        named(el, 'Create and file here').click();
        await vi.waitFor(() => expect(trashed).toHaveLength(2));
        expect(made).toEqual(['1 Projects/A', '1 Projects/A/B']);
        expect(trashed).toEqual(['1 Projects/A/B', '1 Projects/A']);
        expect(el.querySelector('[role="status"]')!.textContent).toContain('already has a note with the same name');
    });

    /** The filing really puts the note in the new folder and the undo really takes it out, so cleanup can only come after the note left. */
    async function undoAfterFiling(prepare?: (v: ReturnType<typeof openWithVault>) => void) {
        const v = openWithVault(['1 Projects']);
        // The folder object is taken when the note goes in, because it leaves the vault once it is trashed
        let folder: { children: unknown[] } | undefined;
        const inside = (): { children: unknown[] } => (folder ??= v.entries.get('1 Projects/A/B') as { children: unknown[] });
        const note = createTFile('1 Projects/A/B/Scoring workshop.md');
        fileNoteMock.mockImplementation(async () => { inside().children.push(note); return MOVED; });
        vi.mocked(undoMove).mockImplementation(async () => { inside().children = inside().children.filter((c) => c !== note); return { ok: true, value: undefined } as never; });
        v.type('1 Projects/A/B');
        named(v.el, 'Create and file here').click();
        await vi.waitFor(() => expect(notices).toHaveLength(1));
        // Filed: the folder holds the note, and nothing has been removed
        expect(inside().children).toContain(note);
        expect(v.trashed).toEqual([]);
        prepare?.(v);
        (Array.from((notices[0] as DocumentFragment).querySelectorAll('button')).find((b) => b.textContent === 'Undo') as HTMLButtonElement).click();
        await vi.waitFor(() => expect(notices.length).toBeGreaterThanOrEqual(2));
        await flush();
        expect(inside().children).not.toContain(note);
        return v;
    }

    it('Undo puts the note back, then removes the folders this filing made while they are empty', async () => {
        const v = await undoAfterFiling();
        expect(undoMove).toHaveBeenCalledTimes(1);
        expect(v.trashed).toEqual(['1 Projects/A/B', '1 Projects/A']);
    });

    it('Undo keeps a folder that now holds something', async () => {
        const v = await undoAfterFiling((x) => { (x.entries.get('1 Projects/A/B') as { children: unknown[] }).children.push(createTFile('1 Projects/A/B/other.md')); });
        expect(v.trashed).toEqual([]);
        // The folders left behind are named, so the person can delete them
        const said = notices.map((n) => (n instanceof DocumentFragment ? n.textContent : String(n))).join('|');
        expect(said).toContain('The folder 1 Projects/A/B, 1 Projects/A could not be removed; you can delete it.');
    });

    it('a failed filing that cannot clean up says which folder is left', async () => {
        const v = openWithVault(['1 Projects']);
        fileNoteMock.mockImplementation(async () => { (v.entries.get('1 Projects/A') as { children: unknown[] }).children.push(createTFile('1 Projects/A/x.md')); return { ok: false, error: 'filing-failed' }; });
        v.type('1 Projects/A');
        named(v.el, 'Create and file here').click();
        await vi.waitFor(() => expect(notices).toHaveLength(1));
        expect(String(notices[0])).toContain('The folder 1 Projects/A could not be removed');
    });

    it('the vault is read once per window, not per keystroke, and the row shows the real spelling', () => {
        const v = openWithVault(['1 Projects', '1 Projects/Scoring']);
        v.type('1 projects/scoring/Fresh');
        v.type('1 projects/scoring/Fresher');
        v.type('1 projects/scoring/Freshest');
        expect(v.el.querySelector('.ai-organiser-filing-new-path')!.textContent).toBe('1 Projects/Scoring/Freshest');
        expect(v.loads()).toBe(1);
    });
});

describe('the folder browser under Other folder', () => {
    const TREE = ['10 Archive', '2 Areas', '2 Areas/Partners', '2 Areas/Partners/Acme', '2 Areas/Finance & IP', '2 Areas/Finance & IP/Tax'];
    const MOVED = { ok: true, value: { kind: 'moved', receipt: { file: {}, from: '0 Inbox/Scoring workshop.md', to: 'x', later: null, renames: 0 } } };
    const names = (el: HTMLElement): string[] => Array.from(el.querySelectorAll('.ai-organiser-filing-browse-name')).map((e) => e.textContent ?? '');
    const crumbs = (el: HTMLElement): string[] => Array.from(el.querySelectorAll('.ai-organiser-filing-crumb')).map((e) => e.textContent ?? '');
    const row = (el: HTMLElement, name: string): HTMLElement => Array.from(el.querySelectorAll<HTMLElement>('.ai-organiser-filing-browse-row')).find((r) => r.querySelector('.ai-organiser-filing-browse-name')!.textContent === name)!;
    const typeIn = (el: HTMLElement, text: string): void => { const i = el.querySelector('.ai-organiser-filing-search input') as HTMLInputElement; i.value = text; i.dispatchEvent(new Event('input')); };
    // Nothing suggested and no Archive: the browser starts unfolded
    const NOTHING_ELSE = { folders: [], archive: null };
    const openTree = (folders = TREE) => { offered = folders; return open(NOTHING_ELSE); };

    it('starts at Top with the roots, naturally sorted, each by its own name; the open control only where there are folders inside', () => {
        const { el } = openTree();
        expect(crumbs(el)).toEqual(['Top']);
        expect(names(el)).toEqual(['2 Areas', '10 Archive']);
        expect(row(el, '2 Areas').querySelector('[aria-label="Open 2 Areas"]')).not.toBeNull();
        expect(row(el, '10 Archive').querySelector('.ai-organiser-filing-open')).toBeNull();
        expect(el.querySelector('.ai-organiser-filing-new-here')).toBeNull();
    });

    it('opens down, files here at a level, and goes back up through the crumbs', async () => {
        fileNoteMock.mockResolvedValue(MOVED);
        const { el } = openTree();
        (row(el, '2 Areas').querySelector('.ai-organiser-filing-open') as HTMLButtonElement).click();
        expect(crumbs(el)).toEqual(['Top', '2 Areas']);
        // The folder itself first, then its children by their own names
        expect(names(el)).toEqual(['2 Areas', 'Finance & IP', 'Partners']);
        expect(named(el, 'File in 2 Areas')).toBeDefined();
        (row(el, 'Finance & IP').querySelector('.ai-organiser-filing-open') as HTMLButtonElement).click();
        expect(crumbs(el)).toEqual(['Top', '2 Areas', 'Finance & IP']);
        expect(named(el, 'File in Finance & IP').getAttribute('aria-label')).toBe('File in 2 Areas/Finance & IP');
        (el.querySelectorAll('.ai-organiser-filing-crumb')[1] as HTMLButtonElement).click();
        expect(crumbs(el)).toEqual(['Top', '2 Areas']);
        (el.querySelectorAll('.ai-organiser-filing-crumb')[0] as HTMLButtonElement).click();
        expect(names(el)).toEqual(['2 Areas', '10 Archive']);
        (row(el, '2 Areas').querySelector('.ai-organiser-filing-open') as HTMLButtonElement).click();
        (row(el, 'Partners').querySelectorAll('button')[1] as HTMLButtonElement).click();
        await vi.waitFor(() => expect(fileNoteMock).toHaveBeenCalled());
        expect(fileNoteMock.mock.calls[0][1].to).toEqual({ type: 'move', folder: '2 Areas/Partners' });
    });

    it('crumbs and rows are buttons', () => {
        const { el } = openTree();
        expect(Array.from(el.querySelectorAll('.ai-organiser-filing-crumb, .ai-organiser-filing-browse-row button')).every((b) => b.tagName === 'BUTTON')).toBe(true);
    });

    it('typing hides the browser and lists matches by full path; clearing brings it back at the same level', () => {
        const { el } = openTree();
        (row(el, '2 Areas').querySelector('.ai-organiser-filing-open') as HTMLButtonElement).click();
        typeIn(el, 'acme');
        expect(el.querySelector('.ai-organiser-filing-browser')!.children).toHaveLength(0);
        expect(el.textContent).toContain('2 Areas/Partners/Acme');
        typeIn(el, 'zzz');
        expect(el.textContent).toContain('New folder');
        typeIn(el, '');
        expect(crumbs(el)).toEqual(['Top', '2 Areas']);
        expect(el.querySelector('.ai-organiser-filing-search-list')!.children).toHaveLength(0);
    });

    it('a folder the list does not offer is never shown', () => {
        const { el } = openTree(['Open', 'Open/Sub']);
        expect(el.textContent).not.toContain('Secret');
        (row(el, 'Open').querySelector('.ai-organiser-filing-open') as HTMLButtonElement).click();
        expect(names(el)).toEqual(['Open', 'Sub']);
    });

    describe('folding', () => {
        const toggleOf = (el: HTMLElement) => el.querySelector('.ai-organiser-filing-search-toggle') as HTMLButtonElement;
        const browserOf = (el: HTMLElement) => el.querySelector('.ai-organiser-filing-browser') as HTMLElement;
        const openWithSuggestion = () => { offered = TREE; return open(); };

        it('is folded by default when a suggestion or the Archive is offered, and says so', () => {
            const { el } = openWithSuggestion();
            expect(toggleOf(el).getAttribute('aria-expanded')).toBe('false');
            expect(toggleOf(el).textContent).toBe('Browse folders');
            expect(browserOf(el).hidden).toBe(true);
            expect(el.querySelectorAll('.ai-organiser-filing-crumb')).toHaveLength(0);
            expect(el.querySelector('.ai-organiser-filing-search input')).not.toBeNull();
        });

        it('folded with only the Archive offered (no suggestion)', () => {
            offered = TREE;
            const { el } = open({ folders: [] });
            expect(toggleOf(el).getAttribute('aria-expanded')).toBe('false');
            expect(el.querySelectorAll('.ai-organiser-filing-crumb')).toHaveLength(0);
        });

        it('is unfolded when nothing else is offered', () => {
            const { el } = openTree();
            expect(toggleOf(el).getAttribute('aria-expanded')).toBe('true');
            expect(browserOf(el).hidden).toBe(false);
            expect(crumbs(el)).toEqual(['Top']);
        });

        it('the toggle opens and folds it, and aria-expanded follows', () => {
            const { el } = openWithSuggestion();
            toggleOf(el).click();
            expect(toggleOf(el).getAttribute('aria-expanded')).toBe('true');
            expect(crumbs(el)).toEqual(['Top']);
            toggleOf(el).click();
            expect(toggleOf(el).getAttribute('aria-expanded')).toBe('false');
            expect(browserOf(el).hidden).toBe(true);
            expect(el.querySelectorAll('.ai-organiser-filing-crumb')).toHaveLength(0);
        });

        it('search works while folded, and clearing restores the folded state', () => {
            const { el } = openWithSuggestion();
            typeIn(el, 'acme');
            expect(el.textContent).toContain('2 Areas/Partners/Acme');
            expect(el.querySelectorAll('.ai-organiser-filing-crumb')).toHaveLength(0);
            typeIn(el, '');
            expect(browserOf(el).hidden).toBe(true);
            expect(el.querySelectorAll('.ai-organiser-filing-crumb')).toHaveLength(0);
            expect(el.querySelector('.ai-organiser-filing-search-list')!.children).toHaveLength(0);
        });

        it('clearing restores the unfolded state the person had', () => {
            const { el } = openWithSuggestion();
            toggleOf(el).click();
            typeIn(el, 'acme');
            expect(toggleOf(el).getAttribute('aria-expanded')).toBe('true');
            expect(el.querySelectorAll('.ai-organiser-filing-crumb')).toHaveLength(0);
            typeIn(el, '');
            expect(crumbs(el)).toEqual(['Top']);
        });

        it('pressing the toggle while a search is typed clears it and opens the browser', () => {
            const { el } = openWithSuggestion();
            typeIn(el, 'acme');
            toggleOf(el).click();
            expect((el.querySelector('.ai-organiser-filing-search input') as HTMLInputElement).value).toBe('');
            expect(toggleOf(el).getAttribute('aria-expanded')).toBe('true');
            expect(crumbs(el)).toEqual(['Top']);
        });

        it('opening focuses the first browser row, folding returns focus to the toggle', () => {
            const { el } = openWithSuggestion();
            document.body.appendChild(el);
            try {
                toggleOf(el).click();
                expect(document.activeElement).toBe(el.querySelector('.ai-organiser-filing-browse-row button'));
                toggleOf(el).click();
                expect(document.activeElement).toBe(toggleOf(el));
            } finally { el.remove(); }
        });
    });

    describe('New folder here', () => {
        function vaultOpen() {
            const file = createTFile('0 Inbox/Scoring workshop.md') as TFile & { stat: unknown };
            file.stat = { ctime: 0, mtime: 0, size: 1 };
            planInput.mockReturnValue({ ...INPUT, suggestions: undefined });
            offered = ['1 Projects', '1 Projects/Scoring'];
            const entries = new Map<string, unknown>([[file.path, file]]);
            const made: string[] = [];
            const add = (path: string) => { entries.set(path, createTFolder(path)); };
            ['1 Projects', '1 Projects/Scoring'].forEach(add);
            const vault = { getAbstractFileByPath: (p: string) => entries.get(p) ?? null, getAllLoadedFiles: () => [...entries.values()], read: async () => noteText, createFolder: async (p: string) => { add(p); made.push(p); } };
            const plugin = { t: getTranslations('en'), settings: { paraRoots: [{ path: '1 Projects', kind: 'projects' }], protectedFolders: [], sweepInboxFolders: ['0 Inbox'], laterFolder: '', feedsFolder: '' }, app: { vault, fileManager: {} } };
            const modal = new FileNoteModal(plugin.app as never, plugin as never, file.path, {});
            modal.open();
            const el = (modal as unknown as { contentEl: HTMLElement }).contentEl;
            (el.querySelector('.ai-organiser-filing-search-toggle') as HTMLButtonElement).click();
            (row(el, '1 Projects').querySelector('.ai-organiser-filing-open') as HTMLButtonElement).click();
            return { el, made };
        }

        it('plans <current>/<name> and files through the existing new-folder path', async () => {
            fileNoteMock.mockResolvedValue(MOVED);
            const { el, made } = vaultOpen();
            const box = el.querySelector('.ai-organiser-filing-new-here')!;
            expect(box.textContent).toContain('New folder here');
            (box.querySelector('input') as HTMLInputElement).value = 'Phase two';
            named(el, 'Create and file here').click();
            await vi.waitFor(() => expect(fileNoteMock).toHaveBeenCalled());
            expect(made).toEqual(['1 Projects/Phase two']);
            expect(fileNoteMock.mock.calls[0][1].to).toEqual({ type: 'move', folder: '1 Projects/Phase two' });
        });

        it('a refused name says why and files nothing', () => {
            const { el, made } = vaultOpen();
            (el.querySelector('.ai-organiser-filing-new-here input') as HTMLInputElement).value = 'Scoring';
            named(el, 'Create and file here').click();
            const expected = formatGuidance(describeError(getTranslations('en'), 'new-folder-exists'));
            expect(expected).not.toBe('');
            expect(el.querySelector('.ai-organiser-filing-new-here [role="status"]')!.textContent).toBe(expected);
            expect(made).toEqual([]);
            expect(fileNoteMock).not.toHaveBeenCalled();
        });

        it('Enter in the name box submits, like the button', async () => {
            fileNoteMock.mockResolvedValue(MOVED);
            const { el, made } = vaultOpen();
            const input = el.querySelector('.ai-organiser-filing-new-here input') as HTMLInputElement;
            input.value = 'Phase two';
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
            await vi.waitFor(() => expect(fileNoteMock).toHaveBeenCalled());
            expect(made).toEqual(['1 Projects/Phase two']);
        });
    });
    describe('redraws', () => {
        const sizes = (modal: FileNoteModal) => { const m = modal as unknown as { cleanups: unknown[]; browserCleanups: unknown[]; buttons: unknown[] }; return [m.cleanups.length, m.browserCleanups.length, m.buttons.length]; };
        const crumbBtn = (el: HTMLElement, i: number) => el.querySelectorAll('.ai-organiser-filing-crumb')[i] as HTMLButtonElement;
        const openBtn = (el: HTMLElement, name: string) => row(el, name).querySelector('.ai-organiser-filing-open') as HTMLButtonElement;
        const openModal = () => {
            offered = TREE;
            return open(NOTHING_ELSE);
        };

        it('browsing down and up keeps the listener counts bounded', () => {
            const { el, modal } = openModal();
            openBtn(el, '2 Areas').click();
            const base = sizes(modal);
            for (let i = 0; i < 6; i++) {
                openBtn(el, 'Partners').click();
                crumbBtn(el, 1).click();
            }
            const after = sizes(modal);
            expect(after[0]).toBe(base[0]);
            expect(after[1]).toBe(base[1]);
            expect(after[2]).toBe(base[2]);
        });

        it('focus goes to the new level\'s first row going down, and to the row came from going up', () => {
            const { el } = openModal();
            document.body.appendChild(el);
            try {
                openBtn(el, '2 Areas').click();
                expect(document.activeElement).toBe(named(el, 'File in 2 Areas'));
                openBtn(el, 'Partners').click();
                expect(document.activeElement).toBe(named(el, 'File in Partners'));
                crumbBtn(el, 1).click();
                expect(document.activeElement).toBe(openBtn(el, 'Partners'));
                crumbBtn(el, 0).click();
                expect(document.activeElement).toBe(openBtn(el, '2 Areas'));
            } finally { el.remove(); }
        });
    });
});

describe('"Keep the recording"', () => {
    const entry = { meetingId: 'm1', kind: 'meeting', audioPath: 'a.m4a' };
    const openMeeting = (setting: string) => {
        const file = createTFile('0 Inbox/Scoring workshop.md') as TFile & { stat: unknown };
        file.stat = { ctime: 0, mtime: 0, size: 1 };
        planInput.mockReturnValue(INPUT);
        const plugin = {
            t: getTranslations('en'), settings: { recordingCleanup: setting }, plaudImport: { processing: { entries: () => [entry] } },
            app: { vault: { getAbstractFileByPath: () => file, read: async () => noteText }, metadataCache: { getFileCache: () => ({ frontmatter: { 'aio-meeting-id': 'm1' } }) } },
        };
        const modal = new FileNoteModal(plugin.app as never, plugin as never, file.path, {});
        modal.open();
        return (modal as unknown as { contentEl: HTMLElement }).contentEl;
    };

    it('is offered for a meeting with its recording', async () => {
        const el = openMeeting('unset');
        await flush();
        expect(el.querySelector('input[type="checkbox"]')?.parentElement?.textContent).toBe('Keep the recording');
    });

    it('is not there while the clean-up is off', async () => {
        const el = openMeeting('off');
        await flush();
        expect(el.querySelector('input[type="checkbox"]')).toBeNull();
        expect(el.textContent).not.toContain('Keep the recording');
    });
});
