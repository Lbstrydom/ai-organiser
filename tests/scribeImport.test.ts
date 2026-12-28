/** The Scribe import on synthetic files with the layout of real exports: what is read, what is new, what may be removed. */
import * as crypto from 'node:crypto';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ok, err, type Result } from '../src/core/result';
import { THUMB_H, THUMB_W, type DocInk, type DocPage, type ScribeDocument, type ScribePictures } from '../src/services/scribe/scribeDocument';
import { parseScribeDocument, type ParsedBook, type ParsedNotebook } from '../src/services/scribe/scribeParse';
import { baseName, identify } from '../src/services/scribe/scribePlan';
import { onlyBlocks, noteOf, planSource, runSource, type ImportEnv, type ImportFile, type NotePort } from '../src/services/scribe/scribeImport';
import { decodeRecord, emptyRecord, type RecordPort, type ScribeRecord } from '../src/services/scribe/scribeRecord';
import { moveToBin, removable, sortCopies, type FolderFile } from '../src/services/scribe/scribeCleanup';
import type { NodeDeps } from '../src/services/offload/fingerprint';
import { identityOf } from '../src/services/localFolder/sourceFolder';
import { crossedOutMaths, findBlocks } from '../src/services/scribe/scribeNote';
import { SCRIBE_MARKER } from '../src/ui/editor/scribeMarkerLines';

const hash = (text: string): Promise<string> => Promise.resolve(createHash('sha256').update(text).digest('hex'));

// ── Synthetic documents ─────────────────────────────────────────────────────

interface Item { head: string; body?: string[]; date?: string; ink?: boolean; chapter?: string }
const ink = (y: number, seed: number): DocInk => ({ rect: [100, y - 6, 160, y + 6], strokes: [[100, y, 120 + seed, y + 4, 140, y - 3, 160, y + seed]] });

/** A book export: a title page head, the count line, then the items, a few per page. */
function bookDoc(items: Item[], declared = items.length): ScribeDocument {
    const pages: DocPage[] = [];
    let page: DocPage;
    let y = 0;
    const newPage = (): void => {
        page = { width: 1036, height: 1372, texts: [], inks: [], images: [] };
        pages.push(page);
        y = 1300;
        page.texts.push({ text: String(pages.length), x: 975, y: 44, h: 14 });
    };
    const line = (text: string, x: number, h = 18): void => { page.texts.push({ text, x, y, h }); y -= 30; };
    newPage();
    line('A Made Up Title', 212);
    line('by Nobody Real', 212);
    line('kshare?asin=B000000001', 212);
    line(`Annotations (${declared})`, 50);
    line('• 2 Highlights | Yellow (2)', 58);
    items.forEach((item, i) => {
        if (y < 260) newPage();
        if (item.chapter) line(item.chapter, 50);
        line(item.head, 66);
        if (item.ink) { page.inks.push(ink(y, i)); y -= 30; }
        for (const body of item.body ?? []) line(body, 82);
        line(item.date ?? '15 Nov 2026', 66, 14);
    });
    return { pages };
}

const thumbOf = (cells: number[]): string => {
    const bytes = new Uint8Array((THUMB_W * THUMB_H) / 8);
    for (const c of cells) bytes[c >> 3] |= 128 >> (c & 7);
    return btoa(String.fromCharCode(...bytes));
};
const range = (from: number, n: number): number[] => Array.from({ length: n }, (_, i) => from + i);

/** A notebook export: one picture per page and the "N of M" foot line. */
const notebookDoc = (pictures: Array<{ id: string; cells: number[] }>): ScribeDocument => ({
    pages: pictures.map((p, i) => ({
        width: 595, height: 842, inks: [],
        texts: [{ text: `${i + 1} of ${pictures.length}`, x: 280, y: 24, h: 10 }],
        images: [{ hash: p.id, width: 1860, height: 2480, thumb: thumbOf(p.cells), inkShare: p.cells.length ? 0.05 : 0 }],
    })),
});

const file = (doc: ScribeDocument, name: string, mtime: number): ImportFile => {
    const parsed = parseScribeDocument(doc);
    if (parsed.kind === 'unknown') throw new Error('not an export');
    return { name, mtime, parsed, sha: createHash('sha256').update(JSON.stringify(doc)).digest('hex') };
};

// ── A vault and a record in memory ──────────────────────────────────────────

function world() {
    const notes = new Map<string, string>();
    let record: ScribeRecord = emptyRecord();
    const sent: string[] = [];
    let answers = 0;
    let failing = false;
    let declining = false;
    const port: NotePort = {
        exists: (p) => notes.has(p),
        read: (p) => Promise.resolve(notes.get(p) ?? ''),
        find: (id) => Promise.resolve([...notes].find(([, c]) => c.includes(id.replace(/^book-/, '')))?.[0] ?? null),
        others: (asin) => Promise.resolve([...notes].filter(([, c]) => c.includes(asin) && !c.includes('<!-- aio:scribe ')).map(([p]) => p)),
        freePath: (name) => Promise.resolve(`Kindle/${name}.md`),
        create: (p, c) => { notes.set(p, c); return Promise.resolve(ok(undefined)); },
        edit: (p, _baseline, recompute) => { notes.set(p, recompute(notes.get(p) ?? '')); return Promise.resolve(ok(undefined)); },
        picture: (_note, name) => Promise.resolve(ok(`Kindle/attachments/${name}`)),
        resolve: (link) => `Kindle/attachments/${link.slice(link.lastIndexOf('/') + 1)}`,
    };
    const store: RecordPort = {
        load: () => Promise.resolve(ok(structuredClone(record))),
        change: (mutate) => { const next = structuredClone(record); mutate(next); record = next; return Promise.resolve(ok(structuredClone(next))); },
    };
    const pictures: ScribePictures = { render: () => Promise.resolve(new Uint8Array([1])), close: () => undefined };
    const env: ImportEnv = {
        record: store, notes: port, hash,
        pictures: () => Promise.resolve(ok(pictures)),
        read: (_p, kind): Promise<Result<string>> => {
            if (declining) return Promise.resolve(err('scribe-declined'));
            if (failing) return Promise.resolve(err('scribe-unread'));
            sent.push(kind);
            return Promise.resolve(ok(`reading ${++answers}`));
        },
        style: 'blockquote', cover: false, now: () => 0,
        text: { unread: 'Could not be read', declined: 'The service declined', newReading: 'New reading', picture: 'Picture', openFull: 'Open', aiRead: 'Read by AI.' },
    };
    const run = async (sourceId: string, ...files: ImportFile[]) => {
        const plan = await planSource(env, sourceId, files);
        if (!plan.ok) throw new Error(plan.error);
        const report = await runSource(env, plan.value);
        if (!report.ok) throw new Error(report.error);
        return { plan: plan.value, report: report.value, content: notes.get(report.value.notePath) ?? '' };
    };
    return { notes, env, run, sent, record: () => structuredClone(record), setFailing: (v: boolean) => { failing = v; }, setDeclining: (v: boolean) => { declining = v; } };
}

const BOOK = 'book-B000000001';
const first: Item[] = [
    { head: 'Page 3 | Highlight (Yellow)', body: ['The first passage.'], chapter: 'One' },
    { head: 'Page 9 | Note', ink: true },
    { head: 'Page 12 | Bookmark (Blue)' },
];
const later: Item[] = [
    first[0],
    { head: 'Page 5 | Highlight (Yellow)', body: ['A passage added between.'] },
    first[1],
    first[2],
    { head: 'Page 20 | Underline (Default)', body: ['The last passage.'] },
];

describe('reading a book export', () => {
    it('takes each item with its place, colour, date and words, and knows when some are missing', () => {
        const parsed = parseScribeDocument(bookDoc(first)) as ParsedBook;
        expect(parsed).toMatchObject({ kind: 'book', title: 'A Made Up Title', author: 'Nobody Real', asin: 'B000000001', declared: 3, complete: true });
        expect(parsed.items.map((i) => [i.kind, i.place, i.color, i.text, i.ink.length])).toEqual([
            ['highlight', '3', 'yellow', 'The first passage.', 0],
            ['note', '9', undefined, '', 1],
            ['bookmark', '12', 'blue', '', 0],
        ]);
        expect((parseScribeDocument(bookDoc(first, 4)) as ParsedBook).complete).toBe(false);
    });

    it('keeps a bullet line inside a highlight, and tells a page from a location', async () => {
        const items: Item[] = [{ head: 'Page 7 | Highlight (Yellow)', body: ['Two things:', '• first principle'] }];
        expect((parseScribeDocument(bookDoc(items)) as ParsedBook).items[0].text).toContain('• first principle');
        const w = world();
        await w.run(BOOK, file(bookDoc([{ head: 'Page 7 | Highlight (Yellow)', body: ['Same.'] }]), 'b.pdf', 1));
        const second = await w.run(BOOK, file(bookDoc([{ head: 'Location 7 | Highlight (Yellow)', body: ['Same.'] }]), 'b (1).pdf', 2));
        expect(second.report.added).toBe(1);
    });

    it('refuses a layout it does not know', () => {
        expect(parseScribeDocument({ pages: [{ width: 500, height: 700, texts: [{ text: 'A letter', x: 10, y: 600, h: 12 }], inks: [], images: [] }] })).toEqual({ kind: 'unknown' });
    });

    it('joins highlight pieces of one sentence and keeps two sentences apart', async () => {
        const w = world();
        const pieces: Item[] = ['a sentence that is', 'cut in three', 'pieces.'].map((t, i) => ({ head: 'Page 4 | Highlight (Yellow)', body: [i === 0 ? 'A sentence that is' : t] }));
        const { content, report } = await w.run(BOOK, file(bookDoc([...pieces, { head: 'Page 4 | Highlight (Yellow)', body: ['Another one.'] }]), 'b.pdf', 1));
        expect(content).toContain('A sentence that is cut in three pieces.');
        expect(findBlocks(content)).toHaveLength(2);
        expect(report.added).toBe(4);
    });
});

describe('sharing a book again', () => {
    it('adds only the new items, in book order, and keeps what the person typed', async () => {
        const w = world();
        const made = await w.run(BOOK, file(bookDoc(first), 'b.pdf', 1));
        w.notes.set(made.report.notePath, `${made.content}\nMy own thoughts.\n`);
        const again = await w.run(BOOK, file(bookDoc(later), 'b (1).pdf', 2));
        expect(again.report).toMatchObject({ created: false, added: 2 });
        expect(w.sent).toEqual(['handwriting']);
        expect(again.content).toContain('My own thoughts.');
        expect(again.content.indexOf('A passage added between.')).toBeGreaterThan(again.content.indexOf('The first passage.'));
        expect(again.content.indexOf('A passage added between.')).toBeLessThan(again.content.indexOf('reading 1'));
        for (const words of ['The first passage.', 'A passage added between.', 'The last passage.', 'reading 1']) {
            expect(again.content.split(words)).toHaveLength(2);
        }
        const third = await w.run(BOOK, file(bookDoc(later), 'b (2).pdf', 3));
        expect(third.report.added).toBe(0);
        expect(third.content).toBe(again.content);
    });

    it('puts a new item under its own chapter, also at the end of an earlier one', async () => {
        const w = world();
        const a: Item = { head: 'Page 3 | Highlight (Yellow)', body: ['In chapter one.'], chapter: 'One' };
        const b: Item = { head: 'Page 30 | Highlight (Yellow)', body: ['In chapter two.'], chapter: 'Two' };
        await w.run(BOOK, file(bookDoc([a, b]), 'b.pdf', 1));
        const again = await w.run(BOOK, file(bookDoc([a, { head: 'Page 8 | Highlight (Yellow)', body: ['Late in chapter one.'] }, b]), 'b (1).pdf', 2));
        const at = (words: string): number => again.content.indexOf(words);
        expect(at('Late in chapter one.')).toBeGreaterThan(at('In chapter one.'));
        expect(at('Late in chapter one.')).toBeLessThan(at('## Two'));
    });

    it('a new chapter does not take over the items of the next one', async () => {
        const w = world();
        const a: Item = { head: 'Page 3 | Highlight (Yellow)', body: ['In chapter one.'], chapter: 'One' };
        const c: Item = { head: 'Page 30 | Highlight (Yellow)', body: ['In chapter three.'], chapter: 'Three' };
        await w.run(BOOK, file(bookDoc([a, c]), 'b.pdf', 1));
        const b: Item = { head: 'Page 15 | Highlight (Yellow)', body: ['In chapter two.'], chapter: 'Two' };
        const again = await w.run(BOOK, file(bookDoc([a, b, c]), 'b (1).pdf', 2));
        const order = ['## One', 'In chapter one.', '## Two', 'In chapter two.', '## Three', 'In chapter three.'].map((s) => again.content.indexOf(s));
        expect(order).toEqual([...order].sort((x, y) => x - y));
    });

    it('an older copy that arrives late only adds what is missing', async () => {
        const w = world();
        await w.run(BOOK, file(bookDoc(later), 'b (1).pdf', 2));
        const old = await w.run(BOOK, file(bookDoc(first), 'b.pdf', 1));
        expect(old.report.added).toBe(0);
    });

    it('with a lost record, the markers in the note stop a second copy', async () => {
        const w = world();
        const made = await w.run(BOOK, file(bookDoc(first), 'b.pdf', 1));
        await w.env.record.change((r) => { r.sources = {}; r.files = {}; });
        const again = await w.run(BOOK, file(bookDoc(first), 'b.pdf', 1));
        expect(again.report.added).toBe(0);
        expect(again.content).toBe(made.content);
    });
});

describe('a book that already has a note from another importer', () => {
    const theirs = '---\nkindle-sync:\n  asin: B000000001\n---\n# Their note\n\n> The first\n> passage.\n\nMy remark.\n';

    it('adds to it only what it lacks, keeps their text and properties, and follows it when it is moved', async () => {
        const w = world();
        w.notes.set('Filed/Their note.md', theirs);
        const plan = await planSource(w.env, BOOK, [file(bookDoc(first), 'b.pdf', 1)], 'Filed/Their note.md');
        if (!plan.ok) throw new Error(plan.error);
        expect(plan.value.present).toHaveLength(1);
        const report = await runSource(w.env, plan.value);
        expect(report.ok && report.value).toMatchObject({ created: false, added: 2 });
        const content = w.notes.get('Filed/Their note.md')!;
        expect(content).toContain('My remark.');
        expect(content).not.toContain('The first passage.');
        expect(content).not.toContain('highlights_count');
        expect(w.notes.size).toBe(1);
        const again = await w.run(BOOK, file(bookDoc(later), 'b (1).pdf', 2));
        expect(again.report).toMatchObject({ created: false, added: 2, notePath: 'Filed/Their note.md' });
        expect(again.content).not.toContain('highlights_count');
    });

    it('its own note is found after a move, so no second one is made', async () => {
        const w = world();
        const made = await w.run(BOOK, file(bookDoc(first), 'b.pdf', 1));
        w.notes.delete(made.report.notePath);
        w.notes.set('Archive/moved.md', made.content);
        const again = await w.run(BOOK, file(bookDoc(later), 'b (1).pdf', 2));
        expect(again.report).toMatchObject({ created: false, notePath: 'Archive/moved.md', added: 2 });
        expect(w.notes.size).toBe(1);
    });
});

// ── Notebooks ───────────────────────────────────────────────────────────────

const p1 = { id: 'p1', cells: range(0, 40) };
const p2 = { id: 'p2', cells: range(400, 40) };
const p3 = { id: 'p3', cells: range(800, 40) };
const p2more = { id: 'p2b', cells: range(400, 90) };
const identity = async (doc: ScribeDocument, name: string, record: ScribeRecord) => identify(parseScribeDocument(doc) as ParsedNotebook, name, record, hash);

describe('a notebook', () => {
    it('is the same one only when the name and a page agree', async () => {
        const w = world();
        expect(baseName('Plans (3).pdf')).toBe('Plans');
        const start = await identity(notebookDoc([p1, p2]), 'Plans.pdf', w.record());
        expect(start.kind).toBe('new');
        await w.run(start.sourceId, file(notebookDoc([p1, p2]), 'Plans.pdf', 1));
        expect(await identity(notebookDoc([p1, p2, p3]), 'Plans (1).pdf', w.record())).toMatchObject({ kind: 'known', sourceId: start.sourceId });
        expect((await identity(notebookDoc([p3]), 'Plans (1).pdf', w.record())).kind).toBe('ask');
    });

    it('sends only the new page', async () => {
        const w = world();
        await w.run('notebook-aa', file(notebookDoc([p1, p2]), 'Plans.pdf', 1));
        const again = await w.run('notebook-aa', file(notebookDoc([p1, p2, p3]), 'Plans (1).pdf', 2));
        expect(again.report.added).toBe(1);
        expect(w.sent).toHaveLength(3);
        expect(again.content.match(/^## Page \d+$/gm)).toEqual(['## Page 1', '## Page 2', '## Page 3']);
    });

    it('an added-to page takes the place of the old one', async () => {
        const w = world();
        await w.run('notebook-aa', file(notebookDoc([p1, p2]), 'Plans.pdf', 1));
        const again = await w.run('notebook-aa', file(notebookDoc([p1, p2more]), 'Plans (1).pdf', 2));
        expect(again.content).not.toContain('reading 2');
        expect(again.content).toContain('reading 3');
    });

    it('a late older copy, or a lost record, does not bring a replaced page back', async () => {
        const w = world();
        const old = file(notebookDoc([p1, p2]), 'Plans.pdf', 1);
        await w.run('notebook-aa', old);
        const newer = file(notebookDoc([p1, p2more]), 'Plans (1).pdf', 2);
        const replaced = await w.run('notebook-aa', newer);
        expect((await w.run('notebook-aa', old)).report.added).toBe(0);
        await w.env.record.change((r) => { r.sources = {}; r.files = {}; });
        const again = await w.run('notebook-aa', newer);
        expect(again.report.added).toBe(0);
        expect(again.content.match(/^## Page/gm)).toHaveLength(replaced.content.match(/^## Page/gm)!.length);
    });

    it('keeps words the person typed through two later changes of that page', async () => {
        const w = world();
        const made = await w.run('notebook-aa', file(notebookDoc([p1, p2]), 'Plans.pdf', 1));
        w.notes.set(made.report.notePath, made.content.replace('reading 2', 'reading 2, and my correction'));
        const second = await w.run('notebook-aa', file(notebookDoc([p1, p2more]), 'Plans (1).pdf', 2));
        expect(second.content).toContain('my correction');
        expect(second.content).toContain('reading 3');
        const third = await w.run('notebook-aa', file(notebookDoc([p1, { id: 'p2c', cells: range(400, 140) }]), 'Plans (2).pdf', 3));
        expect(third.content).toContain('my correction');
        expect(third.content).toContain('reading 4');
    });

    it('renumbers pages that were only moved, and offers the old copy of an added-to page', async () => {
        const w = world();
        const old = file(notebookDoc([p1, p2]), 'Plans.pdf', 1);
        const moved = file(notebookDoc([p2more, p1]), 'Plans (1).pdf', 2);
        await w.run('notebook-aa', old);
        const swapped = await w.run('notebook-aa', moved);
        expect(swapped.content.indexOf('## Page 2')).toBeLessThan(swapped.content.indexOf('## Page 1'));
        const read = (p: string): Promise<string | null> => Promise.resolve(w.notes.get(p) ?? null);
        expect((await removable(w.record(), [inFolder(old), inFolder(moved)], read, hash)).map((f) => f.name)).toEqual(['Plans.pdf']);
        const back = await w.run('notebook-aa', file(notebookDoc([p1, p2more]), 'Plans (2).pdf', 3));
        expect(back.content.indexOf('## Page 1')).toBeLessThan(back.content.indexOf('## Page 2'));
    });

    it('an older, shorter copy that adds a page leaves the page count', async () => {
        const w = world();
        await w.run('notebook-aa', file(notebookDoc([p1, p2]), 'Plans (1).pdf', 2));
        const old = await w.run('notebook-aa', file(notebookDoc([p3]), 'Plans.pdf', 1));
        expect(old.content).toContain('pages: 2');
    });

    it('a page the AI could not read is kept as a picture and can be read later', async () => {
        const w = world();
        w.setFailing(true);
        const made = await w.run('notebook-aa', file(notebookDoc([p1]), 'Plans.pdf', 1));
        expect(made.report.unread).toBe(1);
        expect(made.content).toContain('Could not be read');
        w.setFailing(false);
        const again = await w.run('notebook-aa', file(notebookDoc([p1]), 'Plans.pdf', 1));
        expect(again.report).toMatchObject({ added: 0, updated: 1 });
        expect(again.content).toContain('reading 1');
        expect(again.content).not.toContain('Could not be read');
    });
});

// ── Removing older copies ───────────────────────────────────────────────────

const inFolder = (f: ImportFile): FolderFile => ({ name: f.name, path: `/k/${f.name}`, fid: f.name, size: 1, mtimeMs: f.mtime, sha: f.sha });

describe('what may go to the bin', () => {
    const setUp = async () => {
        const w = world();
        const old = file(bookDoc(first), 'b.pdf', 1);
        const newer = file(bookDoc(later), 'b (1).pdf', 2);
        await w.run(BOOK, old);
        const made = await w.run(BOOK, newer);
        const read = (p: string): Promise<string | null> => Promise.resolve(w.notes.get(p) ?? null);
        return { w, old, newer, made, read, folder: [inFolder(old), inFolder(newer)] };
    };
    const names = (files: FolderFile[]): string[] => files.map((f) => f.name);

    it('offers the older copy and never the newest', async () => {
        const s = await setUp();
        expect(names(await removable(s.w.record(), s.folder, s.read, hash))).toEqual(['b.pdf']);
    });

    it('offers nothing without the newer copy, the note, a block of the note, or a full read', async () => {
        const s = await setUp();
        expect(await removable(s.w.record(), [inFolder(s.old)], s.read, hash)).toEqual([]);
        expect(await removable(s.w.record(), s.folder, () => Promise.resolve(null), hash)).toEqual([]);
        expect(await removable(s.w.record(), s.folder, () => Promise.resolve(s.made.content.replace(/<!-- aio:scribe [^>]*-->[\s\S]*?<!-- \/aio:scribe -->/, '')), hash)).toEqual([]);
        expect(await removable(s.w.record(), s.folder, () => Promise.resolve(s.made.content.replace('The first passage.', '')), hash)).toEqual([]);
        const partial = s.w.record();
        partial.files[s.old.sha].complete = false;
        expect(await removable(partial, s.folder, s.read, hash)).toEqual([]);
        const unread = s.w.record();
        unread.sources[BOOK].blocks[0].unread = true;
        expect(await removable(unread, s.folder, s.read, hash)).toEqual([]);
    });
});

describe('the stored record', () => {
    it('starts empty and refuses a shape it does not know', () => {
        expect(decodeRecord(undefined)).toEqual(ok(emptyRecord()));
        expect(decodeRecord({ v: 2 }).ok).toBe(false);
        expect(decodeRecord({ v: 1, sources: { x: {} }, files: {}, readings: {} }).ok).toBe(false);
    });
});

describe('the last check before the bin', () => {
    it('moves only the very file that was offered', async () => {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aio-scribe-')));
        try {
            const at = path.join(dir, 'b.pdf');
            fs.writeFileSync(at, 'first');
            vi.stubGlobal('window', globalThis);
            const deps = { fs, path, crypto } as unknown as NodeDeps;
            const stat = fs.lstatSync(at, { bigint: true });
            const offered: FolderFile = { name: 'b.pdf', path: at, fid: identityOf(stat), size: 5, mtimeMs: Number(stat.mtimeMs), sha: createHash('sha256').update('first').digest('hex') };
            const trashed: string[] = [];
            const trash = (p: string): Promise<void> => { trashed.push(p); return Promise.resolve(); };
            expect((await moveToBin(deps, dir, { ...offered, sha: 'other' }, trash)).ok).toBe(false);
            fs.writeFileSync(at, 'other');
            expect((await moveToBin(deps, dir, offered, trash)).ok).toBe(false);
            expect(trashed).toEqual([]);
            fs.writeFileSync(at, 'first');
            const again = fs.lstatSync(at, { bigint: true });
            expect((await moveToBin(deps, dir, { ...offered, fid: identityOf(again), mtimeMs: Number(again.mtimeMs) }, trash)).ok).toBe(true);
            expect(trashed).toEqual([at]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('a picture the AI service declines', () => {
    const items: Item[] = [{ head: 'Page 9 | Note', ink: true }];

    it('is told apart from one that could not be read, and read again only when asked', async () => {
        const w = world();
        w.setDeclining(true);
        const made = await w.run(BOOK, file(bookDoc(items), 'b.pdf', 1));
        expect(made.report).toMatchObject({ unread: 0, declinedPictures: 1 });
        expect(made.report.declined).toHaveLength(1);
        expect(made.content).toContain('The service declined');
        expect(made.content).toContain('![[');
        w.setDeclining(false);
        const plan = await planSource(w.env, BOOK, [file(bookDoc(items), 'b.pdf', 1)]);
        if (!plan.ok) throw new Error(plan.error);
        const again = await runSource(w.env, onlyBlocks(plan.value, new Set(made.report.declined), 1));
        expect(again).toMatchObject({ ok: true, value: { updated: 1, declinedPictures: 0 } });
        expect(w.notes.get(made.report.notePath)).toContain('reading 1');
        expect(w.notes.get(made.report.notePath)).not.toContain('The service declined');
    });

    it('a second try that is declined says so in the note', async () => {
        const w = world();
        w.setFailing(true);
        const made = await w.run(BOOK, file(bookDoc(items), 'b.pdf', 1));
        w.setFailing(false);
        w.setDeclining(true);
        const again = await w.run(BOOK, file(bookDoc(items), 'b.pdf', 1));
        expect(again.content).toContain('The service declined');
        expect(again.content).not.toContain('Could not be read');
        expect(made.report.unread).toBe(1);
    });

    it('is still unread when the record is lost', async () => {
        const w = world();
        w.setDeclining(true);
        const made = await w.run(BOOK, file(bookDoc(items), 'b.pdf', 1));
        const fresh = world();
        fresh.notes.set(made.report.notePath, made.content);
        const plan = await planSource(fresh.env, BOOK, [file(bookDoc(items), 'b.pdf', 1)]);
        expect(plan.ok && plan.value.unread).toBe(1);
    });
});

describe('how a new note reads', () => {
    it('has the words first, the picture folded, no second title, and says once that an AI read it', async () => {
        const w = world();
        const made = await w.run('notebook-aa', file(notebookDoc([p1, p2]), 'Plans.pdf', 1));
        expect(made.content).not.toMatch(/^# /m);
        expect(made.content.indexOf('reading 1')).toBeLessThan(made.content.indexOf('![['));
        expect(made.content).toContain('> [!quote]- Picture\n> ![[Kindle/attachments/');
        expect(made.content.split('Read by AI.')).toHaveLength(2);
        const again = await w.run('notebook-aa', file(notebookDoc([p1, p2, p3]), 'Plans (1).pdf', 2));
        expect(again.content.split('Read by AI.')).toHaveLength(2);
        expect(made.content.split('\n').filter((l) => SCRIBE_MARKER.test(l))).toHaveLength(4);
    });

    it('shows a page that was not read, and a margin note at the size it was written', async () => {
        const w = world();
        w.setFailing(true);
        const made = await w.run('notebook-aa', file(notebookDoc([p1]), 'Plans.pdf', 1));
        expect(made.content).toContain('> [!quote]+ Picture');
        expect(made.content).not.toContain('Read by AI.');
        w.setFailing(false);
        const book = await w.run(BOOK, file(bookDoc([first[1]]), 'b.pdf', 1));
        expect(book.content).toMatch(/> \[!note\] Page 9\n> reading 1\n\n!\[\[Kindle\/attachments\/[0-9a-f]+-0\.jpg\|\d+\]\]/);
    });

    it('says struck-through maths in words, and nothing else', () => {
        expect(crossedOutMaths('a ~~$r^2 - 3$~~ b ~~old word~~ ~~$5 and $6~~')).toBe('a (crossed out: $r^2 - 3$) b ~~old word~~ ~~$5 and $6~~');
        expect(crossedOutMaths(crossedOutMaths('~~$x$~~'))).toBe('(crossed out: $x$)');
        expect(crossedOutMaths('`~~$x$~~` and ~~$y$~~\n```\n~~$z$~~\n```')).toBe('`~~$x$~~` and (crossed out: $y$)\n```\n~~$z$~~\n```');
    });
});

describe('a note made by the version before', () => {
    const before = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'scribe-note-v1.json'), 'utf8')) as { path: string; note: string; record: ScribeRecord };
    const load = async () => {
        const w = world();
        const note = before.note + '\nMy own comment.\n';
        w.notes.set(before.path, note);
        await w.env.record.change((r) => { r.sources = before.record.sources; r.files = before.record.files; });
        return { w, note };
    };
    const hashed = (doc: ScribeDocument, name: string, mtime: number): ImportFile => file(doc, name, mtime);

    it('gets only the new page: nothing read again, nothing of the old text changed', async () => {
        const { w, note } = await load();
        const again = await w.run('notebook-aa', hashed(notebookDoc([{ id: 'p1', cells: range(0, 40) }, { id: 'p2', cells: range(400, 40) }, p3]), 'Plans (1).pdf', 2));
        expect(again.report).toMatchObject({ created: false, added: 1, updated: 0 });
        expect(w.sent).toEqual(['page']);
        const oldBlocks = findBlocks(note).map((b) => b.body);
        expect(findBlocks(again.content).slice(0, 2).map((b) => b.body)).toEqual(oldBlocks);
        expect(again.content).toContain('My own comment.');
        expect(again.content).toContain('# Plans');
        expect(again.content.split('Read by AI.')).toHaveLength(2);
    });

    it('says once that an AI read it, also after the block that said so is replaced', async () => {
        const { w } = await load();
        const pages = [{ id: 'p1', cells: range(0, 40) }, { id: 'p2', cells: range(400, 40) }];
        const added = await w.run('notebook-aa', hashed(notebookDoc([...pages, p3]), 'Plans (1).pdf', 2));
        expect(added.content.split('Read by AI.')).toHaveLength(2);
        const more = await w.run('notebook-aa', hashed(notebookDoc([...pages, { id: 'p3b', cells: range(800, 90) }]), 'Plans (2).pdf', 3));
        expect(more.content.split('Read by AI.')).toHaveLength(2);
        expect(findBlocks(more.content)).toHaveLength(3);
    });

    it('the same pages shared again change nothing', async () => {
        const { w, note } = await load();
        const again = await w.run('notebook-aa', hashed(notebookDoc([{ id: 'p1', cells: range(0, 40) }, { id: 'p2', cells: range(400, 40) }]), 'Plans (1).pdf', 2));
        expect(again.report.added).toBe(0);
        expect(w.sent).toEqual([]);
        expect(findBlocks(again.content).map((b) => b.body)).toEqual(findBlocks(note).map((b) => b.body));
    });
});

describe('stopping halfway', () => {
    it('keeps what was read, says how much, and writes it later without sending it again', async () => {
        const w = world();
        const doc = file(notebookDoc([p1, p2, p3]), 'Plans.pdf', 1);
        const stop = new AbortController();
        const plan = await planSource(w.env, 'notebook-aa', [doc]);
        if (!plan.ok) throw new Error(plan.error);
        const stopped = await runSource(w.env, plan.value, stop.signal, (done) => { if (done === 2) stop.abort(); });
        expect(stopped.ok).toBe(false);
        expect(w.notes.size).toBe(0);
        const next = await planSource(w.env, 'notebook-aa', [doc]);
        expect(next.ok && [next.value.alreadyRead, next.value.pictures]).toEqual([2, 1]);
        const made = await w.run('notebook-aa', doc);
        expect(w.sent).toHaveLength(3);
        expect(made.content).toContain('reading 1');
    });
});

describe('why an older copy stays', () => {
    it('says that text of the note was changed', async () => {
        const w = world();
        const old = file(bookDoc(first), 'b.pdf', 1);
        const newer = file(bookDoc(later), 'b (1).pdf', 2);
        await w.run(BOOK, old);
        const made = await w.run(BOOK, newer);
        const changed = made.content.replace('The first passage.', 'The first passage. My comment.');
        const copies = await sortCopies(w.record(), [inFolder(old), inFolder(newer)], () => Promise.resolve(changed), hash);
        expect(copies).toEqual({ offer: [], kept: [{ name: 'b.pdf', why: 'changed' }] });
    });
});

describe('a note or its pictures that have moved', () => {
    it('keeps an older record able to tell, after a later share has updated its path', async () => {
        const s = await setUp('', true);
        await s.w.run('notebook-aa', s.newer);
        expect(s.w.record().sources['notebook-aa'].notePath).toBe(s.to);
        s.w.env.notes.resolve = () => null;
        expect(await offered(s)).toEqual(['Plans.pdf']);
    });

    it('still knows a book note taken over through its link only', async () => {
        const w = world();
        const content = '[Open](kindle://book?action=open&asin=B000000001)';
        w.notes.set('Kindle/Old.md', content);
        const source = { notePath: 'Kindle/Old.md', adopted: true, blocks: [] };
        expect(await noteOf(w.env.notes, source, BOOK, 'book')).toBe('Kindle/Old.md');
        expect(await noteOf(w.env.notes, { ...source, adopted: false }, 'book-B000000002', 'book')).toBeNull();
    });

    it('never writes into another note that took its old place', async () => {
        for (const theirs of ['My own words.', '---\nkindle_notebook: notebook-zz\n---\n<!-- aio:scribe ff:ff -->\nTheirs.\n<!-- /aio:scribe -->']) {
            const w = world();
            const made = await w.run('notebook-aa', file(notebookDoc([p1]), 'Plans.pdf', 1));
            w.notes.delete(made.report.notePath);
            w.notes.set('Projects/Plans.md', made.content);
            w.notes.set(made.report.notePath, theirs);
            const again = await w.run('notebook-aa', file(notebookDoc([p1, p2]), 'Plans (1).pdf', 2));
            expect(again.report).toMatchObject({ notePath: 'Projects/Plans.md', created: false, added: 1 });
            expect(w.notes.get(made.report.notePath)).toBe(theirs);
        }
    });

    /** As Obsidian writes a picture link after the pictures moved: the name alone, a part of the path, or the new path. */
    const FORMS = ['', 'attachments Plans/', 'Projects/Garden/attachments/'];
    const relinked = (content: string, folder: string): string => content.replace(/\[\[Kindle\/attachments\//g, `[[${folder}`);
    const setUp = async (folder: string, older = false) => {
        const w = world();
        const old = file(notebookDoc([p1, p2]), 'Plans.pdf', 1);
        const newer = file(notebookDoc([p2more, p1]), 'Plans (1).pdf', 2);
        await w.run('notebook-aa', old);
        const made = await w.run('notebook-aa', newer);
        // A record of the version before knows only the text exactly as written
        if (older) await w.env.record.change((r) => { for (const b of r.sources['notebook-aa'].blocks) delete b.words; });
        const to = 'Projects/Garden/Plans.md';
        const moved = relinked(made.content, folder);
        w.notes.delete(made.report.notePath);
        w.notes.set(to, moved);
        const read = (p: string): Promise<string | null> => Promise.resolve(w.notes.get(p) ?? w.notes.get(to) ?? null);
        return { w, old, newer, to, moved, read, folder: [inFolder(old), inFolder(newer)] };
    };
    const offered = async (s: Awaited<ReturnType<typeof setUp>>): Promise<string[]> =>
        (await removable(s.w.record(), s.folder, s.read, hash, s.w.env.notes.resolve)).map((f) => f.name);

    it('offers the same older copy as before the move, also for a record of the version before', async () => {
        for (const older of [false, true]) for (const folder of FORMS) expect([older, folder, await offered(await setUp(folder, older))]).toEqual([older, folder, ['Plans.pdf']]);
    });

    it('still keeps the copy when the person changed the words, or pointed a link at another picture', async () => {
        for (const older of [false, true]) {
            for (const change of [(s: string) => s.replace('reading 1', 'reading 1, corrected'), (s: string) => s.replace(/(\[\[)[^\]|]*?(\.jpg)/, '$1holiday$2')]) {
                const s = await setUp('', older);
                s.w.notes.set(s.to, change(s.moved));
                expect(await offered(s)).toEqual([]);
            }
        }
    });

    it('adds a later share to the same note in its new place, replacing the page once', async () => {
        for (const older of [false, true]) for (const folder of FORMS) {
            const s = await setUp(folder, older);
            const again = await s.w.run('notebook-aa', file(notebookDoc([{ id: 'p2d', cells: range(400, 160) }, p1]), 'Plans (2).pdf', 3));
            expect(again.report).toMatchObject({ notePath: s.to, created: false });
            expect(s.w.notes.size).toBe(1);
            expect(again.content.match(/^## Page \d+$/gm)).toHaveLength(2);
            expect(again.content).not.toContain('New reading');
        }
    });
});
