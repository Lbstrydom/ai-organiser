// @vitest-environment happy-dom
/**
 * The Plaud list as the person sees it: ignoring (one row or every ticked row, said as local, never an import), what an import is doing, whether
 * the window may be closed, and opening the note under the name it has now.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        constructor(public app: unknown) {}
        setTitle(): void { /* not looked at */ }
        onOpen(): void { /* the window's own */ }
        open(): void { document.body.append(this.contentEl); this.onOpen(); }
    }
    class DomButton {
        buttonEl = document.createElement('button');
        constructor(el: HTMLElement) { el.append(this.buttonEl); }
        setButtonText(t: string): this { this.buttonEl.textContent = t; return this; }
        setDisabled(d: boolean): this { this.buttonEl.disabled = d; return this; }
        setCta(): this { return this; }
        onClick(f: () => void): this { this.buttonEl.addEventListener('click', f); return this; }
    }
    return { ...real, Modal: DomModal, ButtonComponent: DomButton };
});

import { en } from '../src/i18n/en';
import { err, ok } from '../src/core/result';
import { Notice, TFile } from 'obsidian';
import { PlaudPickerModal } from '../src/ui/modals/PlaudPickerModal';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { pageText as text } from './helpers/testUtils';

const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };
const control = (name: string): HTMLButtonElement[] => Array.from(document.body.querySelectorAll<HTMLButtonElement>(`button[data-control="${name}"]`));
const recs = ['a', 'b', 'c'].map((id) => ({ id, title: `Recording ${id}`, recorded: '2026-12-14', duration: '17s' }));

interface Over { entries?: Array<Record<string, unknown>>; handled?: unknown[]; files?: Record<string, number>; decline?: Promise<void>; busy?: number }
async function open(over: Over = {}) {
    const ignored = new Set<string>();
    const entries = over.entries ?? [];
    let emit = (): void => undefined;
    const openFile = vi.fn(async () => undefined);
    const openLinkText = vi.fn();
    const file = (path: string, size: number): TFile => Object.assign(Object.create(TFile.prototype) as TFile, { path, stat: { size, mtime: 0, ctime: 0 } });
    const app = { vault: { getAbstractFileByPath: (p: string) => (over.files && p in over.files ? file(p, over.files[p]) : null) }, workspace: { openLinkText, getLeaf: () => ({ openFile }) } };
    let busy = over.busy ?? 0;
    const service = {
        listNew: vi.fn(async () => busy-- > 0 ? err('plaud-busy') : ok({ rows: recs.filter((r) => !ignored.has(r.id)), hidden: recs.filter((r) => ignored.has(r.id)).map((r) => ({ id: r.id, entry: { ...r, state: 'declined', at: '' } })), handled: over.handled ?? [], check: [], duplicates: [], since: '2026-12-01', cut: false })),
        declineMany: vi.fn(async (list: Array<{ id: string }>) => { await over.decline; for (const r of list) ignored.add(r.id); return ok({ items: [] }); }),
        importMany: vi.fn(async (list: Array<{ id: string }>) => ok({ items: list.map((r) => ({ id: r.id, status: 'imported', path: 'Inbox/old.md' })) })),
    };
    const runtime = {
        service, subscribe: (f: () => void) => { emit = f; return () => undefined; }, prepare: async () => ok(undefined), recordNew: vi.fn(), checkStatus: () => ({ state: 'idle', code: null, at: null }),
        processingOn: () => false, processing: { entries: () => entries, enabled: () => true, pausedCode: null }, names: { isStarted: () => false, on: () => false, list: () => [] },
    };
    const modal = new PlaudPickerModal(app as never, { t: en, settings: {} } as never, runtime as never);
    modal.open();
    await flush();
    return { ...service, modal, entries, openFile, openLinkText, emit: () => emit() };
}

beforeEach(() => { installObsidianDomShims(); });
afterEach(() => { document.body.replaceChildren(); });

it('ignores every ticked row in one go, imports nothing, and lists them under Show ignored', async () => {
    const service = await open();
    expect(document.body.textContent).toContain('Nothing changes in Plaud.');
    expect(control('hide-ticked')[0].disabled).toBe(true);
    for (const i of [0, 2]) document.body.querySelectorAll<HTMLInputElement>('input[data-control="select"]')[i].click();
    expect(control('hide-ticked')[0].textContent).toBe('Ignore 2');
    control('hide-ticked')[0].click();
    await flush();
    expect(service.declineMany.mock.calls.map(([l]) => l.map((r) => r.id))).toEqual([['a', 'c']]);
    expect(service.importMany).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Show ignored');
    expect(document.body.querySelectorAll('input[data-control="select"]')).toHaveLength(1);
});

it('ignores only the row whose button was pressed, whatever is ticked', async () => {
    const service = await open();
    document.body.querySelectorAll<HTMLInputElement>('input[data-control="select"]')[0].click();
    control('hide')[1].click();
    await flush();
    expect(service.declineMany.mock.calls.map(([l]) => l.map((r) => r.id))).toEqual([['b']]);
});

const journal = (stage: string, notePath = 'Inbox/old.md') => ({ plaudId: 'a', meetingId: 'm', kind: 'meeting', notePath, audioPath: 'Audio/a.ogg', stage, attempts: 0, at: '' });

it('lets nothing else start on the rows while they are being ignored', async () => {
    let release = (): void => undefined;
    const w = await open({ decline: new Promise<void>((r) => { release = r; }) });
    document.body.querySelectorAll<HTMLInputElement>('input[data-control="select"]')[0].click();
    control('hide-ticked')[0].click();
    expect(control('import')[0].disabled).toBe(true);
    control('import')[0].click();
    control('hide')[0].click();
    release();
    await flush();
    expect(w.importMany).not.toHaveBeenCalled();
    expect(w.declineMany).toHaveBeenCalledTimes(1);
});

it('shows what an imported recording is doing, says the window may be closed, and opens the renamed note', async () => {
    const w = await open({ files: { 'Inbox/Budget meeting.md': 10, 'Audio/a.ogg': 5 } });
    expect(text()).not.toContain('You can close this window');
    document.body.querySelectorAll<HTMLInputElement>('input[data-control="select"]')[0].click();
    w.entries.push(journal('transcribing'));
    control('import')[0].click();
    await flush();
    const row = (): string => document.body.querySelector('.ai-organiser-plaud-list li')?.textContent ?? '';
    expect(row()).toContain('Transcribing');
    expect(row()).not.toContain('Open');
    expect(text()).toContain('You can close this window');

    w.entries[0] = journal('written', 'Inbox/Budget meeting.md');
    w.emit();
    expect(row()).toContain('Note ready');
    expect(row()).toContain('Audio saved in your vault');
    expect(text()).not.toContain('You can close this window');
    document.body.querySelector<HTMLAnchorElement>('a[data-control="open"]')!.click();
    await flush();
    expect(w.openFile.mock.calls.map(([f]: unknown[]) => (f as TFile).path)).toEqual(['Inbox/Budget meeting.md']);
    expect(w.openLinkText).not.toHaveBeenCalled();
});

it('never creates a note that is gone, and says for each recording whether its audio is in the vault', async () => {
    const handled = [{ audio: 'Audio/kept.ogg' }, { audio: 'Audio/gone.ogg' }, { audio: 'Audio/empty.ogg' }, { sidecar: 'T/words.md' }, { sidecar: 'Audio/kept.ogg', state: 'linked' }]
        .map((e, i) => ({ id: `h${i}`, entry: { state: 'imported', title: `H${i}`, recorded: '', duration: '', path: 'Inbox/gone.md', ...e } }));
    const w = await open({ handled, files: { 'Audio/kept.ogg': 9, 'Audio/empty.ogg': 0 } });
    const lines = Array.from(document.body.querySelectorAll('.ai-organiser-plaud-row-handled')).map((n) => /Audio saved|Audio not found|No audio/.exec(n.textContent ?? '')?.[0]);
    expect(lines).toEqual(['Audio saved', 'Audio not found', 'Audio not found', 'No audio', 'Audio saved']);
    expect(text()).toContain('never deletes anything in Plaud');
    document.body.querySelector<HTMLAnchorElement>('.ai-organiser-plaud-row-handled a')!.click();
    await flush();
    expect(w.openFile).not.toHaveBeenCalled();
    expect(w.openLinkText).not.toHaveBeenCalled();
    expect(Notice).toBeDefined();
});

it('waits for a check that is already running, then opens the list by itself; closing stops the wait', async () => {
    const w = await open({ busy: 2 });
    expect(text()).toContain('The list opens by itself');
    expect(control('again')).toHaveLength(0);
    await vi.waitFor(() => { expect(control('import')).toHaveLength(1); }, { timeout: 5000 });
    expect(w.listNew).toHaveBeenCalledTimes(3);

    const other = await open({ busy: 99 });
    other.modal.onClose();
    const asked = other.listNew.mock.calls.length;
    await new Promise((r) => setTimeout(r, 1300));
    expect(other.listNew).toHaveBeenCalledTimes(asked);
});

it('puts Import and Ignore right under the recordings, before the sections below them; Close stays last', async () => {
    const handled = [{ id: 'h0', entry: { state: 'imported', title: 'H0', recorded: '', duration: '', path: 'Inbox/h.md', sidecar: 'T/words.md' } }];
    const w = await open({ handled });
    // A hidden recording, with the hidden list shown, so every section below the recordings is on the page
    await w.modal['hideRows']([w.modal['rows'][0]]);
    await flush();
    const show = document.body.querySelector<HTMLInputElement>('input[data-control="show-hidden"]')!;
    show.click();
    await flush();
    const before = (a: Element, b: Element): boolean => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    const list = document.body.querySelector('ul.ai-organiser-plaud-list')!;
    const below = [show, ...Array.from(document.body.querySelectorAll('h4, details, .ai-organiser-plaud-row-handled'))];
    expect(below.length).toBeGreaterThan(2);
    for (const name of ['import', 'hide-ticked']) {
        const button = control(name)[0];
        expect(before(list, button), name).toBe(true);
        for (const section of below) expect(before(button, section), `${name} before ${section.textContent?.slice(0, 30)}`).toBe(true);
    }
    const close = control('close')[0];
    for (const n of [...below, control('import')[0]]) expect(before(n, close)).toBe(true);
});

it('says when a recording was cut, and what that can mean for the speakers', async () => {
    const split = { partCount: 2 };
    await open({ entries: [{ ...journal('transcribing'), split }] });
    expect(text()).toContain('Cut into 2 parts, so one voice may appear as two speakers.');
    document.body.replaceChildren();
    await open({ entries: [journal('transcribing')] });
    expect(text()).not.toContain('Cut into');
});

it('a timeout does not send the person to their provider and key', async () => {
    await open({ entries: [{ ...journal('failed'), failedStage: 'transcribing', code: 'plaud-process-transcribe-timeout' }] });
    expect(text()).toContain('took too long');
    expect(text()).not.toContain('Check your transcription provider');
});
