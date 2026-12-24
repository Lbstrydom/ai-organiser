// @vitest-environment happy-dom
/** Start a note for a call, and say it is done: one press each. Invented names. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
const said = vi.hoisted(() => ({ notices: [] as string[], picked: vi.fn(), answered: vi.fn(), created: [] as string[] }));
vi.mock('obsidian', async (orig) => ({ ...(await orig<typeof import('obsidian')>()), Notice: class { constructor(m: string) { said.notices.push(m); } } }));
vi.mock('../src/ui/modals/PickActionModal', () => ({ PickActionModal: class { constructor(_a: unknown, _t: string, options: unknown[]) { said.picked(options); } open(): void { /* shown */ } } }));
vi.mock('../src/ui/modals/MeetingDocumentsModal', () => ({ openMeetingDocuments: vi.fn() }));
vi.mock('../src/services/meetingPipeline/join/placeholderAnswer', () => ({ answerForMeeting: async (_p: unknown, f: { path: string }, b: boolean) => { said.answered(f.path, b); return { ok: true, value: undefined }; } }));

import { MarkdownView, TFile } from 'obsidian';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { registerMeetingButtons, registerMeetingJoin } from '../src/commands/meetingJoinCommands';

const NOW = new Date(2026, 11, 22, 10, 2).getTime();
const file = (path: string, ctime = NOW): TFile => Object.assign(new TFile(), { path, basename: path.split('/').pop()!.replace('.md', ''), extension: 'md', stat: { ctime, mtime: ctime, size: 1 } });

function world(o: { on?: boolean; fm?: Record<string, unknown>; embeds?: string[]; here?: string[]; active?: TFile; taken?: string[]; inbox?: string[] } = {}) {
    const active = o.active ?? file('Inbox/Untitled.md');
    const buttons: Array<{ icon: string; title: string; run: () => void }> = [];
    const view = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, { file: active, addAction: (icon: string, title: string, run: () => void) => { buttons.push({ icon, title, run }); return document.createElement('a'); }, editor: { setCursor: vi.fn(), lastLine: () => 4, focus: vi.fn() } });
    const files = new Map([[active.path, active], ...(o.taken ?? []).map((p): [string, TFile] => [p, file(p)])]);
    const commands = new Map<string, { checkCallback(c: boolean): boolean }>();
    const ribbon: Array<() => void> = [];
    const opened = vi.fn();
    const leaf = { view, openFile: async (f: TFile) => { opened(f.path); } };
    const on = vi.fn(() => ({}));
    const plugin = {
        t: en, settings: { ...DEFAULT_SETTINGS, meetingDocuments: o.on !== false, sweepInboxFolders: o.inbox ?? ['Inbox'], featureFlags: { 'plaud-import': true } }, plaudImport: null,
        registerEvent: vi.fn(), register: vi.fn(), addCommand: (c: { id: string; checkCallback(x: boolean): boolean }) => commands.set(c.id, c), addRibbonIcon: (_i: string, _t: string, run: () => void) => ribbon.push(run),
        app: {
            workspace: { on, getLeavesOfType: () => [leaf], getActiveFile: () => active, getLeaf: () => leaf, onLayoutReady: (f: () => void) => f() },
            metadataCache: { on, getFileCache: (f: TFile) => (f.path === active.path ? { frontmatter: o.fm, embeds: (o.embeds ?? []).map((link) => ({ link })) } : {}), getFirstLinkpathDest: (l: string) => (o.here?.includes(l) ? file(l) : null) },
            vault: {
                on, getMarkdownFiles: () => [...files.values()], getAbstractFileByPath: (p: string) => files.get(p) ?? null, getFileByPath: (p: string) => files.get(p) ?? null,
                adapter: { exists: async () => false }, create: async (p: string, text: string) => { files.set(p, file(p)); said.created.push(p, text); },
            },
            loadLocalStorage: () => null, saveLocalStorage: () => undefined,
        },
    };
    registerMeetingJoin(plugin as never);
    registerMeetingButtons(plugin as never);
    return { buttons, commands, ribbon, opened, view };
}
const later = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(20); };
beforeEach(() => { vi.useFakeTimers({ now: NOW }); said.notices.length = 0; said.created.length = 0; said.picked.mockReset(); said.answered.mockReset(); });

describe('done', () => {
    it('one press marks the note and says what of it is here and what is not', async () => {
        const w = world({ embeds: ['a.png', 'b.png', 'c.png'], here: ['a.png', 'b.png'] });
        expect(w.buttons.map((b) => b.icon)).toEqual(['check']);
        w.buttons[0].run();
        await later();
        expect(said.answered).toHaveBeenCalledWith('Inbox/Untitled.md', true);
        expect(said.picked).not.toHaveBeenCalled();
        expect(said.notices).toEqual(['Done. This note waits for its meeting. 2 pictures or files here. 1 is not on this device yet and comes with the next sync.']);
    });
    it('a note without files says just that', async () => {
        world().buttons[0].run();
        await later();
        expect(said.notices).toEqual([en.meetingJoin.done]);
    });
    it('stands in the header of a marked note at any age, and of an unmarked one only on its first day', () => {
        const old = file('Inbox/Old.md', NOW - 3 * 86_400_000);
        expect(world({ active: old }).buttons).toHaveLength(0);
        expect(world({ active: old, fm: { 'aio-for-meeting': true } }).buttons).toHaveLength(1);
        expect(world({ fm: { 'aio-for-meeting': false } }).buttons).toHaveLength(0);
        expect(world({ active: file('Notes/Untitled.md') }).buttons).toHaveLength(0);
    });
});

describe('start a meeting note', () => {
    it('makes a marked note named by the time and opens it for typing', async () => {
        const w = world();
        w.ribbon[0]();
        await later();
        expect(said.created).toEqual(['Inbox/Meeting 2026-12-22 10-02.md', '---\naio-for-meeting: true\n---\n\n']);
        expect(w.opened).toHaveBeenCalledWith('Inbox/Meeting 2026-12-22 10-02.md');
        expect(w.view.editor.focus).toHaveBeenCalled();
    });
    it('takes the next name when that one is there', async () => {
        world({ taken: ['Inbox/Meeting 2026-12-22 10-02.md'] }).ribbon[0]();
        await later();
        expect(said.created[0]).toBe('Inbox/Meeting 2026-12-22 10-02 2.md');
    });
    it('without an inbox folder it says what to do', async () => {
        const w = world({ inbox: [] });
        w.ribbon[0]();
        await later();
        expect(said.created).toEqual([]);
        expect(said.notices[0]).toContain('Choose an inbox folder');
    });
});

it('off: no button, no side bar icon, no command', () => {
    const w = world({ on: false });
    expect([w.buttons.length, w.ribbon.length, w.commands.get('new-meeting-note')?.checkCallback(true), w.commands.get('note-for-meeting')?.checkCallback(true)]).toEqual([0, 0, false, false]);
});
