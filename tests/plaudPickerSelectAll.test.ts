// @vitest-environment happy-dom
/** The Select all box of the Plaud list: tri-state, only rows an import would accept, in step with manual ticks. */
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
import { ok } from '../src/core/result';
import { PlaudPickerModal } from '../src/ui/modals/PlaudPickerModal';
import { installObsidianDomShims } from './helpers/obsidianDom';

const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };
const recs = ['a', 'b', 'c', 'd'].map((id) => ({ id, title: `Recording ${id}`, recorded: '2026-12-14', duration: '17s' }));
const rowBoxes = (): HTMLInputElement[] => Array.from(document.body.querySelectorAll<HTMLInputElement>('input[data-control="select"]'));
const header = (): HTMLInputElement => document.body.querySelector<HTMLInputElement>('input[data-control="select-all"]')!;
const importBtn = (): HTMLButtonElement => document.body.querySelector<HTMLButtonElement>('button[data-control="import"]')!;

async function open(failFirst = false, rows = recs) {
    const service = {
        listNew: vi.fn(async () => ok({ rows, hidden: [], handled: [], check: [], duplicates: [], since: '2026-12-01', cut: false })),
        importMany: vi.fn(async (list: Array<{ id: string }>) => ok({ items: list.map((r) => ({ id: r.id, status: r.id === 'a' && failFirst ? 'failed' : 'imported', code: 'plaud-import-failed', path: 'Inbox/x.md' })) })),
    };
    const runtime = {
        service, subscribe: () => () => undefined, prepare: async () => ok(undefined), recordNew: vi.fn(), checkStatus: () => ({ state: 'idle', code: null, at: null }),
        processingOn: () => false, processing: { entries: () => [], enabled: () => true, pausedCode: null }, names: { isStarted: () => false, on: () => false, list: () => [] },
    };
    const app = { vault: { getAbstractFileByPath: () => null }, workspace: {} };
    new PlaudPickerModal(app as never, { t: en, settings: {} } as never, runtime as never).open();
    await flush();
    return service;
}

beforeEach(() => { installObsidianDomShims(); });
afterEach(() => { document.body.replaceChildren(); });

it('is a labelled checkbox that starts unticked', async () => {
    await open();
    expect(header().checked).toBe(false);
    expect(header().indeterminate).toBe(false);
    expect(header().closest('label')?.textContent).toBe('Select all');
    expect(header().getAttribute('aria-checked')).toBe('false');
});

it('ticks every row, then clears them', async () => {
    await open();
    header().click();
    expect(rowBoxes().every((b) => b.checked)).toBe(true);
    expect(header().checked).toBe(true);
    expect(header().getAttribute('aria-checked')).toBe('true');
    expect(importBtn().textContent).toBe('Import 4');
    header().click();
    expect(rowBoxes().some((b) => b.checked)).toBe(false);
    expect(importBtn().disabled).toBe(true);
});

it('shows mixed when some rows are ticked by hand, and completes the rest on a click', async () => {
    await open();
    rowBoxes()[1].click();
    expect(header().indeterminate).toBe(true);
    expect(header().getAttribute('aria-checked')).toBe('mixed');
    header().click();
    expect(rowBoxes().every((b) => b.checked)).toBe(true);
    rowBoxes()[0].click();
    expect(header().indeterminate).toBe(true);
    for (const i of [1, 2, 3]) rowBoxes()[i].click();
    expect(header().checked).toBe(false);
    expect(header().indeterminate).toBe(false);
});

it('hands the ticked ids to the import', async () => {
    const service = await open();
    header().click();
    importBtn().click();
    await flush();
    expect(service.importMany.mock.calls[0][0].map((r: { id: string }) => r.id)).toEqual(['a', 'b', 'c', 'd']);
});

it('leaves out rows that are already imported, and ticks a failed one again', async () => {
    const service = await open(true);
    rowBoxes()[0].click();
    rowBoxes()[1].click();
    importBtn().click();
    await flush();
    // a failed (can retry), b imported (checkbox disabled), c and d untouched
    expect(rowBoxes().map((b) => b.disabled)).toEqual([false, true, false, false]);
    header().click();
    expect(rowBoxes().map((b) => b.checked)).toEqual([true, false, true, true]);
    importBtn().click();
    await flush();
    expect(service.importMany.mock.calls[1][0].map((r: { id: string }) => r.id)).toEqual(['a', 'c', 'd']);
});

it('is not drawn when there is nothing to tick', async () => {
    await open(false, []);
    expect(document.body.querySelector('input[data-control="select-all"]')).toBeNull();
});
