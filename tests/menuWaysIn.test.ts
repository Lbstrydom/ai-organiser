/**
 * One note, one answer: the real commands, the real providers and the real plan, asked by right-click in the list, right-click in the
 * text, the full window behind its last row and the hotkey, on a computer and on a phone. Also: nothing is read to
 * build a menu, whatever the note's length.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as obsidian from 'obsidian';
import { Platform, TFile, TFolder } from 'obsidian';

const shown = vi.hoisted(() => ({ menus: [] as unknown[] }));
vi.mock('obsidian', async (importOriginal) => {
    const { FakeMenu: Fake } = await import('./helpers/fakeMenu');
    return { ...await importOriginal<typeof import('obsidian')>(), Menu: class extends Fake { constructor() { super(); shown.menus.push(this); } } };
});

// What really runs, on which file, and which note is the open one at that moment
const ran = vi.hoisted(() => ({ calls: [] as { id: string; target: { kind: string; file?: unknown }; open: unknown }[], real: false }));
vi.mock('../src/services/actionRunner', async (importOriginal) => {
    const real = await importOriginal<typeof import('../src/services/actionRunner')>();
    return { ...real, runAction: (plugin: never, id: string, target: never, ctx: never) => {
        if (ran.real) { real.runAction(plugin, id, target, ctx); return; }
        ran.calls.push({ id, target, open: (plugin as { app: { workspace: { getActiveFile: () => unknown } } }).app.workspace.getActiveFile() });
    } };
});

// The window itself is not drawn; what it is given for this context is kept
const given = vi.hoisted(() => ({ context: undefined } as { aiNeed?: (id: string) => string | null; execute?: (id: string) => void; context?: { items: { id: string; title: string; run: () => void }[] } }));
vi.mock('../src/ui/modals/CommandPickerModal', () => ({ CommandPickerModal: class { open(): void { /* not drawn */ } } }));
vi.mock('../src/ui/fullWindow/windowModel', async (importOriginal) => ({
    ...await importOriginal<typeof import('../src/ui/fullWindow/windowModel')>(),
    buildWindow: (input: { execute: (id: string) => void; context?: typeof given.context; aiNeed?: typeof given.aiNeed }) => { given.context = input.context; given.aiNeed = input.aiNeed; given.execute = input.execute; return {}; },
}));

// The window that says what an action needs is not drawn; what it is given is kept
const offers = vi.hoisted(() => ({ shown: [] as { state: () => Promise<unknown>; run: () => void; hide: () => Promise<boolean> }[] }));
vi.mock('../src/ui/modals/MenuOfferModal', () => ({ MenuOfferModal: class { constructor(_app: unknown, _t: unknown, private readonly offer: never) {} open(): void { offers.shown.push(this.offer); } } }));

// These windows get the path of the note they are about
const filed = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock('../src/ui/modals/FileNoteModal', () => ({ FileNoteModal: class { constructor(_app: unknown, _plugin: unknown, path: string) { filed.paths.push(path); } open(): void { /* not drawn */ } } }));
vi.mock('../src/ui/modals/MeetingNoteChangesModal', () => ({ openMeetingNoteChanges: (_plugin: unknown, _service: unknown, path: string) => { filed.paths.push(path); } }));

import { inert } from './helpers/inert';
import AIOrganiserPlugin from '../src/main';
import { registerProtectedFolders } from '../src/commands/protectedFolderCommands';
import { registerCommands } from '../src/commands/index';
import { ACTION_BY_ID, ACTIONS, actionName } from '../src/core/actionRegistry';
import { FEATURE_REGISTRY } from '../src/core/features';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import type { PickerContextItem } from '../src/ui/fullWindow/windowModel';
import { prepareActionSearch, searchActions } from '../src/ui/modals/commandPickerViewModel';
import { rowNameKey } from '../src/core/menuNames';
import type { MenuFact } from '../src/core/menuGroups';
import { LINK_NOTE_MAX_SIZE, TextMarks } from '../src/services/textMarks';
import { collectContributions, fileTarget, menuProviders, planForTarget } from '../src/ui/pluginMenu';
import { ACTION_TARGET_HANDLERS } from '../src/services/actionRunner';
import { MarkdownView } from 'obsidian';
import type { AiFacts } from '../src/services/aiJobs';
import type { MenuPlan } from '../src/ui/menuPlan';
import { APPROVED, APPROVED_OTHER } from './fixtures/shortMenuRows';
import { FakeMenu, type FakeItem } from './helpers/fakeMenu';

const MEETING = { 'aio-meeting-id': '11111111-2222-4333-8444-555555555555', 'aio-note-type': 'meeting', 'aio-actions': 'pending' };
const VIDEO = 'https://www.youtube.com/watch?v=abc123def45';
const LONG = 'Some words of a long note.\n'.repeat(200_000);

/** What the AI can do in this test; null is "not known". */
const ai = vi.hoisted(() => ({ facts: null as unknown }));

const over = (own: object, base: unknown): never => new Proxy(own, { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : (base as Record<string | symbol, unknown>)[k]) }) as never;

interface Note { path: string; headings?: string[]; fm?: Record<string, unknown>; text?: string; sections?: string[] }

function world(notes: Note[], open: string | null, vaultSize = 0) {
    const base = inert();
    /** How often the open note was asked for, by any way, and which files were looked at. */
    const looks = { n: 0, at: new Set<string>() };
    const files = new Map<string, { file: TFile; note: Note }>();
    const add = (note: Note): void => {
        const name = note.path.split('/').pop()!;
        const file: TFile = new Proxy(Object.assign(new TFile(), { path: note.path, name, basename: name.replace(/\.\w+$/, ''), extension: name.split('.').pop()!, stat: { size: (note.text ?? '').length, mtime: 1, ctime: 1 } }), { get: (t, k) => { looks.at.add(note.path); return Reflect.get(t, k) as unknown; } });
        files.set(note.path, { file, note });
    };
    notes.forEach(add);
    for (let i = 0; i < vaultSize; i++) add({ path: `Vault/${i}.md`, text: 'x' });
    let openFile = open ? files.get(open)!.file : null;
    const reads = { read: vi.fn(async () => ''), cachedRead: vi.fn(async () => ''), getValue: vi.fn(() => files.get(open ?? '')?.note.text ?? '') };
    let selection = '';
    const lines = (files.get(open ?? '')?.note.text ?? '').split('\n');
    const editor = { getSelection: () => selection, somethingSelected: () => selection !== '', getCursor: () => ({ line: 0, ch: 0 }), setCursor: () => {}, scrollTo: () => {}, getLine: (i: number) => lines[i] ?? '', lineCount: () => lines.length, getValue: reads.getValue };
    const view = Object.assign(new (MarkdownView as unknown as new () => object)(), { file: openFile, editor, getMode: () => 'source' });
    const leaf = { view, loadIfDeferred: async () => {}, getViewState: () => ({ state: { file: view.file?.path } }), openFile: async (f: TFile) => { openFile = f; view.file = f; } };
    const handlers: Record<string, (...a: unknown[]) => void> = {};
    const commands: Record<string, unknown> = {};
    const executed: string[] = [];
    const workspace = over({
        getActiveFile: () => { looks.n++; return openFile; }, get activeEditor() { looks.n++; return openFile ? { file: openFile, editor } : null; }, getMostRecentLeaf: () => { looks.n++; return leaf; }, getLeavesOfType: () => [leaf], getLeaf: () => leaf, setActiveLeaf: () => {}, getActiveViewOfType: () => { looks.n++; return openFile ? view : null; },
        on: (name: string, fn: (...a: unknown[]) => void) => { handlers[name] = fn; return {}; },
    }, base);
    const all = [...files.values()].map((f) => f.file);
    const vault = over({ read: reads.read, cachedRead: reads.cachedRead, on: () => ({}), getMarkdownFiles: () => all, getFiles: () => all, getAbstractFileByPath: (p: string) => files.get(p)?.file ?? null }, base);
    const metadataCache = over({
        on: () => ({}), getFirstLinkpathDest: () => null,
        getFileCache: (f: TFile) => { const n = files.get(f?.path)?.note ?? { path: '' } as Note; return { frontmatter: n.fm, headings: n.headings?.map((heading) => ({ heading, level: 2 })), sections: (n.sections ?? ['yaml', 'paragraph']).map((type) => ({ type })) }; },
    }, base);
    const settings = {
        ...DEFAULT_SETTINGS, sweepInboxFolders: ['Inbox'], noteFiling: true, weeklyRhythm: true, tasksListId: 'list', peopleNotesFolder: 'People',
        meetingDocuments: true, meetingNoteChanges: true, meetingReadWhole: true, featureFlags: Object.fromEntries(FEATURE_REGISTRY.map((f) => [f.id, true])),
    };
    const textMarks = new TextMarks();
    // A note that is open was read when it was opened
    if (openFile) textMarks.remember(openFile, files.get(open!)!.note.text ?? '');
    // The small ones were read ahead after the start (textMarks.test.ts)
    for (const { file: f, note } of files.values()) if (f.stat.size > 0 && f.stat.size <= LINK_NOTE_MAX_SIZE) textMarks.remember(f, note.text ?? '');
    const names = over({ namesWaitFor: () => false, wanted: () => false, meetingOf: (path: string) => files.get(path)?.note.fm?.['aio-meeting-id'] ?? null }, base);
    const own = Object.assign(Object.create(AIOrganiserPlugin.prototype) as object, {
        t: en, settings, textMarks, aiFacts: { current: () => ai.facts, refresh: async () => {} }, waitingStore: { snapshot: () => ({ count: 5 }), follow: () => () => {}, request: () => {} }, vectorStore: {}, plaudImport: over({ names }, base), meetingActions: over({}, base), registerEvent: () => {}, addRibbonIcon: () => ({}),
        app: over({ workspace, vault, metadataCache, commands: { commands, executeCommandById: (id: string) => { executed.push(id); } } }, base),
        // Obsidian gives a command for the editor a check of its own
        addCommand: (c: { id: string; editorCallback?: unknown }) => { commands[`ai-organiser:${c.id}`] = c.editorCallback ? { ...c, checkCallback: () => openFile !== null } : c; return c; },
    });
    const plugin = over(own, base) as unknown as AIOrganiserPlugin;
    registerCommands(plugin);
    registerProtectedFolders(plugin);
    const file = (path: string) => files.get(path)!.file;
    /** The titles above the first separator of the cascade, after the search on the star icon. */
    const rowsOf = (m: FakeMenu, from = 0): string[] => { const t = m.titles().slice(from).filter((x) => x !== en.pluginMenu.opensNote); const end = t.indexOf('—'); return end < 0 ? t : t.slice(0, end); };
    const listedAfter = (open: () => void) => { delete given.context; open(); return (given as { context?: { items: { id: string; title: string; run: () => void }[] } }).context?.items ?? []; };
    const sheetOf = (path: string) => { const m = new FakeMenu(); handlers['file-menu'](m, file(path), 'more-options'); (m.items[0] as FakeItem).click!({ clientX: 1, clientY: 1 }); };
    const byEvent = (event: string, ...args: unknown[]): FakeMenu => {
        const m = new FakeMenu();
        handlers[event](m, ...args);
        const own = m.items[0] as FakeItem;
        if (!Platform.isMobile) return own.sub!;
        own.click!({ clientX: 1, clientY: 1 });
        return shown.menus[shown.menus.length - 1] as FakeMenu;
    };
    const inFull = (m: FakeMenu) => listedAfter(() => { const sub = (m.items[0] as FakeItem).sub!; (sub.items.find((i): i is FakeItem => i !== 'separator' && LAST.includes(i.title)))!.click!(); });
    return {
        reads,
        settings,
        /** The whole menu as it is drawn, on a computer or on a phone. */
        menu: (path: string) => { if (Platform.isMobile) { sheetOf(path); return shown.menus[shown.menus.length - 1] as FakeMenu; } const m = new FakeMenu(); handlers['file-menu'](m, file(path), 'file-explorer-context-menu'); return (m.items[0] as FakeItem).sub!; },
        menuOfText: () => byEvent('editor-menu', editor, { file: openFile }),
        menuOfFolder: (f: TFolder) => byEvent('file-menu', f, 'file-explorer-context-menu'),
        menuOfFiles: (paths: string[]) => byEvent('files-menu', paths.map(file), 'file-explorer-context-menu'),
        select: (text: string) => { selection = text; },
        list: (path: string) => { const m = new FakeMenu(); handlers['file-menu'](m, file(path), 'file-explorer-context-menu'); return rowsOf((m.items[0] as FakeItem).sub!); },
        text: () => { const m = new FakeMenu(); handlers['editor-menu'](m, editor, { file: openFile }); return rowsOf((m.items[0] as FakeItem).sub!); },
        searchAll: (path: string) => { const m = new FakeMenu(); handlers['file-menu'](m, file(path), 'file-explorer-context-menu'); return inFull(m); },
        searchFolder: (f: TFolder) => { const m = new FakeMenu(); handlers['file-menu'](m, f, 'file-explorer-context-menu'); return inFull(m); },
        searchFiles: (paths: string[]) => { const m = new FakeMenu(); handlers['files-menu'](m, paths.map(file), 'file-explorer-context-menu'); return inFull(m); },
        searchAllFromText: () => { const m = new FakeMenu(); handlers['editor-menu'](m, editor, { file: openFile }); return inFull(m); },
        phone: (path: string) => listedAfter(() => { sheetOf(path); (shown.menus[shown.menus.length - 1] as FakeMenu).items.find((i): i is FakeItem => i !== 'separator' && LAST.includes(i.title))!.click!(); }),
        hotkey: () => listedAfter(() => plugin.openCommandPicker()),
        file,
        plugin,
        executed,
        go: (path: string) => { openFile = file(path); view.file = openFile; },
        looks,
        openPath: () => openFile?.path ?? null,
        planOf: (path: string) => planForTarget(plugin, fileTarget(file(path)), plugin.menuDeps()),
        boundIds: (path: string) => new Set(collectContributions(menuProviders(plugin), fileTarget(file(path))!, () => {}).map((c) => c.id)),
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
/** The last row of a menu: the way to everything else. */
const LAST: string[] = [...Object.values(en.pluginMenu.more), en.pluginMenu.allActions];
const name = (id: string, ...facts: MenuFact[]): string => { const key = rowNameKey(id, new Set(facts), { marked: false, several: false }); return key ? en.pluginMenu.rows[key] : actionName(en, id); };
const titles = (xs: readonly { title: string }[]) => xs.map((x) => x.title);
const { mockNotices, clearMockNotices } = obsidian as unknown as { mockNotices: string[]; clearMockNotices: () => void };
vi.stubGlobal('window', globalThis);
vi.stubGlobal('activeDocument', { visibilityState: 'hidden' });
const mobile = Platform as { isMobile: boolean };
afterEach(() => { mobile.isMobile = false; ai.facts = null; });

describe('the same note gives the same rows from every way in', () => {
    it.each(NOTES.map((n) => n.path))('%s', (path) => {
        const w = world(NOTES, path);
        const rows = w.list(path);
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.length).toBeLessThanOrEqual(5);
        expect(w.text()).toEqual(rows);
        const full = titles(w.searchAll(path));
        expect(full.slice(0, rows.length)).toEqual(rows);
        expect(titles(w.hotkey())).toEqual(full);
        // A click on a line with a link puts the look at that link first; nothing else differs
        const fromText = titles(w.searchAllFromText());
        expect([...fromText].sort()).toEqual([...full].sort());
        expect(fromText).toContain(actionName(en, 'narrate-note'));
        expect(full).toContain(actionName(en, 'narrate-note'));
        expect(new Set(full).size).toBe(full.length);
        expect(rows.some((r) => r === name('file-note'))).toBe(path.startsWith('Inbox/') && path !== 'Inbox/Call.md');
    });
    it.each(NOTES.map((n) => n.path))('on a phone: %s', (path) => {
        mobile.isMobile = true;
        const w = world(NOTES, path);
        const three = w.phone(path).map((x) => x.id);
        expect(three.length).toBeGreaterThan(0);
        expect(w.hotkey().map((x) => x.id)).toEqual(three);
        // What waits and is done on the computer is said first, and only told
        if (/Team/.test(path)) expect(three.slice(0, 2)).toEqual(['review-meeting-actions', 'share-meeting']);
        for (const id of three) if (id !== 'review-meeting-actions') expect(ACTION_BY_ID.get(id)?.platform, id).not.toBe('desktop');
    });
    it('marked text gives the actions on that text, from the click and the hotkey', () => {
        const w = world(NOTES, 'Note.md');
        w.select('some words');
        const rows = w.text();
        expect(rows[0]).toBe(en.pluginMenu.rows.askText);
        expect(titles(w.hotkey()).slice(0, rows.length)).toEqual(rows);
    });
    it('a click on the line with a link puts the quick look at that link first; the other rows keep their order', () => {
        const w = world([{ path: 'Video.md', text: VIDEO }], 'Video.md');
        const rows = w.list('Video.md');
        const peek = w.text()[0];
        expect(peek).toBe(en.pluginMenu.rows.peekOne);
        expect(w.text().slice(1)).toEqual(rows.filter((r) => r !== en.pluginMenu.rows.peekOne).slice(0, 4));
    });
    it('nothing open: the hotkey lists nothing for this context', () => {
        expect(world(NOTES, null).hotkey()).toEqual([]);
    });
});

describe('a note that is not open', () => {
    /** Left out on a closed note: its window would offer to put the recording in the note that is open. */
    const ONLY_OPEN = [name('record-audio')];
    it('gets the action itself, not the note that is open', async () => {
        const w = world(NOTES, 'Note.md');
        ran.real = true;
        try {
            w.searchAll('Inbox/Idea.md').find((x) => x.id === 'make-google-task')!.run();
            await vi.waitFor(() => expect(w.reads.read).toHaveBeenCalled());
        } finally { ran.real = false; }
        expect(w.reads.read.mock.calls).toEqual([[w.file('Inbox/Idea.md')]]);
    });
    it.each(NOTES.map((n) => n.path).filter((p) => p !== 'Note.md'))('%s has the same rows as when it is open', (path) => {
        const closed = world(NOTES, 'Note.md');
        const open = world(NOTES, path);
        expect(closed.list(path)).toEqual(open.list(path).filter((r) => !ONLY_OPEN.includes(r)));
        mobile.isMobile = true;
        expect(closed.phone(path).slice(0, 5).map((x) => x.id)).toEqual(open.phone(path).filter((x) => x.id !== 'record-audio').slice(0, 5).map((x) => x.id));
    });
    it.each(NOTES.map((n) => n.path).filter((p) => p !== 'Note.md'))('%s: every action offered for it reaches it, and none the open note', async (path) => {
        // The rows, what the full window adds and the groups: each has a runner of its own
        const places = { rows: (p: MenuPlan) => p.top, more: (p: MenuPlan) => p.more, groups: (p: MenuPlan) => p.groups.flatMap((g) => g.onItem) };
        const plan = world(NOTES, 'Note.md').planOf(path);
        const offered = Object.values(places).flatMap((of) => of(plan).map((a) => ({ id: a.id, of })));
        expect(offered.length).toBeGreaterThan(8);
        for (const { id, of } of offered) {
            const w = world(NOTES, 'Note.md');
            if (w.boundIds(path).has(id)) continue; // the feature's own item, bound to the file it was asked for
            ran.calls.length = 0;
            const action = of(w.planOf(path)).find((a) => a.id === id)!;
            void action.run();
            await vi.waitFor(() => expect(ran.calls, id).toHaveLength(1));
            const [call] = ran.calls;
            expect(call.id).toBe(id);
            if (action.opens) {
                expect(call.target.kind, id).toBe('active');
                expect(call.open, id).toBe(w.file(path));
            } else {
                expect(call.target, id).toEqual({ kind: 'file', file: w.file(path) });
                expect(ACTION_TARGET_HANDLERS[id]?.file, id).toBeTypeOf('function');
                expect(w.openPath()).toBe('Note.md');
            }
        }
    });
    it.each(NOTES.map((n) => n.path).filter((p) => p !== 'Note.md'))('%s: what a feature offers for it never asks for the open note', async (path) => {
        /** About no note: it makes a new one. */
        const NEW_NOTE = ['new-meeting-note'];
        for (const id of world(NOTES, 'Note.md').boundIds(path)) {
            if (NEW_NOTE.includes(id)) continue;
            filed.paths.length = 0;
            const w = world(NOTES, 'Note.md');
            const item = collectContributions(menuProviders(w.plugin), fileTarget(w.file(path))!, () => {}).find((c) => c.id === id)!;
            w.looks.n = 0;
            w.looks.at.clear();
            // The window itself is not drawn here, so the item may fail; it has turned to the clicked note before that
            void Promise.resolve().then(() => item.run()).catch(() => {});
            await vi.waitFor(() => expect([...w.looks.at, ...filed.paths], id).toContain(path), { timeout: 4000 });
            expect(w.looks.n, id).toBe(0);
        }
    });
    it('every action on a note has a way to a closed one, or is named here with the reason', () => {
        const STAYS: Record<string, string> = {
            'insert-onedrive-link': 'goes to the place in the text the person chose', 'insert-related-notes': 'the same', 'edit-mermaid-diagram': 'works on the diagram at the cursor', 'digitise-image': 'works on the picture at the cursor; a picture itself has a handler',
        };
        const without = ACTIONS.filter((d) => {
            const m = d.menu;
            if (!m || m === 'search-only' || m.boundOnly) return false;
            return (m.scope === 'aware' || (m.scope === 'item' && !m.on?.includes('mp3'))) && !m.opens && (!ACTION_TARGET_HANDLERS[d.id]?.file || !!ACTION_TARGET_HANDLERS[d.id].only);
        }).map((d) => d.id);
        // This one is offered by its feature, bound to the clicked note
        expect(without.filter((id) => id !== 'regenerate-meeting-summary').sort()).toEqual(Object.keys(STAYS).sort());
    });
    it('an action that does not fit the open note, or whose setting is off, says so and does not run', () => {
        const w = world(NOTES, 'Note.md');
        w.hotkey();
        clearMockNotices();
        given.execute!('ai-organiser:share-meeting');
        given.execute!('ai-organiser:write-agent-instructions');
        expect(mockNotices).toEqual([en.pluginMenu.window.notForThis, en.pluginMenu.window.notNow]);
        expect(w.executed).toEqual([]);
    });
    it('the full window for it: an action found by searching runs on it too, and one that cannot says so', async () => {
        const w = world(NOTES, 'Note.md');
        w.searchAll('Inbox/Idea.md');
        const run = given.execute!;
        clearMockNotices();
        run('ai-organiser:insert-related-notes');
        expect(mockNotices).toEqual([en.pluginMenu.needsOpen.replace('{name}', 'Idea.md')]);
        expect(w.executed).toEqual([]);
        ran.calls.length = 0;
        run('ai-organiser:smart-translate');
        await vi.waitFor(() => expect(ran.calls).toHaveLength(1));
        expect(ran.calls[0].open).toBe(w.file('Inbox/Idea.md'));
        // Opened for the open note, and another note is open by the time one is chosen: not run on that one
        const later = world(NOTES, 'Note.md');
        later.searchAll('Note.md');
        later.go('Inbox/Idea.md');
        ran.calls.length = 0;
        clearMockNotices();
        given.execute!('ai-organiser:smart-translate');
        given.execute!('ai-organiser:insert-related-notes');
        expect(ran.calls).toEqual([]);
        expect(later.executed).toEqual([]);
        expect(mockNotices).toEqual([en.pluginMenu.staleTarget, en.pluginMenu.staleTarget]);
        run('ai-organiser:newsletter-fetch');
        expect(w.executed).toEqual(['ai-organiser:newsletter-fetch']);
    });
    it('the full window for a folder or several files: a search never ends on the open note', () => {
        const w = world(NOTES, 'Note.md');
        const folder = Object.assign(new TFolder(), { path: 'Projects', name: 'Projects', children: [], isRoot: () => false });
        for (const open of [() => w.searchFolder(folder), () => w.searchFiles(['Note.md', 'Inbox/Idea.md'])]) {
            const listed = open();
            clearMockNotices();
            given.execute!('ai-organiser:smart-translate');
            expect(mockNotices).toEqual([en.pluginMenu.needsNote]);
            // Its own item runs on it, also when it is found by searching
            for (const own of listed) { own.run = vi.fn(); given.execute!(`ai-organiser:${own.id}`); expect(own.run, own.id).toHaveBeenCalledTimes(1); }
        }
        expect(w.executed).toEqual([]);
        expect(ran.calls.filter((c) => c.target.kind === 'active')).toEqual([]);
    });
});

describe('a file that is no note', () => {
    const FILES: [string, string[]][] = [
        ['Files/Report.pdf', [name('smart-summarize', 'pdf'), name('chat-with-ai', 'pdf')]],
        ['Files/Talk.m4a', [name('create-meeting-minutes', 'audio'), name('transcribe-audio', 'audio')]],
        ['Files/Told.mp3', [name('create-meeting-minutes', 'audio'), name('transcribe-audio', 'audio'), name('play-narration')]],
        ['Files/Board.PNG', [name('digitise-image', 'picture'), en.sketch.writeOnPicture]],
    ];
    const desk = (open: string | null) => world([...NOTES, ...FILES.map(([path]) => ({ path, text: 'x' }))], open);
    it.each(FILES)('%s: the rows, the same when it is open, when a note is open and when nothing is', (path, rows) => {
        expect(desk('Note.md').list(path)).toEqual(rows);
        expect(desk(null).list(path)).toEqual(rows);
        const open = desk(path);
        expect(open.list(path)).toEqual(rows);
        expect(titles(open.hotkey()).slice(0, rows.length)).toEqual(rows);
        mobile.isMobile = true;
        expect(titles(desk('Note.md').phone(path)).slice(0, rows.length)).toEqual(rows);
    });
    it.each(FILES)('%s: every action offered runs on that file, and the open note stays where it is', (path) => {
        let tried = 0;
        for (const place of ['top', 'groups', 'more'] as const) {
            const offered = (w: ReturnType<typeof desk>) => { const p = w.planOf(path); return place === 'top' ? p.top : place === 'more' ? p.more : p.groups.flatMap((g) => g.onItem); };
            for (const { id } of offered(desk('Note.md'))) {
                const w = desk('Note.md');
                if (w.boundIds(path).has(id)) continue; // the feature's own item, bound to the file it was asked for
                tried++;
                ran.calls.length = 0;
                void offered(w).find((a) => a.id === id)!.run();
                expect(ran.calls, id).toEqual([{ id, target: { kind: 'file', file: w.file(path) }, open: w.file('Note.md') }]);
            }
        }
        expect(tried).toBeGreaterThan(0);
    });
    it('a canvas gets no action of a note', () => {
        const w = world([...NOTES, { path: 'Files/Board.canvas', text: '{}' }], 'Note.md');
        expect(w.planOf('Files/Board.canvas').groups.flatMap((g) => g.onItem)).toEqual([]);
    });
    it('a note gets the names for a note', () => {
        const rows = desk('Note.md').list('Note.md');
        expect(rows).toContain(name('smart-summarize', 'note'));
        expect(rows).toContain(name('chat-with-ai', 'note'));
    });
});

describe('the approved menu', () => {
    const ALL: Note[] = [...NOTES, { path: 'Meetings/Done.md', fm: { ...MEETING, 'aio-actions': 'done' }, text: 'Notes' }, { path: 'Video.md', text: VIDEO },
        { path: 'Projects/Handed.md', fm: { 'aio-role': 'project' }, text: 'x', headings: ['Handoff'] }, ...APPROVED.filter((a) => a.path.startsWith('Files/')).map((a) => ({ path: a.path, text: 'x' }))];
    // The next step says so in front of its name; the approved rows are the names
    const asNamed = (t: string) => t.replace(/^Next step: (.)/, (_, c: string) => c.toUpperCase());
    const drawn = (m: FakeMenu) => m.titles().filter((t) => t !== en.pluginMenu.opensNote).map(asNamed);
    it.each(APPROVED)('$path on a computer', ({ path, computer, last }) => {
        const w = world(ALL, path);
        expect(drawn(w.menu(path))).toEqual([...computer, ...(computer.length > 0 ? ['—'] : []), last]);
        // The full window starts with the same rows
        expect(titles(w.searchAll(path)).slice(0, computer.length).map(asNamed)).toEqual(computer);
    });
    it.each(APPROVED)('$path on a phone: under its name, with what waits in all notes', ({ path, computer, touch, last }) => {
        mobile.isMobile = true;
        const w = world(ALL, path);
        const rows = touch ?? computer;
        const menu = w.menu(path);
        expect(drawn(menu)).toEqual([path.split('/').pop()!.replace(/\.md$/, ''), ...rows, ...(rows.length > 0 ? ['—'] : []), last, "What's waiting, in all notes (5)"]);
        expect(menu.items[0]).toMatchObject({ label: true });
        expect(titles(w.phone(path)).slice(0, rows.length).map(asNamed)).toEqual(rows);
    });
    it('the next step keeps its job icon and says it is the next step, on a phone too', () => {
        const w = world(ALL, 'Note.md');
        expect(w.menu('Meetings/Team.md').item('Next step: review the actions').icon).toBe('list-checks');
        expect(w.menu('Meetings/Team.md').item('Share this meeting').icon).not.toBe('list-checks');
        mobile.isMobile = true;
        expect(world(ALL, 'Note.md').menu('Meetings/Team.md').item('Next step: review the actions').icon).toBe('list-checks');
    });
    it('own stars: at most two that work on this note and are not there yet, none by default', async () => {
        const w = world(ALL, 'Note.md');
        const stars = (path: string) => w.menu(path).items.flatMap((i) => (i !== 'separator' && i.icon === 'star' ? [i.title] : []));
        expect(stars('Inbox/Idea.md')).toEqual([]);
        w.settings.pickerPinnedCommandIds = ['smart-summarize', 'newsletter-fetch', 'export-note', 'chat-with-ai', 'find-related'];
        expect(stars('Inbox/Idea.md')).toEqual([name('export-note'), name('chat-with-ai')]);
        expect(stars('Files/Report.pdf')).toEqual([]);
        ran.calls.length = 0;
        w.menu('Inbox/Idea.md').item(name('export-note')).click!();
        expect(ran.calls).toEqual([{ id: 'export-note', target: { kind: 'file', file: w.file('Inbox/Idea.md') }, open: w.file('Note.md') }]);
        ran.calls.length = 0;
        w.menu('Inbox/Idea.md').item(name('chat-with-ai')).click!();
        await vi.waitFor(() => expect(ran.calls).toHaveLength(1));
        expect(ran.calls[0]).toMatchObject({ id: 'chat-with-ai', open: w.file('Inbox/Idea.md') });
    });
    it.each(NOTES.map((n) => n.path).filter((p) => p !== 'Note.md').flatMap((p) => [[p, false], [p, true]] as const))('%s, on touch %s: every row that is drawn runs its own action on this note', async (path, touch) => {
        mobile.isMobile = touch;
        const first = world(NOTES, 'Note.md');
        const plan = first.planOf(path);
        const rows = drawn(first.menu(path)).filter((title) => plan.top.some((x) => x.title === title));
        expect(rows.length).toBeGreaterThan(0);
        for (const title of rows) {
            const { id, opens } = plan.top.find((x) => x.title === title)!;
            const w = world(NOTES, 'Note.md');
            if (w.boundIds(path).has(id)) continue; // the feature's own item, bound to the file it was asked for
            ran.calls.length = 0;
            w.menu(path).item(title).click!({ clientX: 1, clientY: 1 });
            await vi.waitFor(() => expect(ran.calls, title).toHaveLength(1));
            expect(ran.calls[0], title).toEqual(opens
                ? { id, target: { kind: 'active' }, open: w.file(path) }
                : { id, target: { kind: 'file', file: w.file(path) }, open: w.file('Note.md') });
        }
    });
    it.each(APPROVED_OTHER)('$what', ({ what, rows, last }) => {
        const w = world(ALL, 'Note.md');
        const folder = (path: string) => Object.assign(new TFolder(), { path, name: path, children: [], isRoot: () => false });
        const open: Record<string, () => FakeMenu> = {
            'marked text': () => { w.select('some words'); return w.menuOfText(); }, 'an inbox folder': () => w.menuOfFolder(folder('Inbox')), 'a folder': () => w.menuOfFolder(folder('Projects')), 'several files': () => w.menuOfFiles(['Note.md', 'Inbox/Idea.md']),
        };
        expect(drawn(open[what]())).toEqual([...rows, '—', last]);
        mobile.isMobile = true;
        const touch = drawn(open[what]());
        expect(touch.slice(1)).toEqual([...rows, '—', last, "What's waiting, in all notes (5)"]);
    });
    it('the search of the full window finds a row by its old name too', async () => {
        const { buildWindow } = await vi.importActual<typeof import('../src/ui/fullWindow/windowModel')>('../src/ui/fullWindow/windowModel');
        const w = world(ALL, 'Note.md');
        const items = w.searchAll('Note.md') as unknown as PickerContextItem[];
        const search = prepareActionSearch(buildWindow({ t: en, execute: vi.fn(), settings: {}, context: { kind: 'note', label: 'Note', items } }));
        const { ready } = searchActions(search, actionName(en, 'chat-with-ai'), null, () => true).parts;
        expect(ready.map((r) => r.command.name)).toContain('Ask about this note');
    });
});

describe('what a file is for, while it cannot run', () => {
    const PDF = { path: 'Files/Report.pdf', text: 'x' }, PICTURE = { path: 'Files/Board.PNG', text: 'x' };
    const files = [...NOTES, PDF, PICTURE];
    const facts = (keys: string[] = []): AiFacts => ({ cloud: 'gemini', ownServerIsMain: false, mainReady: keys.length > 0, companyKeys: new Set(keys), ownKeys: new Map(), ownServerForSearch: false, builtInAllowed: false, strictSound: false, chosen: {}, azure: null });
    it('feature off: one row says so and opens a window; it runs nothing', () => {
        const w = world(files, 'Note.md');
        w.settings.featureFlags = { ...w.settings.featureFlags, digitisation: false, summarize: false };
        ran.calls.length = 0;
        offers.shown.length = 0;
        expect(w.list(PICTURE.path)[0]).toBe('Read the text in it: turn on…');
        expect(w.list(PDF.path)[0]).toBe('Summarize this PDF: turn on…');
        w.menu(PICTURE.path).item('Read the text in it: turn on…').click!();
        expect(offers.shown).toHaveLength(1);
        expect(ran.calls).toEqual([]);
        // No such row on a note: a note has other things to do
        expect(w.list('Note.md').join()).not.toContain('turn on');
        w.settings.menuHiddenOffers = ['digitise-image'];
        expect(w.list(PICTURE.path)).toEqual(['Write on it']);
        expect(w.list(PDF.path)[0]).toBe('Summarize this PDF: turn on…');
    });
    it('no AI that can do it: "set up"; not known yet: the action itself; and what to run is asked again', async () => {
        const w = world(files, 'Note.md');
        ai.facts = facts();
        expect(w.list(PDF.path)[0]).toBe('Summarize this PDF: set up…');
        expect(w.list(PICTURE.path)[0]).toBe('Read the text in it: set up…');
        offers.shown.length = 0;
        ran.calls.length = 0;
        w.menu(PDF.path).item('Summarize this PDF: set up…').click!();
        const offer = offers.shown[0];
        expect(await offer.state()).toMatchObject({ off: null, ai: expect.any(String) });
        // The key is there by now
        ai.facts = facts(['gemini']);
        expect(await offer.state()).toEqual({ off: null, ai: null });
        expect(ran.calls).toEqual([]);
        offer.run();
        expect(ran.calls).toEqual([{ id: 'smart-summarize', target: { kind: 'file', file: w.file(PDF.path) }, open: w.file('Note.md') }]);
        expect(w.list(PDF.path)[0]).toBe('Summarize this PDF');
        ai.facts = null;
        expect(w.list(PDF.path)[0]).toBe('Summarize this PDF');
    });
});

describe('the search says what an AI cannot do', () => {
    const PDF = 'Files/Report.pdf';
    // This main AI reads text, but no pictures and no PDF
    const textOnly: AiFacts = { cloud: 'groq', ownServerIsMain: false, mainReady: true, companyKeys: new Set(['groq']), ownKeys: new Map(), ownServerForSearch: false, builtInAllowed: false, strictSound: false, chosen: {}, azure: null };
    it('for a picture always, for Summarize only when the window is about a PDF, and nothing while it is not known', () => {
        const w = world([...NOTES, { path: PDF, text: 'x' }], 'Note.md');
        ai.facts = textOnly;
        w.searchAll('Note.md');
        expect(given.aiNeed!('digitise-image')).toEqual(expect.any(String));
        expect(given.aiNeed!('smart-summarize')).toBeNull();
        expect(given.aiNeed!('enhance-note')).toBeNull();
        w.searchAll(PDF);
        expect(given.aiNeed!('smart-summarize')).toEqual(expect.any(String));
        ai.facts = null;
        expect(given.aiNeed!('digitise-image')).toBeNull();
    });
});

describe('a menu opens at once', () => {
    it('in a vault of 5,000 notes, on a note of 5 MB, nothing is read and it takes no noticeable time', () => {
        const w = world(NOTES, 'Long.md', 5000);
        w.list('Long.md'); // the first one also warms up the code
        const start = performance.now();
        for (let i = 0; i < 5; i++) { w.list('Long.md'); w.text(); w.hotkey(); w.list('Inbox/Team.md'); }
        // Only a coarse guard, on a shared test computer with a fake vault. In the real app, with 5,000 notes, a menu took 1 to 5 ms
        expect((performance.now() - start) / 20).toBeLessThan(100);
        for (const spy of Object.values(w.reads)) expect(spy).not.toHaveBeenCalled();
    });
});
