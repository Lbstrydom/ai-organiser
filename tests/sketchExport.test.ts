// @vitest-environment happy-dom
/** A page of the sketch pad: strokes inside the picture, kept on the device, saved in the right order, opened again. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import { ok } from '../src/core/result';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { SketchDrafts, type SketchPage } from '../src/services/sketch/sketchDraft';
import { SketchPages, buildSketchEmbed } from '../src/services/sketch/sketchExport';
import { packStrokes, sketchName, sketchStart, strokesIn, unpackStrokes, withStrokes } from '../src/services/sketch/sketchPage';
import { writtenPart } from '../src/services/sketch/sketchRender';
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

const png = new Uint8Array(Buffer.from(PNG_1PX, 'base64'));
const stroke = (x: number): StoredStroke => ({ color: '#000000', width: 3, points: [{ x, y: 10, pressure: 0.5 }, { x: x + 20, y: 30, pressure: 0.75 }] });
const START = 1798060399040;
const page = (over: Partial<SketchPage> = {}): SketchPage => ({ start: START, strokes: [stroke(5)], note: 'Inbox/Untitled.md', picture: null, flat: false, embedded: false, ...over });
const PATH = `AI-Organiser/Sketches/sketch-${START}.png`;

function world() {
    const files = new Map<string, unknown>([['Inbox/Untitled.md', 'A line']]);
    const local: { value: unknown; full: boolean } = { value: null, full: false };
    const tfile = (path: string): TFile => Object.assign(new TFile(), { path, name: path.split('/').pop() });
    const fail = { create: false };
    const app = {
        loadLocalStorage: () => local.value, saveLocalStorage: (_k: string, v: unknown) => { if (local.full && v !== null) throw new Error('quota'); local.value = v === null ? null : JSON.parse(JSON.stringify(v)); },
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

beforeEach(() => { vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1 })); });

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
    it('more points than reading takes back are not written: the page stays a picture', async () => {
        const many: StoredStroke = { color: '#000000', width: 3, points: Array.from({ length: 1_000_001 }, () => ({ x: 1, y: 1, pressure: 0.5 })) };
        expect(await withStrokes(png, START, [many])).toBe(png);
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
        expect(sketchStart('a/Pasted image 20261223111500.png')).toBeNull();
    });
    it('shows what is written, with the picture under it', () => {
        expect(writtenPart([stroke(500)], null)).toEqual({ left: 440, top: 0, width: 140, height: 90 });
        expect(writtenPart([], { width: 300, height: 200 })).toEqual({ left: 0, top: 0, width: 360, height: 260 });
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
        expect(await pages.open(w.tfile(PATH), START, 'Inbox/Untitled.md')).toMatchObject({ value: { page: { strokes: [stroke(5)], flat: false, embedded: true }, background: null } });
        w.files.set('S/sketch-1798060399041.png', png);
        const old = await pages.open(w.tfile('S/sketch-1798060399041.png'), 1798060399041, null);
        expect(old).toMatchObject({ value: { page: { strokes: [], flat: true } } });
        if (!old.ok) return;
        await pages.save({ ...old.value.page, strokes: [stroke(5)] });
        // Now a picture with the new strokes in it: read alone they would not be the page
        expect(await strokesIn(w.files.get('S/sketch-1798060399041.png') as Uint8Array)).toBeNull();
    });
});

describe('the note a page goes into', () => {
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
