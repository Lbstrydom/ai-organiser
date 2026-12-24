/**
 * One note, one answer: the real commands, the real providers and the real plan, asked by right-click in the list, right-click in the
 * text, the full window behind "Search all actions", the star icon and the hotkey, on a computer and on a phone. Also: nothing is read to
 * build a menu, whatever the note's length.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Platform, TFile } from 'obsidian';

const shown = vi.hoisted(() => ({ menus: [] as unknown[] }));
vi.mock('obsidian', async (importOriginal) => {
    const { FakeMenu: Fake } = await import('./helpers/fakeMenu');
    return { ...await importOriginal<typeof import('obsidian')>(), Menu: class extends Fake { constructor() { super(); shown.menus.push(this); } } };
});

// The window itself is not drawn; what it is given for this context is kept
const given = vi.hoisted(() => ({ context: undefined } as { context?: { items: { id: string; title: string; run: () => void }[] } }));
vi.mock('../src/ui/modals/CommandPickerModal', async (importOriginal) => ({
    ...await importOriginal<typeof import('../src/ui/modals/CommandPickerModal')>(),
    buildCommandCategories: (_t: unknown, _run: unknown, _pins: unknown, options: { context?: typeof given.context }) => { given.context = options.context; return []; },
    CommandPickerModal: class { open(): void { /* not drawn */ } },
}));

import { inert } from './helpers/inert';
import AIOrganiserPlugin from '../src/main';
import { registerCommands } from '../src/commands/index';
import { ACTION_BY_ID, actionName } from '../src/core/actionRegistry';
import { FEATURE_REGISTRY } from '../src/core/features';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { TextMarks } from '../src/services/textMarks';
import { showRibbonMenu } from '../src/ui/pluginMenu';
import { FakeMenu, type FakeItem } from './helpers/fakeMenu';

const MEETING = { 'aio-meeting-id': '11111111-2222-4333-8444-555555555555', 'aio-note-type': 'meeting', 'aio-actions': 'pending' };
const VIDEO = 'https://www.youtube.com/watch?v=abc123def45';
const LONG = 'Some words of a long note.\n'.repeat(200_000);

const over = (own: object, base: unknown): never => new Proxy(own, { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : (base as Record<string | symbol, unknown>)[k]) }) as never;

interface Note { path: string; fm?: Record<string, unknown>; text?: string; sections?: string[] }

function world(notes: Note[], open: string | null, vaultSize = 0) {
    const base = inert();
    const files = new Map<string, { file: TFile; note: Note }>();
    const add = (note: Note): void => {
        const name = note.path.split('/').pop()!;
        const file = Object.assign(new TFile(), { path: note.path, name, basename: name.replace(/\.\w+$/, ''), extension: name.split('.').pop()!, stat: { size: (note.text ?? '').length, mtime: 1, ctime: 1 } });
        files.set(note.path, { file, note });
    };
    notes.forEach(add);
    for (let i = 0; i < vaultSize; i++) add({ path: `Vault/${i}.md`, text: 'x' });
    const openFile = open ? files.get(open)!.file : null;
    const reads = { read: vi.fn(async () => ''), cachedRead: vi.fn(async () => ''), getValue: vi.fn(() => files.get(open ?? '')?.note.text ?? '') };
    let selection = '';
    const lines = (files.get(open ?? '')?.note.text ?? '').split('\n');
    const editor = { getSelection: () => selection, somethingSelected: () => selection !== '', getCursor: () => ({ line: 0, ch: 0 }), getLine: (i: number) => lines[i] ?? '', lineCount: () => lines.length, getValue: reads.getValue };
    const view = { file: openFile, editor, getMode: () => 'source' };
    const handlers: Record<string, (...a: unknown[]) => void> = {};
    const commands: Record<string, unknown> = {};
    const workspace = over({
        getActiveFile: () => openFile, activeEditor: openFile ? { file: openFile, editor } : null, getMostRecentLeaf: () => ({ view }), getActiveViewOfType: () => (openFile ? view : null),
        on: (name: string, fn: (...a: unknown[]) => void) => { handlers[name] = fn; return {}; },
    }, base);
    const all = [...files.values()].map((f) => f.file);
    const vault = over({ read: reads.read, cachedRead: reads.cachedRead, on: () => ({}), getMarkdownFiles: () => all, getFiles: () => all, getAbstractFileByPath: (p: string) => files.get(p)?.file ?? null }, base);
    const metadataCache = over({
        on: () => ({}), getFirstLinkpathDest: () => null,
        getFileCache: (f: TFile) => { const n = files.get(f.path)!.note; return { frontmatter: n.fm, sections: (n.sections ?? ['yaml', 'paragraph']).map((type) => ({ type })) }; },
    }, base);
    const settings = {
        ...DEFAULT_SETTINGS, sweepInboxFolders: ['Inbox'], noteFiling: true, weeklyRhythm: true, tasksListId: 'list', peopleNotesFolder: 'People',
        meetingDocuments: true, meetingNoteChanges: true, meetingReadWhole: true, featureFlags: Object.fromEntries(FEATURE_REGISTRY.map((f) => [f.id, true])),
    };
    const textMarks = new TextMarks();
    // A note that is open was read when it was opened
    if (openFile) textMarks.remember(openFile, files.get(open!)!.note.text ?? '');
    const names = over({ namesWaitFor: () => false, wanted: () => false, meetingOf: () => null }, base);
    const own = Object.assign(Object.create(AIOrganiserPlugin.prototype) as object, {
        t: en, settings, textMarks, vectorStore: {}, plaudImport: over({ names }, base), registerEvent: () => {}, addRibbonIcon: () => ({}),
        app: over({ workspace, vault, metadataCache, commands: { commands } }, base),
        addCommand: (c: { id: string }) => { commands[`ai-organiser:${c.id}`] = c; return c; },
    });
    const plugin = over(own, base) as unknown as AIOrganiserPlugin;
    registerCommands(plugin);
    const file = (path: string) => files.get(path)!.file;
    /** The titles above the first separator of the cascade, after the search on the star icon. */
    const rowsOf = (m: FakeMenu, from = 0): string[] => { const t = m.titles().slice(from); const end = t.indexOf('—'); return end < 0 ? t : t.slice(0, end); };
    const listedAfter = (open: () => void) => { delete given.context; open(); return (given as { context?: { items: { id: string; title: string; run: () => void }[] } }).context?.items ?? []; };
    const inFull = (m: FakeMenu) => listedAfter(() => (m.items[0] as FakeItem).sub!.item(en.pluginMenu.searchAll).click!());
    return {
        reads,
        select: (text: string) => { selection = text; },
        list: (path: string) => { const m = new FakeMenu(); handlers['file-menu'](m, file(path), 'file-explorer-context-menu'); return rowsOf((m.items[0] as FakeItem).sub!); },
        text: () => { const m = new FakeMenu(); handlers['editor-menu'](m, editor, { file: openFile }); return rowsOf((m.items[0] as FakeItem).sub!); },
        star: () => { showRibbonMenu(plugin, plugin.menuDeps(), { currentTarget: null } as never, false); return rowsOf(shown.menus[shown.menus.length - 1] as FakeMenu, 2); },
        searchAll: (path: string) => { const m = new FakeMenu(); handlers['file-menu'](m, file(path), 'file-explorer-context-menu'); return inFull(m); },
        searchAllFromText: () => { const m = new FakeMenu(); handlers['editor-menu'](m, editor, { file: openFile }); return inFull(m); },
        phone: (path: string) => { const m = new FakeMenu(); handlers['file-menu'](m, file(path), 'more-options'); return listedAfter(() => (m.items[0] as FakeItem).click!()); },
        hotkey: () => listedAfter(() => plugin.openCommandPicker()),
        star4phone: () => listedAfter(() => showRibbonMenu(plugin, plugin.menuDeps(), { currentTarget: null } as never, true)),
        file,
    };
}

const NOTES: Note[] = [
    { path: 'Projects/Plan.md', fm: { 'aio-role': 'project' }, text: 'Plan of the work' },
    { path: 'Projects/Talk.md', fm: { 'aio-role': 'project' }, text: `Worth a look\n[Watch](${VIDEO})` },
    { path: 'Meetings/Team.md', fm: MEETING, text: 'Notes' },
    { path: 'Inbox/Team.md', fm: MEETING, text: 'Notes' },
    { path: 'Inbox/Idea.md', text: 'An idea' },
    { path: 'Inbox/Video.md', text: `Worth a look\n${VIDEO}` },
    { path: 'Inbox/Call.md', fm: { 'aio-for-meeting': true }, text: '', sections: [] },
    { path: 'People/A Person.md', text: 'Works on the harbour' },
    { path: 'Empty.md', text: '', sections: [] },
    { path: 'Note.md', text: 'An ordinary note' },
    { path: 'Long.md', text: LONG },
];
const titles = (xs: readonly { title: string }[]) => xs.map((x) => x.title);
vi.stubGlobal('activeDocument', { visibilityState: 'hidden' });
const mobile = Platform as { isMobile: boolean };
afterEach(() => { mobile.isMobile = false; });

describe('the same note gives the same rows from every way in', () => {
    it.each(NOTES.map((n) => n.path))('%s', (path) => {
        const w = world(NOTES, path);
        const rows = w.list(path);
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.length).toBeLessThanOrEqual(5);
        expect(w.text()).toEqual(rows);
        expect(w.star()).toEqual(rows);
        const full = titles(w.searchAll(path));
        expect(full.slice(0, rows.length)).toEqual(rows);
        expect(titles(w.hotkey())).toEqual(full);
        // A click on a line with a link puts the look at that link first; nothing else differs
        const fromText = titles(w.searchAllFromText());
        expect([...fromText].sort()).toEqual([...full].sort());
        expect(fromText).toContain(actionName(en, 'narrate-note'));
        expect(full).toContain(actionName(en, 'narrate-note'));
        expect(new Set(full).size).toBe(full.length);
        expect(rows.some((r) => r === actionName(en, 'file-note'))).toBe(path.startsWith('Inbox/') && path !== 'Inbox/Call.md');
    });
    it.each(NOTES.map((n) => n.path))('on a phone: %s', (path) => {
        mobile.isMobile = true;
        const w = world(NOTES, path);
        const three = w.phone(path).map((x) => x.id);
        expect(three.length).toBeGreaterThan(0);
        expect(w.hotkey().map((x) => x.id)).toEqual(three);
        expect(w.star4phone().map((x) => x.id)).toEqual(three);
        if (/Team/.test(path)) expect(three[0]).toBe('share-meeting');
        for (const id of three) expect(ACTION_BY_ID.get(id)?.platform, id).not.toBe('desktop');
    });
    it('marked text gives the actions on that text, from the click, the star and the hotkey', () => {
        const w = world(NOTES, 'Note.md');
        w.select('some words');
        const rows = w.text();
        expect(rows[0]).toBe(en.contextMenu.askAI);
        expect(w.star()).toEqual(rows);
        expect(titles(w.hotkey()).slice(0, rows.length)).toEqual(rows);
    });
    it('a click on the line with a link puts the quick look at that link first; the other rows keep their order', () => {
        const w = world([{ path: 'Video.md', text: VIDEO }], 'Video.md');
        const rows = w.list('Video.md');
        const peek = w.text()[0];
        expect(peek).toBe(en.contextMenu.quickPeek);
        expect(w.text().slice(1)).toEqual(rows.filter((r) => r !== actionName(en, 'quick-peek')).slice(0, 4));
    });
    it('nothing open: the hotkey lists nothing for this context', () => {
        expect(world(NOTES, null).hotkey()).toEqual([]);
    });
});

/** What each of these notes must offer while another note is open. */
const RUNS_CLOSED: Record<string, string[]> = {
    'Projects/Plan.md': ['make-google-task'], 'Projects/Talk.md': ['make-google-task'], 'Long.md': ['make-google-task'], 'People/A Person.md': ['make-google-task'],
    'Meetings/Team.md': ['share-meeting'], 'Inbox/Team.md': ['share-meeting', 'file-note'], 'Inbox/Call.md': [],
    'Inbox/Idea.md': ['file-note', 'make-google-task'], 'Inbox/Video.md': ['file-note', 'make-google-task'], 'Empty.md': ['new-meeting-note'],
};

describe('a note that is not open', () => {
    it('gets the action itself, not the note that is open', async () => {
        const w = world(NOTES, 'Note.md');
        w.searchAll('Inbox/Idea.md').find((x) => x.id === 'make-google-task')!.run();
        await vi.waitFor(() => expect(w.reads.read).toHaveBeenCalled());
        expect(w.reads.read.mock.calls).toEqual([[w.file('Inbox/Idea.md')]]);
    });
    it.each(NOTES.map((n) => n.path).filter((p) => p !== 'Note.md'))('%s shows only what runs on it, in the same order as when it is open', (path) => {
        const closed = world(NOTES, 'Note.md').list(path);
        const open = world(NOTES, path).list(path);
        const summarise = actionName(en, 'smart-summarize');
        expect(closed).not.toContain(summarise);
        for (const id of RUNS_CLOSED[path]) expect(closed, id).toContain(actionName(en, id));
        // What only its text can tell is not known before it was opened once; everything else keeps its place
        if (!/Video|Talk/.test(path)) expect(open.filter((r) => closed.includes(r))).toEqual(closed.filter((r) => open.includes(r)));
    });
});

describe('a menu opens at once', () => {
    it('in a vault of 5,000 notes, on a note of 5 MB, nothing is read and it takes no noticeable time', () => {
        const w = world(NOTES, 'Long.md', 5000);
        w.list('Long.md'); // the first one also warms up the code
        const start = performance.now();
        for (let i = 0; i < 5; i++) { w.list('Long.md'); w.text(); w.hotkey(); w.list('Inbox/Team.md'); }
        expect((performance.now() - start) / 20).toBeLessThan(100);
        for (const spy of Object.values(w.reads)) expect(spy).not.toHaveBeenCalled();
    });
});
