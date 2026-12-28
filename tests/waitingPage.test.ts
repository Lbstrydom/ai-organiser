// @vitest-environment happy-dom
/** The waiting page draws the store's snapshot: groups, one button per row, "Show more" per group with the focus on the first new row. */
import { describe, it, expect, vi } from 'vitest';

vi.mock('obsidian', async () => {
    const m = await import('./mocks/obsidian');
    class DomItemView {
        contentEl: HTMLElement = document.createElement('div');
        constructor(public leaf: unknown) {}
        register(): void { /* no-op */ }
        registerEvent(): void { /* no-op */ }
    }
    return { ...m, ItemView: DomItemView };
});

import { ProcessView } from '../src/ui/views/ProcessView';
import { WaitingStore, type WaitingRead } from '../src/services/process/waitingStore';
import { getTranslations } from '../src/i18n';
import type { ProcessItem } from '../src/services/process/processProjection';
import { microtasks as flush } from './helpers/testUtils';

// Obsidian's element helpers, as the real app adds them to every element.
type Opts = { text?: string; cls?: string; attr?: Record<string, string> };
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
proto.createEl = function (this: HTMLElement, tag: string, o: Opts = {}) { const e = document.createElement(tag); if (o.text) e.textContent = o.text; if (o.cls) e.className = o.cls; for (const [k, v] of Object.entries(o.attr ?? {})) e.setAttribute(k, v); this.appendChild(e); return e; };
proto.createDiv = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('div', o); };
proto.empty = function (this: HTMLElement) { this.replaceChildren(); };
proto.addClass = function (this: HTMLElement, c: string) { this.classList.add(c); };

(globalThis as unknown as { activeDocument: Document }).activeDocument = document;

const meeting = (i: number): ProcessItem => ({ sourceId: `m${i}`, group: 'meetings', title: `Meeting ${i}`, actions: ['reviewActions', 'open'], route: { type: 'meeting-review', path: `m${i}.md` } });

async function open(read: WaitingRead) {
    const store = new WaitingStore({ read: () => Promise.resolve(read), timers: { set: (fn) => { fn(); return 1; }, clear: () => undefined } });
    const plugin = { t: getTranslations('en'), waitingStore: store, settings: {} };
    const view = new ProcessView({} as never, plugin as never);
    await view.onOpen();
    await flush();
    return { view, el: (view as unknown as { contentEl: HTMLElement }).contentEl, store };
}
/** The list a heading names (by aria-labelledby, never an aria-label that Obsidian shows as a hint box). */
const listNamed = (el: HTMLElement, name: string): HTMLElement => {
    const heading = Array.from(el.querySelectorAll('h4')).find((h) => (h.textContent ?? '').startsWith(name))!;
    const list = el.querySelector<HTMLElement>(`ul[aria-labelledby="${heading.id}"]`)!;
    expect(list.hasAttribute('aria-label')).toBe(false);
    return list;
};
const base = { newRecordings: 0, processing: 0, reading: 0, signedOut: false };

describe('the waiting page', () => {
    it('lists each meeting as an item of a list named Meetings, with Review actions as the main button', async () => {
        const { el } = await open({ groups: [{ group: 'meetings', items: [meeting(1), meeting(2)] }], ...base });
        const list = listNamed(el, 'Meetings');
        expect(list.querySelectorAll('li')).toHaveLength(2);
        expect(list.querySelector('li button')!.textContent).toBe('Review');
    });

    it('120 meetings: 50 drawn, then "Show 50 more", then the rest; focus lands on the first new row', async () => {
        const { el } = await open({ groups: [{ group: 'meetings', items: Array.from({ length: 120 }, (_, i) => meeting(i)) }], ...base });
        document.body.appendChild(el);
        expect(el.querySelectorAll('li')).toHaveLength(50);
        const more = (): HTMLButtonElement => el.querySelector('button.ai-organiser-process-more') as HTMLButtonElement;
        expect(more().textContent).toBe('Show 50 more');
        more().click();
        expect(el.querySelectorAll('li')).toHaveLength(100);
        expect(document.activeElement).toBe(el.querySelectorAll('li')[50].querySelector('button'));
        expect(more().textContent).toBe('Show 20 more');
        more().click();
        expect(el.querySelectorAll('li')).toHaveLength(120);
        expect(el.querySelector('button.ai-organiser-process-more')).toBeNull();
    });

    it('every group has its own limit, so a long group never hides a later one', async () => {
        const handback = (i: number): ProcessItem => ({ sourceId: `h${i}`, group: 'handbacks', title: `H${i}`, actions: ['review'], route: { type: 'handback', path: `h${i}.md` } });
        const { el } = await open({ groups: [{ group: 'meetings', items: Array.from({ length: 80 }, (_, i) => meeting(i)) }, { group: 'handbacks', items: [handback(1)] }], ...base });
        expect(listNamed(el, 'AI hand-backs').querySelectorAll('li')).toHaveLength(1);
    });

    it('a group that could not be read says so while the others show', async () => {
        const { el } = await open({ groups: [{ group: 'meetings', items: [meeting(1)] }, { group: 'captures', items: [], error: 'unknown' }], ...base });
        expect(el.textContent).toContain('Captures to review');
        expect(el.textContent).toContain('could not be read');
        expect(el.querySelectorAll('li')).toHaveLength(1);
        expect(el.textContent).not.toContain('Nothing is waiting');
    });

    it('nothing waiting says so; recordings being made into notes are a muted line', async () => {
        const { el } = await open({ groups: [{ group: 'meetings', items: [] }], ...base, processing: 2 });
        expect(el.textContent).toContain('Nothing is waiting for you.');
        expect(el.textContent).toContain('Making 2 recordings into notes');
    });

    it('the first read says Looking…', () => {
        const store = new WaitingStore({ read: () => new Promise<WaitingRead>(() => undefined), timers: { set: () => 1, clear: () => undefined } });
        const view = new ProcessView({} as never, { t: getTranslations('en'), waitingStore: store, settings: {} } as never);
        void view.onOpen();
        expect((view as unknown as { contentEl: HTMLElement }).contentEl.textContent).toContain('Looking…');
    });
});

describe('focus survives a new snapshot', () => {
    it('a button that has the focus keeps it on the same row after the page is drawn again', async () => {
        const { el, store } = await open({ groups: [{ group: 'meetings', items: [meeting(1), meeting(2)] }], ...base });
        document.body.appendChild(el);
        const second = el.querySelectorAll('li')[1].querySelector('button') as HTMLButtonElement;
        second.focus();
        store.request({ immediate: true });
        await flush();
        const now = document.activeElement as HTMLElement;
        expect(now.dataset.waitingKey).toBe('meetings|m2|0');
    });
});

describe('two pages open at once', () => {
    it('a refresh never moves the focus into the page the person is not using', async () => {
        const a = await open({ groups: [{ group: 'meetings', items: [meeting(1)] }], ...base });
        const b = await open({ groups: [{ group: 'meetings', items: [meeting(1)] }], ...base });
        document.body.append(a.el, b.el);
        (a.el.querySelector('li button') as HTMLButtonElement).focus();
        b.store.request({ immediate: true });
        await flush();
        expect(a.el.contains(document.activeElement)).toBe(true);
        expect(b.el.contains(document.activeElement)).toBe(false);
    });
});

describe('the trash sign on Notes to file', () => {
    const toFile: ProcessItem = { sourceId: 'n', group: 'filing', title: 'Bake sale', actions: ['file', 'open'], route: { type: 'file-note', path: 'Inbox/n.md' }, path: 'Inbox/n.md' };

    it('stands last on a row that can be filed, as a sign with a name, and never on the main button', async () => {
        const { el } = await open({ groups: [{ group: 'filing', items: [toFile] }], ...base });
        const buttons = Array.from(el.querySelectorAll('li button'));
        expect(buttons.map((b) => b.textContent)).toEqual(['File', 'Open', '']);
        const trash = buttons[2];
        expect([trash.getAttribute('aria-label'), trash.classList.contains('mod-cta')]).toEqual(['Trash', false]);
    });

    it('is not on a meeting whose actions are not decided', async () => {
        const { el } = await open({ groups: [{ group: 'meetings', items: [meeting(1)] }], ...base });
        expect(el.querySelector('.ai-organiser-row-trash')).toBeNull();
    });
});
