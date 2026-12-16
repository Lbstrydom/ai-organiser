// @vitest-environment happy-dom
/** Ignoring recordings from the Plaud list: one row or every ticked row, said as local, and never an import. */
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
const control = (name: string): HTMLButtonElement[] => Array.from(document.body.querySelectorAll<HTMLButtonElement>(`button[data-control="${name}"]`));
const recs = ['a', 'b', 'c'].map((id) => ({ id, title: `Recording ${id}`, recorded: '2026-12-14', duration: '17s' }));

async function open() {
    const ignored = new Set<string>();
    const service = {
        listNew: vi.fn(async () => ok({ rows: recs.filter((r) => !ignored.has(r.id)), hidden: recs.filter((r) => ignored.has(r.id)).map((r) => ({ id: r.id, entry: { ...r, state: 'declined', at: '' } })), handled: [], check: [], duplicates: [], since: '2026-12-01', cut: false })),
        declineMany: vi.fn(async (list: Array<{ id: string }>) => { for (const r of list) ignored.add(r.id); return ok({ items: [] }); }),
        importMany: vi.fn(),
    };
    const runtime = {
        service, subscribe: () => () => undefined, prepare: async () => ok(undefined), recordNew: vi.fn(), checkStatus: () => ({ state: 'idle', code: null, at: null }),
        processingOn: () => false, processing: { entries: () => [], enabled: () => false, pausedCode: null }, names: { isStarted: () => false, on: () => false, list: () => [] },
    };
    new PlaudPickerModal({} as never, { t: en, settings: {} } as never, runtime as never).open();
    await flush();
    return service;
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
