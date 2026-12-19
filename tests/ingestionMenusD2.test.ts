// @vitest-environment happy-dom
/** Cluster D follow-up: File this note only where it runs, the inbox request used up by the first draw, process-inbox only with its features. */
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

import { registerFilingCommands } from '../src/commands/filingCommands';
import { registerProcessCommands } from '../src/commands/processCommands';
import { menuProviders } from '../src/ui/pluginMenu';
import { planMenu, type MenuPorts } from '../src/ui/menuPlan';
import { ACTION_BY_ID } from '../src/core/actionRegistry';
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

const on = (extra: Record<string, unknown> = {}) => ({ ...DEFAULT_SETTINGS, noteFiling: true, sweepInboxFolders: ['Inbox'], featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'capture-inbox': true }, ...extra });
const filingPlugin = (settings: Record<string, unknown>) => {
    const plugin = { t: en, settings, addCommand: () => {}, app: {} };
    registerFilingCommands(plugin as never);
    return plugin;
};
const offered = (settings: Record<string, unknown>, path: string, kind: 'file' | 'editor', extension = 'md'): string[] => {
    const plugin = filingPlugin(settings);
    const file = { path, extension };
    return menuProviders(plugin).flatMap((p) => p({ kind, file, editor: {}, selection: '' } as never)).map((c) => c.id);
};

describe('File this note is offered only where it runs', () => {
    it('inside an inbox folder, for a meeting note or a plain note, from the file list and the editor', () => {
        for (const kind of ['file', 'editor'] as const) expect(offered(on(), 'Inbox/M.md', kind)).toEqual(['file-note']);
    });
    it('not outside the inbox folders, not for a file that is not Markdown, not with filing off', () => {
        for (const kind of ['file', 'editor'] as const) {
            expect(offered(on(), 'Projects/M.md', kind)).toEqual([]);
            expect(offered(on(), 'Inbox/a.pdf', kind, 'pdf')).toEqual([]);
            expect(offered(on({ noteFiling: false }), 'Inbox/M.md', kind)).toEqual([]);
        }
    });
    const ports = (contributions: MenuPorts['contributions']): MenuPorts => ({
        kind: 'file', facts: new Set<MenuFact>(['meeting', 'note']), isOpenFile: false, contributions, commandReady: () => true, acceptsFile: () => true,
        offered: () => true, label: (d) => d.id, runOnFile: vi.fn(), runOnOpen: vi.fn(), runCommand: vi.fn(),
    });
    const item = { id: 'file-note', title: 'File this note', icon: 'folder-input', priority: 'ranked' as const, run: () => {} };
    it('a filed meeting note has the same top items as with filing off; one in the inbox gets File this note second', () => {
        const outside = planMenu(ports([]));
        expect(outside.top.map((a) => a.id)).toEqual(['review-meeting-actions', 'copy-meeting-actions', 'export-meeting-docx', 'regenerate-meeting-summary']);
        expect(outside.groups.flatMap((g) => g.onItem.map((a) => a.id))).not.toContain('file-note');
        expect(planMenu(ports([item])).top.map((a) => a.id)).toEqual(['review-meeting-actions', 'file-note', 'copy-meeting-actions', 'export-meeting-docx']);
    });
    it('the action is bound to its contribution, and Ctrl+P keeps it', () => {
        expect(ACTION_BY_ID.get('file-note')!.menu).toMatchObject({ group: 'tasks', scope: 'item', boundOnly: true });
    });
});

describe('process-inbox is a command only with a feature that feeds it', () => {
    const ids = (flags: Record<string, boolean>): string[] => {
        const got: string[] = [];
        registerProcessCommands({ t: en, settings: { ...DEFAULT_SETTINGS, featureFlags: flags }, addCommand: (c: { id: string }) => { got.push(c.id); } } as never);
        return got;
    };
    it('absent with only Plaud import or AI workspaces, present with the capture inbox or the sweep', () => {
        for (const f of ['plaud-import', 'ai-workspaces']) { expect(ids({ [f]: true })).toContain('open-process'); expect(ids({ [f]: true })).not.toContain('process-inbox'); }
        for (const f of ['capture-inbox', 'inbox-sweep']) expect(ids({ [f]: true })).toContain('process-inbox');
    });
});

describe('the inbox request is used up by the first draw', () => {
    const base = { groups: [{ group: 'meetings' as const, items: [{ sourceId: 'm', group: 'meetings' as const, title: 'M', actions: ['open' as const], route: { type: 'meeting-review' as const, path: 'm.md' } }] }], newRecordings: 0, processing: 0, reading: 0, signedOut: false };
    const withStrip = { ...base, inbox: { meetings: 0, captures: 2, other: 1 } };
    const empty = { ...base, inbox: { meetings: 0, captures: 0, other: 0 } };
    const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
    async function setup(first: WaitingRead) {
        let current = first;
        const store = new WaitingStore({ read: () => Promise.resolve(current), timers: { set: (fn) => { fn(); return 1; }, clear: () => undefined } });
        const settings = { ...DEFAULT_SETTINGS, featureFlags: { 'capture-inbox': true } };
        const view = new ProcessView({} as never, { t: getTranslations('en'), waitingStore: store, settings } as never);
        await view.onOpen();
        await flush();
        const el = (view as unknown as { contentEl: HTMLElement }).contentEl;
        return { view, el, next: async (r: WaitingRead) => { current = r; store.request({ immediate: true }); await flush(); } };
    }
    it('an empty inbox says so for the request, and a later refresh with a strip does not scroll or take the focus', async () => {
        const scroll = vi.fn();
        (HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = scroll;
        const { view, el, next } = await setup(empty);
        view.showInbox();
        expect(el.textContent).toContain(en.process.inboxEmpty);
        await next(withStrip);
        expect(el.querySelector('.ai-organiser-process-inbox')).not.toBeNull();
        expect(el.textContent).not.toContain(en.process.inboxEmpty);
        expect(scroll).not.toHaveBeenCalled();
    });
    it('a request before the first snapshot is used up by the first completed draw', async () => {
        const scroll = vi.fn();
        (HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = scroll;
        const { view, next } = await setup(withStrip);
        scroll.mockClear();
        view.showInbox();
        expect(scroll).toHaveBeenCalledTimes(1);
        await next(withStrip);
        expect(scroll).toHaveBeenCalledTimes(1);
    });
});
