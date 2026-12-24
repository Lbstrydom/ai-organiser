/** Pages and pictures that come after the note was joined, and a note that a sync brings back. Invented meeting; a vault of file names only. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { latePages, lyingPictures, whenPicturesSettle } from '../src/services/meetingPipeline/join/latePages';
import { joinMemory, JoinMemory } from '../src/services/meetingPipeline/join/joinMemory';
import { shownPlaceholders } from '../src/services/meetingPipeline/join/placeholderAnswer';
import { readPlaceholders, filesOf } from '../src/services/meetingPipeline/join/meetingHold';
import { unusedFiles } from '../src/services/meetingPipeline/join/fileStates';
import { linesBeyond, sameNote, standAlone, tellingLines } from '../src/services/meetingPipeline/join/cameBack';
import { withLatePages } from '../src/services/process/waitingModel';
import { flush } from './helpers/testUtils';

const ID = '3f2a9c10-1111-4222-8333-444455556666';
const DAY = '2026-12-22';
const at = (h: number, m: number): number => new Date(2026, 11, 22, h, m).getTime();
const NOW = new Date(2026, 11, 22, 20, 0).getTime();
const stamp = (h: number, m: number): string => `Pasted image 20261222${String(h).padStart(2, '0')}${String(m).padStart(2, '0')}00.png`;
const MEETING = 'Inbox/2026-12-22 10-00 Garden.md';

interface F { text?: string; fm?: Record<string, unknown>; embeds?: string[]; names?: string[]; mtime?: number; ctime?: number }
let files: Map<string, F>;
let local: Map<string, unknown>;

function plugin(over: Record<string, unknown> = {}) {
    const tfile = (path: string): TFile => {
        const f = files.get(path)!;
        const name = path.split('/').pop()!;
        return Object.assign(new TFile(), { path, name, basename: name.replace(/\.[^.]+$/, ''), extension: name.split('.').pop(), stat: { mtime: f.mtime ?? at(10, 30), ctime: f.ctime ?? at(10, 5), size: 1 } });
    };
    const dest = (l: string): TFile | null => { const p = [...files.keys()].find((k) => k === l || k.endsWith(`/${l}`)); return p ? tfile(p) : null; };
    const resolved = (): Record<string, Record<string, number>> => Object.fromEntries([...files].map(([p, f]) => [p, Object.fromEntries((f.embeds ?? []).flatMap((e) => { const d = dest(e); return d ? [[d.path, 1]] : []; }))]));
    return {
        app: {
            loadLocalStorage: (k: string) => local.get(k) ?? null, saveLocalStorage: (k: string, v: unknown) => { local.set(k, JSON.parse(JSON.stringify(v))); },
            vault: {
                getFiles: () => [...files.keys()].map(tfile), getMarkdownFiles: () => [...files.keys()].filter((p) => p.endsWith('.md')).map(tfile),
                getFileByPath: (p: string) => (files.has(p) ? tfile(p) : null), cachedRead: async (f: TFile) => files.get(f.path)?.text ?? '',
            },
            metadataCache: {
                get resolvedLinks() { return resolved(); }, getFirstLinkpathDest: dest,
                getFileCache: (f: TFile) => { const x = files.get(f.path)!; return { frontmatter: x.fm, embeds: (x.embeds ?? []).map((link) => ({ link })), frontmatterLinks: (x.names ?? []).map((link) => ({ link })) }; },
            },
        },
        settings: { ...DEFAULT_SETTINGS, meetingDocuments: true, sweepInboxFolders: ['Inbox'], featureFlags: { 'plaud-import': true }, ...over },
        plaudImport: null,
    } as never;
}

beforeEach(() => {
    local = new Map();
    files = new Map<string, F>([[MEETING, { fm: { 'aio-meeting-id': ID, 'aio-note-type': 'meeting', recorded: DAY }, embeds: ['2026-12-22 10-00 Garden.mp3'] }]]);
});
const page = (h: number, m: number): string => `S/sketch-${at(h, m)}.png`;
const late = (p = plugin()): string[] => latePages(p, NOW).get(ID) ?? [];

describe('pages in no note', () => {
    it('are offered to the call they were begun in, and to no other time', () => {
        files.set(page(10, 20), {});
        files.set(page(16, 0), {});
        expect(late()).toEqual([page(10, 20)]);
    });
    it('are not offered while a note shows them, or once the meeting note names them', () => {
        files.set(page(10, 20), {});
        files.set('Inbox/Untitled.md', { embeds: [page(10, 20)] });
        expect(late()).toEqual([]);
        files.delete('Inbox/Untitled.md');
        files.get(MEETING)!.names = [page(10, 20)];
        expect(late()).toEqual([]);
    });
    it('not a moment after they were saved, and not in a folder kept out', () => {
        files.set(page(10, 20), { mtime: NOW - 1000 });
        expect(late()).toEqual([]);
        files.set(page(10, 20), {});
        expect(late(plugin({ sweepExcludedFolders: ['S'] }))).toEqual([]);
    });
    it('a conflict copy goes into its page; without its page it is offered', () => {
        const copy = page(10, 20).replace('.png', ' (Conflicted copy).png');
        files.set(copy, {});
        expect(late()).toEqual([copy]);
        files.set(page(10, 20), {});
        expect(late()).toEqual([page(10, 20)]);
    });
    it('of a picture that was written on, the copy alone is offered', () => {
        const pic = `A/${stamp(10, 10)}`;
        files.set(pic, {});
        files.set(`${pic} written-${at(19, 0)}.png`, {});
        expect(late()).toEqual([`${pic} written-${at(19, 0)}.png`]);
    });
    it('one that was used is offered again when it changed since', () => {
        files.set(page(10, 20), {});
        files.get(MEETING)!.names = [page(10, 20)];
        const p = plugin();
        joinMemory(p).use(ID, page(10, 20), at(10, 30));
        expect(late(p)).toEqual([]);
        files.set(page(10, 20), { mtime: at(11, 0) });
        expect(late(p)).toEqual([page(10, 20)]);
        // Once, also when no note names it any more
        files.get(MEETING)!.names = [];
        expect(late(p)).toEqual([page(10, 20)]);
    });
});

describe('ordinary pictures', () => {
    it('are offered only when a note joined here and they were not there then', () => {
        files.set(`A/${stamp(10, 10)}`, {});
        const p = plugin();
        expect(late(p)).toEqual([]);
        joinMemory(p).joined(ID, 'Inbox/Untitled.md', 'x', lyingPictures(p, NOW));
        files.set(`A/${stamp(10, 15)}`, {});
        expect(late(p)).toEqual([`A/${stamp(10, 15)}`]);
    });
});

describe('a note that a sync brought back', () => {
    const TEXT = 'Ask about the tall hedge\nThe soil is too wet\nCall the nursery on Monday';
    it('is held at once, and offered to its meeting when its words are the same', async () => {
        const p = plugin();
        joinMemory(p).joined(ID, 'Inbox/Untitled.md', TEXT, []);
        // Its times say nothing: it was made by the sync just now
        files.set('Inbox/Untitled.md', { text: `${TEXT}\nOne more line from the tablet`, ctime: NOW, mtime: NOW });
        // Not said to be that note before its words are read, and no other reader may take it meanwhile
        const first = readPlaceholders(p, NOW);
        expect(first.suggested).toEqual([]);
        expect(first.waiting.map((w) => w.path)).toEqual(['Inbox/Untitled.md']);
        await flush();
        expect(readPlaceholders(p, NOW).suggested).toMatchObject([{ meetingId: ID, by: 'returned', sure: true }]);
    });
    it('a list that is drawn at once already says so', async () => {
        const p = plugin();
        joinMemory(p).joined(ID, 'Inbox/Untitled.md', TEXT, []);
        files.set('Inbox/Untitled.md', { text: TEXT, ctime: NOW, mtime: NOW });
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
        try { expect((await shownPlaceholders(p)).suggested).toMatchObject([{ meetingId: ID, by: 'returned' }]); } finally { vi.useRealTimers(); }
    });
    it('that cannot be read stays held, and is read again at the next look', async () => {
        const p = plugin();
        joinMemory(p).joined(ID, 'Inbox/Untitled.md', TEXT, []);
        files.set('Inbox/Untitled.md', { text: TEXT, ctime: NOW, mtime: NOW });
        const vault = (p as unknown as { app: { vault: { cachedRead: (f: TFile) => Promise<string> } } }).app.vault;
        const read = vault.cachedRead;
        vault.cachedRead = async () => { throw new Error('busy'); };
        readPlaceholders(p, NOW);
        await flush();
        vault.cachedRead = read;
        expect(readPlaceholders(p, NOW)).toMatchObject({ suggested: [], waiting: [{ path: 'Inbox/Untitled.md' }] });
        await flush();
        expect(readPlaceholders(p, NOW).suggested).toMatchObject([{ meetingId: ID, by: 'returned' }]);
    });
    it('a new note of that name is let go as soon as its words are read', async () => {
        const p = plugin();
        joinMemory(p).joined(ID, 'Inbox/Untitled.md', TEXT, []);
        files.set('Inbox/Untitled.md', { text: 'A shopping list for the week\nBread and butter and milk', ctime: NOW, mtime: NOW });
        readPlaceholders(p, NOW);
        await flush();
        expect(readPlaceholders(p, NOW).suggested).toEqual([]);
    });
});

describe('the rules', () => {
    it('what a join left behind is forgotten after two weeks, also while the app stays open', () => {
        let now = NOW;
        const m = new JoinMemory({ load: () => null, save: () => undefined }, () => now);
        m.joined(ID, 'Inbox/Untitled.md', 'Ask about the hedge', []);
        expect(m.joinsAt('Inbox/Untitled.md')).toHaveLength(1);
        now += 15 * 24 * 60 * 60_000;
        expect(m.joinsAt('Inbox/Untitled.md')).toEqual([]);
    });
    it('a marked-up copy stands for its picture once', () => {
        const [pic, copy] = ['![[a.jpg]]', '![[a.jpg written-1798099330829.png]]'];
        expect(linesBeyond(`${pic}\n${pic}`, copy)).toEqual([pic]);
        expect(linesBeyond(`${pic}\n${copy}`, copy)).toEqual([pic]);
        expect(linesBeyond(`${pic}\n${pic}`, `${copy}\n${pic}`)).toBeNull();
        expect(linesBeyond(`${copy}\n${copy}`, copy)).toEqual([copy]);
    });
    it('a picture that keeps changing does not hold up the look at another', () => {
        vi.useFakeTimers();
        vi.stubGlobal('window', globalThis);
        const on = new Map<string, (f: { path: string }) => void>();
        const look = vi.fn();
        const plugin = { app: { vault: { on: (n: string, f: (x: { path: string }) => void) => { on.set(n, f); return {}; } } }, registerEvent: vi.fn(), register: vi.fn() };
        whenPicturesSettle(plugin as never, look);
        on.get('create')!({ path: 'a.png' });
        for (let i = 0; i < 40; i++) { vi.advanceTimersByTime(4_000); on.get('modify')!({ path: 'b.png' }); }
        expect(look).toHaveBeenCalledTimes(1);
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });
    it('a picture and its marked-up copy make two versions one note, and only the copy is news', () => {
        const [pic, copy] = ['![[Pasted image 1.png]]', '![[Files/Pasted image 1.png written-1798099330829.png]]'];
        const [a, b] = [`Ask about the tall hedge\n${pic}\nThe computer went on here`, `Ask about the tall hedge\n${copy}`];
        expect(sameNote(tellingLines(a), tellingLines(b))).toBe(true);
        // The caller knows which file a name means; a picture of the same name elsewhere is another one
        const fileOf = (n: string): string => (n === 'Pasted image 1.png' ? 'Files/Pasted image 1.png' : n);
        expect(linesBeyond(a, b, fileOf)).toEqual(['The computer went on here']);
        expect(linesBeyond('![[Other/Pasted image 1.png]]', copy, fileOf)).toEqual(['![[Other/Pasted image 1.png]]']);
        expect(linesBeyond(pic, '![](Files/Pasted%20image%201.png%20written-1798099330829.png)', fileOf)).toBeNull();
        expect(linesBeyond(b, a)).toEqual([copy]);
        expect(linesBeyond('![[Other.png]]', copy)).toEqual(['![[Other.png]]']);
    });
    it('a line break made of blanks is kept as it was written', () => {
        expect(linesBeyond('a\nfirst line  \nsecond', 'a')).toEqual(['first line  ', 'second']);
        expect(linesBeyond('a  ', 'a')).toBeNull();
    });
    it('short lines and headings do not make two notes the same', () => {
        expect(sameNote(tellingLines('# Notes\nTodo\nBudget is fine now'), tellingLines('# Notes\nTodo\nThe hedge is tall'))).toBe(false);
        expect(sameNote(tellingLines('![[a.png]]'), tellingLines('![[a.png]]\nmore words over here'))).toBe(true);
    });
    it('a line said twice is new when it stood there once', () => {
        expect(linesBeyond('a\na\nb', 'a\nb')).toEqual(['a']);
        expect(linesBeyond('a\n\nb', 'b\na')).toBeNull();
    });
    it('a row of a table or of code cannot stand alone', () => {
        expect(standAlone('| a |\n|---|\n| b |', ['| b |'])).toBe(false);
        expect(standAlone('```\nx = 1\n```\ny', ['x = 1'])).toBe(false);
        expect(standAlone('```\nx = 1\n```\ny', ['y'])).toBe(true);
    });
    it('an original and its written copy in one note are one file to use', () => {
        const links = ['A/a.png', 'A/a.png written-1798060399040.png'].map((path) => ({ path, embed: true, inApp: false }));
        expect(unusedFiles({ note: '# x', links, sources: [], claimed: new Set() })).toEqual(['A/a.png written-1798060399040.png']);
        // Used before it was written on: the copy is new
        expect(unusedFiles({ note: '# x', links: [links[1]], sources: ['A/a.png'], claimed: new Set() })).toEqual(['A/a.png written-1798060399040.png']);
    });
    it('says what of a note has not arrived', () => {
        files.set('Inbox/n.md', { embeds: [stamp(10, 1), stamp(10, 2), stamp(10, 2)] });
        files.set(`A/${stamp(10, 1)}`, {});
        const p = plugin();
        expect(filesOf(p, (p as { app: { vault: { getFileByPath(x: string): TFile } } }).app.vault.getFileByPath('Inbox/n.md'))).toEqual({ here: 1, missing: 1 });
    });
    it('a waiting meeting has one line for them, counted only when it has no row', () => {
        const meetings = new Map([[ID, { path: MEETING, title: 'Garden' }]]);
        const rows = new Map([[ID, ['a', 'b']]]);
        const row = { sourceId: ID, group: 'meetings' as const, title: 'Garden', actions: [], route: { type: 'names' as const, meetingId: ID } };
        expect(withLatePages([row], rows, meetings, String)[1]).toMatchObject({ detail: '2', actions: ['late', 'open'], uncounted: true });
        expect(withLatePages([], rows, meetings, String)[0].uncounted).toBeUndefined();
        expect(withLatePages([], new Map([['gone', ['a']]]), meetings, String)).toEqual([]);
    });
});
