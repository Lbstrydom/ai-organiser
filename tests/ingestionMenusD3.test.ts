// @vitest-environment happy-dom
/**
 * Flow D real-app faults. happy-dom has no layout, so these pin what is saved, restored and focused, not pixel positions:
 * the real-app check covers where the page actually stops.
 */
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

import { QUIET_PORTS } from './helpers/quietPorts';
import { registerFilingCommands } from '../src/commands/filingCommands';
import { registerPlaudImportCommands } from '../src/commands/plaudImportCommands';
import { menuProviders } from '../src/ui/pluginMenu';
import { planMenu, type MenuPorts } from '../src/ui/menuPlan';
import type { MenuFact } from '../src/core/menuGroups';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { ProcessView } from '../src/ui/views/ProcessView';
import { WaitingStore, type WaitingRead } from '../src/services/process/waitingStore';
import { getTranslations } from '../src/i18n';
import { en } from '../src/i18n/en';

type Opts = { text?: string; cls?: string; attr?: Record<string, string> };
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
proto.createEl = function (this: HTMLElement, tag: string, o: Opts = {}) { const e = document.createElement(tag); if (o.text) e.textContent = o.text; if (o.cls) e.className = o.cls; for (const [k, v] of Object.entries(o.attr ?? {})) e.setAttribute(k, v); this.appendChild(e); return e; };
proto.createDiv = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('div', o); };
proto.empty = function (this: HTMLElement) { this.replaceChildren(); };
proto.addClass = function (this: HTMLElement, c: string) { this.classList.add(c); };
(globalThis as unknown as { activeDocument: Document }).activeDocument = document;

describe('File this note takes its place among the rows, with what the providers really offer', () => {
    const id = '11111111-2222-4333-8444-555555555555';
    const settings = (noteFiling: boolean) => ({ ...DEFAULT_SETTINGS, noteFiling, sweepInboxFolders: ['Inbox'], meetingReadWhole: true, meetingNoteChanges: true, featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'plaud-import': true, 'capture-inbox': true } });
    const top = (path: string, fm: Record<string, unknown>, noteFiling = true, facts: MenuFact[] = ['meeting', 'actions-pending', 'note', ...(path.startsWith('Inbox/') ? ['inbox' as const] : [])]): string[] => {
        const file = { path, extension: 'md' };
        const plugin = { t: en, settings: settings(noteFiling), addCommand: () => {}, registerEvent: () => {}, meetingActions: {}, plaudImport: { names: { wanted: () => false, meetingOf: () => id } }, app: { workspace: { onLayoutReady: () => undefined }, vault: { on: () => ({}) }, metadataCache: { on: () => ({}), getFileCache: () => ({ frontmatter: fm }) } } };
        registerPlaudImportCommands(plugin as never);
        registerFilingCommands(plugin as never);
        const contributions = menuProviders(plugin).flatMap((p) => p({ kind: 'file', file, editor: {}, selection: '' } as never));
        const ports: MenuPorts = { ...QUIET_PORTS, kind: 'file', facts: new Set(facts), isOpenFile: false, contributions, commandReady: () => true, acceptsFile: () => false, offered: () => true, label: (d) => d.id, marked: false, touch: false, canOpenFor: () => false, runOpening: vi.fn(), runOnFile: vi.fn(), runOnOpen: vi.fn(), runCommand: vi.fn() };
        return planMenu(ports).top.map((a) => a.id);
    };
    const meeting = { 'aio-meeting-id': id, 'aio-note-type': 'meeting' };
    it('a meeting note in the inbox: review, update, share, file', () => {
        expect(top('Inbox/M.md', meeting)).toEqual(['review-meeting-actions', 'update-meeting-note', 'share-meeting', 'file-note']);
    });
    it('a meeting note outside the inbox, and filing off, are not offered it', () => {
        const before = ['review-meeting-actions', 'update-meeting-note', 'share-meeting'];
        expect(top('Projects/M.md', meeting)).toEqual(before);
        expect(top('Inbox/M.md', meeting, false)).toEqual(before);
    });
    it('a plain note in the inbox still gets File this note', () => {
        expect(top('Inbox/N.md', {}, true, ['note', 'inbox'])).toContain('file-note');
    });
});

describe('a redraw keeps the scroll place and the focus', () => {
    const base = (rows: number): WaitingRead => ({
        groups: [{ group: 'meetings', items: Array.from({ length: rows }, (_, i) => ({ sourceId: `m${i}`, group: 'meetings' as const, title: `M${i}`, actions: ['open' as const], route: { type: 'meeting-review' as const, path: `m${i}.md` } })) }],
        newRecordings: 0, processing: 0, reading: 0, signedOut: false, inbox: { meetings: 0, captures: 2, other: 1 },
    });
    const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
    async function setup(first: WaitingRead) {
        let current = first;
        const store = new WaitingStore({ read: () => Promise.resolve(current), timers: { set: (fn) => { fn(); return 1; }, clear: () => undefined } });
        const settings = { ...DEFAULT_SETTINGS, featureFlags: { 'capture-inbox': true } };
        const view = new ProcessView({} as never, { t: getTranslations('en'), waitingStore: store, settings } as never);
        await view.onOpen();
        await flush();
        const el = (view as unknown as { contentEl: HTMLElement }).contentEl;
        document.body.appendChild(el);
        return { view, el, next: async (r: WaitingRead) => { current = r; store.request({ immediate: true }); await flush(); } };
    }
    const heading = (el: HTMLElement) => el.querySelector<HTMLElement>('.ai-organiser-process-inbox-heading')!;
    it('keeps the place the page was scrolled to', async () => {
        const { el, next } = await setup(base(3));
        el.scrollTop = 530;
        await next(base(3));
        expect(el.scrollTop).toBe(530);
    });
    it('keeps the focus on the inbox heading, restored without moving the page', async () => {
        const { el, next } = await setup(base(3));
        heading(el).focus();
        const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus');
        await next(base(3));
        expect(document.activeElement).toBe(heading(el));
        expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
        focusSpy.mockRestore();
    });
    it('the request still wins: it scrolls to the strip and takes the focus once, and a later redraw does not repeat it', async () => {
        const scroll = vi.fn();
        (HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = scroll;
        const { view, el, next } = await setup(base(3));
        el.scrollTop = 900;
        scroll.mockClear();
        view.showInbox();
        expect(scroll).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(heading(el));
        await next(base(3));
        // The redraw only keeps the heading in view; it does not scroll to the strip again.
        expect(scroll.mock.calls.filter((c) => (c[0] as { block: string }).block === 'start')).toHaveLength(1);
        expect(document.activeElement).toBe(heading(el));
    });
});
