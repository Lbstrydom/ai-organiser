// @vitest-environment happy-dom
/** A page of the sketch pad: strokes inside the picture, kept on the device, saved in the right order, opened again. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import { ok } from '../src/core/result';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { SavedPages, SketchDrafts, type SketchPage } from '../src/services/sketch/sketchDraft';
import { SketchPages, buildSketchEmbed } from '../src/services/sketch/sketchExport';
import { packStrokes, sketchName, sketchStart, pageIn, unpackStrokes, withStrokes as putStrokes, writtenName, writtenOn, conflictOf } from '../src/services/sketch/sketchPage';
import { swapEmbeds, writtenLinks } from '../src/utils/embedLinks';
import { StrokeManager } from '../src/services/sketch/strokeManager';
import { mergePages, type PageContent } from '../src/services/sketch/sketchMerge';
import { onPage, writtenPart } from '../src/services/sketch/sketchRender';
import type { StoredStroke } from '../src/services/sketch/strokeManager';
import { PNG_1PX } from './helpers/meetingDocFixtures';

vi.mock('../src/services/noteEdit/applyNoteEdit', () => ({
    applyNoteEdit: async (plugin: { files: Map<string, unknown>; deny?: boolean }, t: { filePath: string; recompute: (c: string) => { ok: boolean; value: { content: string } } }) => {
        if (plugin.deny) return { ok: false, error: 'protected-path' };
        const r = t.recompute(plugin.files.get(t.filePath) as string);
        plugin.files.set(t.filePath, r.value.content);
        return ok(undefined);
    },
}));

const strokesIn = async (b: Uint8Array): Promise<StoredStroke[] | null> => (await pageIn(b))?.strokes ?? null;
const png = new Uint8Array(Buffer.from(PNG_1PX, 'base64'));
const withStrokes = async (...a: Parameters<typeof putStrokes>): Promise<Uint8Array> => (await putStrokes(...a))!;
const stroke = (x: number): StoredStroke => ({ color: '#000000', width: 3, points: [{ x, y: 10, pressure: 0.5 }, { x: x + 20, y: 30, pressure: 0.75 }] });
const START = 1798060399040;
const page = (over: Partial<SketchPage> = {}): SketchPage => ({ start: START, strokes: [stroke(5)], note: 'Inbox/Untitled.md', gone: [], picture: null, on: null, embedded: false, ...over });
const PATH = `AI-Organiser/Sketches/sketch-${START}.png`;

const DRAFTS = 'ai-organiser-sketch-pages';
function world() {
    const files = new Map<string, unknown>([['Inbox/Untitled.md', 'A line']]);
    const local: { value: unknown; full: boolean } = { value: null, full: false };
    const tfile = (path: string): TFile => Object.assign(new TFile(), { path, name: path.split('/').pop() });
    const saved = new Map<string, unknown>();
    const fail = { create: false };
    const app = {
        loadLocalStorage: (k: string) => (k === DRAFTS ? local.value : saved.get(k) ?? null), saveLocalStorage: (k: string, v: unknown) => { if (k !== DRAFTS) { saved.set(k, v === null ? null : JSON.parse(JSON.stringify(v))); return; } if (local.full && v !== null) throw new Error('quota'); local.value = v === null ? null : JSON.parse(JSON.stringify(v)); },
        metadataCache: { getFirstLinkpathDest: (l: string) => (files.has(l) ? tfile(l) : null) },
        vault: {
            getAbstractFileByPath: (p: string) => (files.has(p) ? tfile(p) : null), createFolder: async () => undefined,
            createBinary: async (p: string, d: ArrayBuffer) => { if (fail.create) throw new Error('disk'); files.set(p, new Uint8Array(d)); return tfile(p); },
            modifyBinary: async (f: TFile, d: ArrayBuffer) => { files.set(f.path, new Uint8Array(d)); },
            readBinary: async (f: TFile) => (files.get(f.path) as Uint8Array).slice().buffer, read: async (f: TFile) => files.get(f.path) as string,
        },
    };
    const plugin = { app, settings: { ...DEFAULT_SETTINGS }, files, deny: false };
    const drawn: number[] = [];
    const make = () => new SketchPages(plugin as never, async (strokes) => { drawn.push(strokes.length); return png; });
    return { files, local, plugin, make, drawn, fail, tfile, note: () => files.get('Inbox/Untitled.md') as string };
}

beforeEach(() => { vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close: () => undefined })); });

describe('the picture with its strokes', () => {
    it('gives the strokes back, once, also after it was saved again', async () => {
        const once = await withStrokes(png, START, [stroke(5)]);
        const twice = await withStrokes(once, START, [stroke(5), stroke(50)]);
        expect(await strokesIn(twice)).toEqual([stroke(5), stroke(50)]);
        expect(Buffer.from(twice).toString('latin1').split('aiSK')).toHaveLength(2);
        expect(twice.slice(-8)).toEqual(png.slice(-8));
    });
    it('a picture without strokes, a damaged part and a file that is no picture have none', async () => {
        const good = await withStrokes(png, START, [stroke(5)]);
        const at = Buffer.from(good).toString('latin1').indexOf('aiSK') + 12;
        const bad = good.slice(); bad[at] ^= 255;
        expect(await strokesIn(png)).toBeNull();
        expect(await strokesIn(bad)).toBeNull();
        expect(await strokesIn(good.slice(0, good.length - 20))).toBeNull();
        expect(await strokesIn(new Uint8Array([1, 2, 3]))).toBeNull();
    });
    it('more points than reading takes back are not written, and the caller is told', async () => {
        const many: StoredStroke = { color: '#000000', width: 3, points: Array.from({ length: 1_000_001 }, () => ({ x: 1, y: 1, pressure: 0.5 })) };
        expect(await putStrokes(png, START, [many])).toBeNull();
        const w = world();
        expect(await w.make().save(page({ strokes: [many] }))).toEqual({ ok: false, error: 'sketch-page-full' });
        expect(w.files.has(PATH)).toBe(false);
    });
    it('never reads half a page', () => {
        const whole = packStrokes([stroke(1), stroke(2)]) as unknown[];
        expect(unpackStrokes([whole[0], ['#000000', 3, [1, 2]]])).toBeNull();
        expect(unpackStrokes([whole[0], ['url(x)', 3, [1, 2, 3]]])).toBeNull();
    });
    it('is named by the moment it was begun', () => {
        expect(sketchStart(`a/${sketchName(START)}`)).toBe(START);
        expect(sketchStart('a/sketch-1798060399040 (1).png')).toBe(START);
        expect(sketchStart('a/sketch-plan.png')).toBeNull();
        expect(sketchStart(writtenName('a/sketch-1798060399040.png', 1798060399999))).toBeNull();
        expect(writtenOn(writtenName('a/sketch-1798060399040.png', 1798060399999))).toEqual({ start: 1798060399999, original: 'a/sketch-1798060399040.png' });
        expect(sketchStart('a/Pasted image 20261223111500.png')).toBeNull();
    });
    it('shows what is written, with the picture under it', () => {
        expect(writtenPart([stroke(500)], null)).toEqual({ left: 440, top: 0, width: 140, height: 90 });
        expect(writtenPart([], { width: 300, height: 200 })).toEqual({ left: 0, top: 0, width: 300, height: 200 });
    });
});

describe('a large picture', () => {
    it('is as large as the page takes it, and keeps its form', () => {
        expect(onPage({ width: 8192, height: 3000 })).toEqual({ width: 4096, height: 1500 });
        expect(onPage({ width: 1920, height: 1080 })).toEqual({ width: 1920, height: 1080 });
        expect(writtenPart([stroke(5)], { width: 300, height: 200 })).toEqual({ left: 0, top: 0, width: 300, height: 200 });
    });
});

describe('saving', () => {
    it('the same words in a code example are no page in the note', async () => {
        const w = world();
        const code = `A line\n\n\`\`\`\n${buildSketchEmbed({ path: PATH })}\n\`\`\``;
        w.files.set('Inbox/Untitled.md', code);
        expect(await w.make().save(page())).toMatchObject({ value: { inNote: true } });
        expect(w.note()).toBe(`${code}\n\n${buildSketchEmbed({ path: PATH })}\n`);
    });
    it('writes the picture, puts it in the note once, and lets the draft go', async () => {
        const w = world();
        const pages = w.make();
        const p = page();
        pages.drafts.keep(p);
        expect(w.local.value).not.toBeNull();
        expect(await pages.save(p)).toMatchObject({ value: { inNote: true } });
        expect(w.note()).toBe(`A line\n\n${buildSketchEmbed({ path: PATH })}\n`);
        expect(w.local.value).toBeNull();
        await pages.save(page({ strokes: [stroke(5), stroke(9)] }));
        expect(w.note().split('sketch-')).toHaveLength(2);
        expect(await strokesIn(w.files.get(PATH) as Uint8Array)).toHaveLength(2);
    });
    it('a stroke drawn while it was being saved keeps its draft', async () => {
        const w = world();
        const pages = w.make();
        const first = page();
        pages.drafts.keep(first);
        const saving = pages.save(first);
        pages.drafts.keep(page({ strokes: [stroke(5), stroke(9)] }));
        await saving;
        expect(Object.keys(w.local.value as object)).toEqual([String(START)]);
    });
    it.each(['before the picture', 'before the note'])('a stop %s is finished at the next start, once', async (at) => {
        const w = world();
        const p = page();
        new SketchDrafts({ load: () => w.local.value, save: (v) => { w.local.value = JSON.parse(JSON.stringify(v)); } }).keep(p);
        if (at === 'before the note') w.files.set(PATH, png);
        const again = w.make();
        expect(await again.finishLeft()).toHaveLength(1);
        expect(w.note().split('sketch-')).toHaveLength(2);
        expect(await strokesIn(w.files.get(PATH) as Uint8Array)).toEqual([stroke(5)]);
        expect(w.local.value).toBeNull();
        expect(await again.finishLeft()).toHaveLength(0);
    });
    it('a disk that fails keeps the page on the device', async () => {
        const w = world();
        w.fail.create = true;
        const pages = w.make();
        const p = page();
        pages.drafts.keep(p);
        expect((await pages.save(p)).ok).toBe(false);
        expect(w.local.value).not.toBeNull();
    });
    it('a note that is gone or protected leaves the picture, and says so', async () => {
        const w = world();
        w.plugin.deny = true;
        expect(await w.make().save(page())).toMatchObject({ value: { inNote: false } });
        expect(w.files.has(PATH)).toBe(true);
        expect(await w.make().save(page({ start: START + 1, note: 'Inbox/gone.md' }))).toMatchObject({ value: { inNote: false } });
    });
    it('a page in a protected folder is not written over', async () => {
        const w = world();
        w.files.set('Private/x.png', png);
        w.plugin.settings.protectedFolders = ['Private'];
        expect((await w.make().save(page({ picture: 'Private/x.png' }))).ok).toBe(false);
        expect(w.files.get('Private/x.png')).toBe(png);
    });
    it('says when the device has no room, so the caller writes the picture', () => {
        const w = world();
        w.local.full = true;
        expect(w.make().drafts.keep(page())).toBe(false);
    });
});

describe('opening a page again', () => {
    it('gives its strokes, or the picture itself when it has none', async () => {
        const w = world();
        const pages = w.make();
        await pages.save(page());
        expect(await pages.open(w.tfile(PATH), 'Inbox/Untitled.md')).toMatchObject({ value: { page: { strokes: [stroke(5)], on: null, embedded: true }, background: null } });
        // A page of the first version is only a picture: it is written on like any other, and stays as it is
        w.files.set('S/sketch-1798060399041.png', png);
        const old = await pages.open(w.tfile('S/sketch-1798060399041.png'), null);
        expect(old).toMatchObject({ value: { page: { strokes: [], on: 'S/sketch-1798060399041.png', picture: null } } });
    });
});

describe('writing on a picture', () => {
    const PIC = 'Inbox/Pasted image 20261224100000.png';
    const SHOWN = 'Before\n\n![[Pasted image 20261224100000.png|400]]\n\nAfter';
    async function writtenOnce() {
        const w = world();
        w.files.set(PIC, png);
        w.files.set('Inbox/Untitled.md', SHOWN.replace('Pasted', 'Inbox/Pasted'));
        const pages = w.make();
        const opened = await pages.open(w.tfile(PIC), 'Inbox/Untitled.md');
        if (!opened.ok) throw new Error(opened.error);
        const done = await pages.save({ ...opened.value.page, strokes: [stroke(5)] });
        if (!done.ok) throw new Error(done.error);
        return { w, pages, page: opened.value.page, copy: done.value.file.path };
    }
    it('leaves the picture, and the copy stands in its place at the same size', async () => {
        const { w, copy } = await writtenOnce();
        expect(w.files.get(PIC)).toBe(png);
        expect(writtenOn(copy)?.original).toBe(PIC);
        expect(w.note()).toBe(`Before\n\n![[${copy}|400]]\n\nAfter`);
    });
    it('a second save writes the same copy, and it opens again with its strokes over the picture', async () => {
        const { w, pages, page: p, copy } = await writtenOnce();
        await pages.save({ ...p, strokes: [stroke(5), stroke(9)] });
        expect([...w.files.keys()].filter((k) => k.includes('written-'))).toEqual([copy]);
        const again = await w.make().open(w.tfile(copy), 'Inbox/Untitled.md');
        expect(again).toMatchObject({ value: { page: { on: PIC, picture: copy, strokes: [stroke(5), stroke(9)] }, background: { width: 1 } } });
    });
    it('a copy whose original is gone is itself written on: nothing of it is lost', async () => {
        const { w, copy } = await writtenOnce();
        w.files.delete(PIC);
        expect(await w.make().open(w.tfile(copy), null)).toMatchObject({ value: { page: { on: copy, picture: null, strokes: [] } } });
    });
    it('the picture gone while the pad was open: the strokes are a page of their own', async () => {
        const w = world();
        w.files.set(PIC, png);
        const p = page({ on: PIC, start: START + 7 });
        w.files.delete(PIC);
        expect(await w.make().save(p)).toMatchObject({ value: { inNote: true, file: { path: `AI-Organiser/Sketches/sketch-${START + 7}.png` } } });
    });
    it('is refused before writing where the note may not change, or the picture is too large', async () => {
        const w = world();
        w.files.set('Free/x.png', png);
        w.plugin.settings.protectedFolders = ['Inbox'];
        expect(await w.make().open(w.tfile('Free/x.png'), 'Inbox/Untitled.md')).toEqual({ ok: false, error: 'protected-path' });
        const large = png.slice(); new DataView(large.buffer).setUint32(16, 60_000); new DataView(large.buffer).setUint32(20, 60_000);
        w.files.set('Free/x.png', large);
        expect(await w.make().open(w.tfile('Free/x.png'), null)).toEqual({ ok: false, error: 'sketch-picture-too-large' });
    });
    it('a draft of the earlier version that lay on a picture is written on it, beside it', async () => {
        const w = world();
        w.files.set(PIC, png);
        w.local.value = { [START]: { start: START, strokes: packStrokes([stroke(5)]), note: 'Inbox/Untitled.md', picture: PIC, flat: true, embedded: true } };
        await w.make().finishLeft();
        expect(w.files.get(PIC)).toBe(png);
        expect(await strokesIn(w.files.get(writtenName(PIC, START)) as Uint8Array)).toEqual([stroke(5)]);
    });
});

describe('one page on two devices', () => {
    const keyed = (x: number, key: string): StoredStroke => ({ ...stroke(x), key });
    const file = async (w: ReturnType<typeof world>): Promise<string[]> => ((await strokesIn(w.files.get(PATH) as Uint8Array)) ?? []).map((s) => s.key ?? '').sort();
    it('a save keeps what the other device put in the file, and hands it to the open pad', async () => {
        const w = world();
        await w.make().save(page({ strokes: [keyed(5, 'a')] }));
        w.files.set(PATH, await withStrokes(png, START, [keyed(5, 'a'), keyed(9, 'tablet')]));
        const saved = await w.make().save(page({ strokes: [keyed(5, 'a'), keyed(7, 'computer')], picture: PATH, embedded: true }));
        expect(saved).toMatchObject({ value: { added: [{ key: 'tablet' }] } });
        expect(await file(w)).toEqual(['a', 'computer', 'tablet']);
    });
    it('strokes that a sync dropped go back in, once, also after a new start', async () => {
        const w = world();
        await w.make().save(page({ strokes: [keyed(5, 'a'), keyed(7, 'computer')] }));
        w.files.set(PATH, await withStrokes(png, START, [keyed(5, 'a'), keyed(9, 'tablet')]));
        const later = w.make();
        expect(later.wrote(PATH)).toBe(true);
        expect(await later.check(PATH)).toEqual(ok(true));
        expect(await file(w)).toEqual(['a', 'computer', 'tablet']);
        expect(await later.check(PATH)).toEqual(ok(false));
    });
    it('what either device erased stays away', async () => {
        const w = world();
        await w.make().save(page({ strokes: [keyed(5, 'a'), keyed(7, 'b')] }));
        w.files.set(PATH, await withStrokes(png, START, [keyed(7, 'b')], ['a']));
        expect(await w.make().check(PATH)).toEqual(ok(false));
        expect(await file(w)).toEqual(['b']);
        await w.make().save(page({ strokes: [keyed(5, 'a')], gone: ['b'], picture: PATH }));
        expect(await file(w)).toEqual([]);
    });
    it('an erasure that a sync dropped is done again, and what the other added stays', async () => {
        const w = world();
        await w.make().save(page({ strokes: [keyed(5, 'a')], gone: ['x'] }));
        w.files.set(PATH, await withStrokes(png, START, [keyed(5, 'a'), keyed(7, 'x'), keyed(9, 'y')]));
        expect(await w.make().check(PATH)).toEqual(ok(true));
        expect(await file(w)).toEqual(['a', 'y']);
        expect(await w.make().check(PATH)).toEqual(ok(false));
    });
    it('what another device erased is remembered, so an older version that comes later cannot bring it back', async () => {
        const w = world();
        await w.make().save(page({ strokes: [keyed(5, 'a'), keyed(7, 'b')] }));
        w.files.set(PATH, await withStrokes(png, START, [keyed(7, 'b')], ['a']));
        await w.make().check(PATH);
        w.files.set(PATH, await withStrokes(png, START, [keyed(5, 'a'), keyed(7, 'b')]));
        expect(await w.make().check(PATH)).toEqual(ok(true));
        expect(await file(w)).toEqual(['b']);
    });
    it('both devices end with the same page, the same stroke on top', () => {
        const [a, b] = [{ strokes: [keyed(1, 'k'), keyed(5, 'a')], gone: [] }, { strokes: [keyed(1, 'k'), keyed(9, 'b')], gone: ['x'] }];
        expect(mergePages(a, b)).toEqual(mergePages(b, a));
    });
    it('a picture that is called conflict itself is no conflict copy', () => {
        const name = writtenName('Files/Conflict map (conflict zones).png', START);
        expect(conflictOf(name)).toBeNull();
        expect(conflictOf(name.replace(/\.png$/, ' (Conflicted copy).png'))).toBe(name);
    });
    it('a conflict copy of a sync service goes into its page; a copy the person made does not', async () => {
        const w = world();
        const other = `AI-Organiser/Sketches/sketch-${START} (Conflicted copy tablet).png`;
        w.files.set(PATH, await withStrokes(png, START, [keyed(5, 'a')]));
        w.files.set(other, await withStrokes(png, START, [keyed(9, 'b')]));
        expect(await w.make().check(other)).toEqual(ok(true));
        expect(await file(w)).toEqual(['a', 'b']);
        expect(conflictOf(`S/sketch-${START}.sync-conflict-20261224-101010-ABC.png`)).toBe(`S/sketch-${START}.png`);
        expect(conflictOf(`S/sketch-${START} 1.png`)).toBeNull();
    });
});

describe('the note a page goes into', () => {
    it('that shows the picture in a table keeps the size and the table', () => {
        const row = '| ![[photo.jpg\\|300]] | words |';
        expect(writtenLinks(row)).toMatchObject([{ name: 'photo.jpg', embed: true }]);
        expect(swapEmbeds(row, (n) => n === 'photo.jpg', 'photo.jpg written-1.png')).toBe('| ![[photo.jpg written-1.png\\|300]] | words |');
        expect(writtenLinks('[[Note#Part|name]] [[Note^b]] [[Plain]]').map((l) => l.name)).toEqual(['Note', 'Note', 'Plain']);
    });
    it('a Markdown embed stays a link that works, whatever the name', () => {
        const to = 'Files/photo #1 100% (a).png';
        for (const from of ['![](x%20y.jpg)', '![](<x y.jpg>)']) {
            const now = swapEmbeds(from, (n) => n === 'x y.jpg', to)!;
            expect(writtenLinks(now)).toMatchObject([{ name: to, embed: true }]);
            expect(now).not.toContain('#');
        }
    });
    it('a page in a folder with a sign of its own is still shown', () => {
        const path = 'Pages #1/sketch-1.png';
        expect(writtenLinks(buildSketchEmbed({ path }))).toMatchObject([{ name: path, embed: true }]);
        expect(swapEmbeds('![[x.png|300]]', () => true, path)).toBe('![300](Pages%20%231/sketch-1.png)');
        expect(buildSketchEmbed({ path: 'Pages/a b.png' })).toBe('![[Pages/a b.png]]');
    });
    it('a page that nothing could take is tried again until it is in the vault', async () => {
        const w = world();
        const pages = w.make();
        w.local.full = true;
        w.fail.create = true;
        expect(pages.drafts.keep(page())).toBe(false);
        expect((await pages.save(page())).ok).toBe(false);
        const jobs: Array<() => void> = [];
        vi.stubGlobal('window', { setTimeout: (f: () => void) => jobs.push(f), clearTimeout: () => undefined });
        Object.assign(w.plugin, { register: () => undefined });
        pages.saveLater(page());
        jobs.shift()!();
        await vi.waitFor(() => expect(jobs).toHaveLength(1));
        w.fail.create = false;
        jobs.shift()!();
        await vi.waitFor(() => expect(w.note()).toContain(PATH));
        expect(jobs).toHaveLength(0);
        vi.unstubAllGlobals();
    });
    it('a page too large to remember leaves what is remembered of the others', () => {
        let kept: unknown = null;
        const saved = new SavedPages({ load: () => kept, save: (v) => { kept = v; } });
        const page = (n: number): PageContent => { const m = new StrokeManager(); m.startStroke(1, 1, 0.5, '#000000', 3); m.commitStroke(); return { strokes: m.getStrokes(), gone: Array.from({ length: n }, (_, i) => `gone-${i}-${'x'.repeat(80)}`) }; };
        saved.remember('a.png', page(1));
        saved.remember('b.png', page(40_000));
        expect(saved.paths()).toEqual(['a.png']);
    });
    it('a line stays as thick on a page that is shown small', () => {
        const widths = [3, 5, 8].map((w) => { const m = new StrokeManager(); m.startStroke(1, 1, 0.5, '#000000', w / 0.1); return m.commitStroke()?.width; });
        expect(new Set(widths).size).toBe(3);
    });
    it('that only names the file, or shows another of that name, still gets the page', async () => {
        const w = world();
        w.files.set('Inbox/Untitled.md', `See sketch-${START}.png and ![[Other/sketch-${START}.png]]`);
        await w.make().save(page());
        expect(w.note()).toContain(buildSketchEmbed({ path: PATH }));
    });
    it('that is protected is not written, also when it is open', async () => {
        const w = world();
        w.plugin.settings = { ...w.plugin.settings, protectedFolders: ['Inbox'] };
        const editor = { getCursor: vi.fn(), setCursor: vi.fn(), replaceRange: vi.fn(), replaceSelection: vi.fn() };
        const place = { view: { file: { path: 'Inbox/Untitled.md' }, getMode: () => 'source' }, editor };
        const saved = await w.make().save(page(), place as never);
        expect(saved.ok && saved.value.inNote).toBe(false);
        expect([editor.replaceRange.mock.calls.length, editor.replaceSelection.mock.calls.length]).toEqual([0, 0]);
        expect(w.files.has(PATH)).toBe(true);
    });
});
