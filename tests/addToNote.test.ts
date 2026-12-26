/** "Add to a note" with two notes on an invented disk: every order of writes, a stop after each of them, and what an Undo refuses. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const held = vi.hoisted(() => ({ meeting: new Set<string>() }));
vi.mock('../src/services/meetingPipeline/join/meetingHold', () => ({ heldForMeeting: () => held.meeting }));
// The wait of the data file after a failed write, without the wait
vi.stubGlobal('window', { setTimeout: (f: () => void) => setTimeout(f, 0) });
import { createTFile, type TFile } from './mocks/obsidian';
import { addRefusal, addToNote, mayTake, recoverAdds, undoAdd, type Added } from '../src/services/filing/addToNote';
import { carrySwept, isHandled, markHandled } from '../src/services/filing/handledNote';
import { planEntry } from '../src/services/filing/captureEntry';
import { ADD_TO_NOTE_DATA_KEY } from '../src/services/filing/addRecord';
import { runSweep } from '../src/services/inboxSweep/sweepService';
import { isPlainInboxNote } from '../src/services/filing/inboxScan';
import { meetingGuardPolicy } from '../src/services/meetingPipeline/meetingPolicy';
import { ok } from '../src/core/result';
import { buildSnapshot } from '../src/services/inboxSweep/noteSnapshot';
import { setCaptureController } from '../src/services/captureInbox/captureController';
import { setCaptureActive } from '../src/services/captureInbox/heldMirror';
import { CaptureJournalStore, CAPTURE_JOURNAL_DATA_KEY } from '../src/services/captureInbox/captureJournalStore';
import { heldPaths, upsertEntry } from '../src/services/captureInbox/captureJournal';
import { emptyJournal, type CaptureJournal } from '../src/services/captureInbox/captureTypes';
import { captureEntry } from './helpers/captureFixtures';
import { entriesOf } from '../src/utils/keptSection';
import { getTranslations } from '../src/i18n';

const IN = '0 Inbox/Paint.md', TO = '1 Projects/Boats.md', WORDS = 'Blue paint needs two coats.';
const NOTE = '# Boats\n\nWe build a boat.\n';
const hash = async (t: string) => (await buildSnapshot('x.md', t, '')).contentHash;
const tick = () => new Promise((r) => setTimeout(r));

/** A computer: the disk and the data file stay when Obsidian stops. `writes` counts down to the moment it stops. */
class Disk {
    text = new Map<string, string>([[IN, WORDS], [TO, NOTE]]);
    data: Record<string, unknown> = {};
    device = '';
    writes = Infinity;
    spend(): void { if (this.writes <= 0) throw new Error('stopped'); this.writes--; }
    before: ((path: string) => void) | null = null;
    start(over: Record<string, unknown> = {}, captures = false) {
        const files = new Map<string, TFile>([...this.text.keys()].map((p) => [p, createTFile(p) as TFile]));
        const links = (link: string): TFile | null => files.get(`${link}.md`) ?? files.get(link) ?? [...files.values()].find((f) => f.basename === link) ?? null;
        const plugin = {
            t: getTranslations('en'), plaudImport: null as unknown, waitingStore: null,
            settings: { noteFiling: true, featureFlags: { 'inbox-sweep': true, 'capture-inbox': captures }, sweepInboxFolders: ['0 Inbox'], protectedFolders: ['Safe'], excludedFolders: [], sweepExcludedFolders: ['Private'], sweepExcludedTags: ['secret'], sweepExcludedProperties: [], sweepExcludedTerms: [], sweepReportPath: '0 Inbox/Report.md', sweepLedger: {}, meetingMyNames: [], ...(this.data.settings as object ?? {}), ...over } as Record<string, unknown>,
            loadData: async () => structuredClone(this.data),
            saveData: async (d: Record<string, unknown>) => { this.spend(); this.data = structuredClone(d); },
            saveSettings: async () => { this.spend(); this.data.settings = { sweepLedger: structuredClone(plugin.settings.sweepLedger) }; },
            app: {
                loadLocalStorage: () => this.device || null, saveLocalStorage: (_k: string, v: string) => { this.device = v; },
                vault: {
                    getAbstractFileByPath: (p: string) => files.get(p) ?? null, getMarkdownFiles: () => [...files.values()],
                    read: async (f: TFile) => { const t = this.text.get(f.path); if (t === undefined) throw new Error('gone'); return t; },
                    process: async (f: TFile, fn: (d: string) => string) => { this.before?.(f.path); this.spend(); const next = fn(this.text.get(f.path)!); this.text.set(f.path, next); return next; },
                },
                workspace: { getLeavesOfType: () => [] },
                metadataCache: {
                    getFileCache: (f: TFile) => ({ headings: [...(this.text.get(f.path) ?? '').matchAll(/^(#+) (.*)$/gm)].map((m) => ({ level: m[1].length, heading: m[2] })) }),
                    fileToLinktext: (f: TFile) => f.basename, getFirstLinkpathDest: links,
                },
            },
        };
        const file = (p: string) => files.get(p)!;
        const move = (from: string, to: string) => { const f = file(from); files.delete(from); this.text.set(to, this.text.get(from)!); this.text.delete(from); Object.assign(f, { path: to }); files.set(to, f); };
        return { plugin: plugin as never, settings: plugin.settings, file, move, remove: (p: string) => { files.delete(p); this.text.delete(p); } };
    }
    get kept() { return entriesOf(this.text.get(TO) ?? '').map((e) => e.text || e.link); }
    get waits() { return !/capture-status: processed/.test(this.text.get(IN) ?? ''); }
    get records() { return (this.data[ADD_TO_NOTE_DATA_KEY] as unknown[] | undefined) ?? []; }
}
let d: Disk;
beforeEach(() => { d = new Disk(); held.meeting = new Set(); });
const added = async (c: ReturnType<Disk['start']>, from = IN, to = TO): Promise<Added> => { const r = await addToNote(c.plugin, c.file(from), c.file(to)); if (!r.ok) throw new Error(r.error); return r.value; };

describe('what it becomes', () => {
    const plan = (text: string) => { const p = planEntry(text, 'Paint', 'Paint', (l) => l !== 'Twin'); return p && [p.kind, p.source.title, p.source.content, p.source.link]; };
    it.each([
        ['one paragraph', WORDS, ['text', 'Paint', WORDS, undefined]],
        ['its lines and Windows line ends', 'one\r\ntwo\r\n', ['text', 'Paint', 'one\r\ntwo', undefined]],
        ['properties and the title line are not text', `---\na: b\n---\n# Paint\n\n${WORDS}\n`, ['text', 'Paint', WORDS, undefined]],
        ['a link to a note and to a page', 'See [[Ann]] and [x](https://a.example).', ['text', 'Paint', 'See [[Ann]] and [x](https://a.example).', undefined]],
        ['an address', 'https://a.example/blue-paint', ['text', 'Blue Paint — a.example', '', 'https://a.example/blue-paint']],
        ['a named address', '[Blue](https://a.example/p)', ['text', 'Blue', '', 'https://a.example/p']],
    ])('text: %s', (_n, text, want) => { expect(plan(text)).toEqual(want); });
    it.each([
        ['two paragraphs', 'a\n\nb'], ['a task', '- [ ] call Ann'], ['a list', '1. a'], ['a heading', '## a'], ['a quote', '> a'], ['a table', '| a |'], ['code', '```\na'], ['an indented line', 'a\n    b'],
        ['a picture', 'a ![[p.png]]'], ['only a picture', '![[p.png]]'], ['a linked file', 'a [[plan.pdf]]'], ['a file beside it', '[a](plan.pdf)'], ['a hidden text', 'a %%b%%'], ['a link beside it', 'a [[./Ann]]'], ['a link into itself', 'a [[#Top]]'], ['a name that is another note there', 'a [[Ann]] and [[Twin|it]]'], ['a footnote', 'a[^1]'],
        ['a long text', 'word '.repeat(200)], ['very long properties', `---\na: ${'x'.repeat(20_000)}\n---\nb`], ['machine text', '<!-- aio:capture -->\nx\n<!-- /aio:capture -->\na'],
    ])('link: %s', (_n, text) => { expect(plan(text)).toEqual(['link', 'Paint', '', 'Paint']); });
    it.each(['', '\n\n', '---\na: b\n---\n', '# Paint\n'])('nothing in it: %j', (text) => { expect(plan(text)).toBeNull(); });
});

describe('the mark', () => {
    const o = { id: IN, now: new Date('2026-12-26T12:00').getTime(), keepFuture: true };
    const mark = (text: string, over = {}) => { const r = markHandled(text, { ...o, ...over }); return r.ok ? r.value : r.error; };
    it('changes the properties and nothing else', () => {
        expect(mark(WORDS)).toBe(`---\ncapture-id: ${IN}\ncapture-status: processed\n---\n${WORDS}`);
        expect(mark(`---\na: b\n---\n${WORDS}`)).toBe(`---\na: b\ncapture-id: ${IN}\ncapture-status: processed\n---\n${WORDS}`);
        expect(mark(`---\ncapture-id: x\ncapture-status: accepted\n---\n${WORDS}`)).toBe(`---\ncapture-id: x\ncapture-status: processed\n---\n${WORDS}`);
        expect(mark('---\n: [\n---\nx')).toBe('add-properties');
    });
    it('a return date that has come goes; one ahead stays only with the weekly rhythm', () => {
        const text = (day: string) => `---\naio-later: ${day}\n---\nx`;
        expect([mark(text('2026-12-20')), mark(text('2027-01-20')), mark(text('2027-01-20'), { keepFuture: false })].map((t) => t.includes('aio-later'))).toEqual([false, true, false]);
    });
    it('is read from the properties alone', () => { expect([isHandled({ 'capture-status': 'processed' }), isHandled({ 'capture-status': 'accepted' }), isHandled(undefined)]).toEqual([true, false, false]); });
    it('the sweep ledger follows only the text it knows', () => {
        const ledger = { [IN]: { sha256: 'a', sweptAt: '', runId: 'r' } };
        expect(carrySwept(ledger, IN, 'a', 'b')[IN].sha256).toBe('b');
        expect(carrySwept(ledger, IN, 'x', 'b')).toBe(ledger);
        expect(carrySwept({}, IN, 'a', 'b')).toEqual({});
    });
});

describe('a short one', () => {
    it('goes to the note, stops waiting, and comes back with Undo, to the letter', async () => {
        const c = d.start();
        const a = await added(c);
        expect([a.kind, a.had, a.marked, d.kept, d.waits, d.records]).toEqual(['text', false, true, [WORDS], false, []]);
        expect(d.text.get(IN)!.endsWith(WORDS)).toBe(true);
        expect(await undoAdd(c.plugin, a)).toEqual({ ok: true, value: undefined });
        expect([d.text.get(IN), d.text.get(TO), d.records]).toEqual([WORDS, NOTE, []]);
        // Again: nothing more happens
        expect((await undoAdd(c.plugin, a)).ok).toBe(true);
        expect(d.text.get(TO)).toBe(NOTE);
    });
    it('two clicks and a second time give one entry; an Undo of the second leaves the first', async () => {
        const c = d.start();
        const [one, two] = await Promise.all([added(c), added(c)]);
        expect([one.had, two.had, d.kept]).toEqual([false, true, [WORDS]]);
        expect((await undoAdd(c.plugin, two)).ok).toBe(true);
        expect(d.kept).toEqual([WORDS]);
    });
    it('goes to a second note as well', async () => {
        d.text.set('Other.md', '');
        const c = d.start();
        await added(c); await added(c, IN, 'Other.md');
        expect([d.kept, entriesOf(d.text.get('Other.md')!).length]).toEqual([[WORDS], 1]);
    });
    it('after it was taken out of the note it can be added again', async () => {
        const c = d.start();
        await added(c); d.text.set(TO, NOTE);
        expect((await added(c)).had).toBe(false);
        expect(d.kept).toEqual([WORDS]);
    });
    it('changed while it is added: it is in the note, still waits, and Undo takes it out', async () => {
        const c = d.start();
        d.before = (p) => { if (p === IN) d.text.set(IN, 'Something new.'); };
        const a = await added(c);
        d.before = null;
        expect([a.marked, d.kept, d.text.get(IN), d.records]).toEqual([false, [WORDS], 'Something new.', []]);
        expect((await undoAdd(c.plugin, a)).ok).toBe(true);
        expect([d.text.get(TO), d.text.get(IN)]).toEqual([NOTE, 'Something new.']);
    });
});

describe('Undo refuses with the reason', () => {
    const cases: [string, (c: ReturnType<Disk['start']>) => void, string][] = [
        ['the note was changed', () => { d.text.set(TO, d.text.get(TO) + 'x'); }, 'add-undo-target-changed'],
        ['the inbox note was changed', () => { d.text.set(IN, d.text.get(IN) + 'x'); }, 'add-undo-inbox-changed'],
        ['both were', () => { d.text.set(IN, d.text.get(IN) + 'x'); d.text.set(TO, d.text.get(TO) + 'x'); }, 'add-undo-target-changed'],
        ['the note is gone', (c) => { c.remove(TO); }, 'add-undo-target-changed'],
        ['the inbox note is gone', (c) => { c.remove(IN); }, 'add-undo-inbox-changed'],
    ];
    it.each(cases)('%s', async (_n, change, code) => {
        const c = d.start(); const a = await added(c);
        change(c);
        const before = new Map(d.text);
        expect(await undoAdd(c.plugin, a)).toEqual({ ok: false, error: code });
        expect([d.text, d.records]).toEqual([before, []]);
    });
    it('a renamed note is still the note', async () => {
        const c = d.start(); const a = await added(c);
        c.move(TO, 'Ships.md');
        expect((await undoAdd(c.plugin, a)).ok).toBe(true);
        expect(d.text.get('Ships.md')).toBe(NOTE);
    });
    it('changed between the look and the write: that note stays as it is', async () => {
        const c = d.start(); const a = await added(c);
        d.before = (p) => { if (p === IN) d.text.set(IN, d.text.get(IN) + ' more'); };
        expect(await undoAdd(c.plugin, a)).toEqual({ ok: false, error: 'add-undo-inbox-changed' });
        expect([d.kept, d.records]).toEqual([[WORDS], []]);
        d.text.set(IN, d.text.get(IN)!.replace(' more', ''));
        d.before = (p) => { if (p === TO) d.text.set(TO, d.text.get(TO) + 'more'); };
        expect(await undoAdd(c.plugin, a)).toEqual({ ok: false, error: 'add-undo-half' });
        expect([d.waits, d.kept.length, d.text.get(TO)!.endsWith('more'), d.records]).toEqual([true, 1, true, []]);
    });
});

describe('Obsidian stops', () => {
    const settle = async () => { d.writes = Infinity; const c = d.start(); await recoverAdds(c.plugin); await tick(); return c; };
    // Record, note, mark, ledger, record away
    it.each([0, 1, 2, 3, 4, 5])('while it adds, after write %i: in the note or waiting, never twice', async (n) => {
        d.data.settings = { sweepLedger: { [IN]: { sha256: await hash(WORDS), sweptAt: '', runId: 'r' } } };
        const c = d.start();
        d.writes = n;
        await addToNote(c.plugin, c.file(IN), c.file(TO));
        expect(d.waits || d.kept.length === 1).toBe(true);
        const next = await settle();
        expect(d.records).toEqual([]);
        expect([d.kept.length, d.waits]).toEqual(n < 2 ? [0, true] : [1, false]);
        expect((next.settings.sweepLedger as Record<string, { sha256: string }>)[IN].sha256).toBe(await hash(d.text.get(IN)!));
        await added(next);
        expect(d.kept).toEqual([WORDS]);
    });
    it.each([0, 1, 2, 3, 4])('while it takes back, after write %i', async (n) => {
        const c = d.start(); const a = await added(c);
        d.writes = n;
        await undoAdd(c.plugin, a);
        expect(d.waits || d.kept.length === 1).toBe(true);
        await settle();
        expect(d.records).toEqual([]);
        if (n === 0) expect([d.waits, d.kept]).toEqual([false, [WORDS]]);
        else expect([d.text.get(IN), d.kept]).toEqual([WORDS, []]);
    });
    it.each([1, 2, 3])('an entry that was there before stays, after write %i of an Undo', async (n) => {
        const c = d.start(); await added(c); d.text.set(IN, WORDS);
        const a = await added(c);
        d.writes = n;
        await undoAdd(c.plugin, a); await settle();
        expect([d.kept, d.waits]).toEqual([[WORDS], true]);
    });
    it('words typed under the entry meanwhile are never taken away with it', async () => {
        const c = d.start(); const a = await added(c);
        d.writes = 2; await undoAdd(c.plugin, a);
        const typed = d.text.get(TO)!.replace(WORDS, `${WORDS}\nTwo is not enough.`); d.text.set(TO, typed);
        await settle();
        expect([d.text.get(TO), d.waits, d.records]).toEqual([typed, true, []]);
    });
    const half = async () => { const c = d.start(); d.writes = 2; await addToNote(c.plugin, c.file(IN), c.file(TO)); expect(d.records).toHaveLength(1); };
    it('the note was renamed meanwhile: found by its entry', async () => {
        await half(); d.text.set('Ships.md', d.text.get(TO)!); d.text.delete(TO);
        await settle();
        expect([d.waits, d.records]).toEqual([false, []]);
    });
    it('renamed, and not read by Obsidian yet: still found', async () => {
        await half(); d.text.set('Ships.md', d.text.get(TO)!); d.text.delete(TO); d.writes = Infinity;
        const c = d.start(); (c.plugin as { app: { metadataCache: { getFileCache: unknown } } }).app.metadataCache.getFileCache = () => null;
        await recoverAdds(c.plugin);
        expect([d.waits, d.records]).toEqual([false, []]);
    });
    it('two notes with the entry, a deleted note, or a changed inbox note: it goes on waiting', async () => {
        await half(); const disk = d.text.get(TO)!;
        d.text.set('A.md', disk); d.text.set('B.md', disk); d.text.delete(TO); await settle();
        expect([d.waits, d.records]).toEqual([true, []]);
        d = new Disk(); await half(); d.text.delete(TO); await settle();
        expect([d.waits, d.records]).toEqual([true, []]);
        d = new Disk(); await half(); d.text.set(IN, 'New.'); await settle();
        expect([d.text.get(IN), d.records]).toEqual(['New.', []]);
    });
    it('the search for a renamed note opens only notes with that very heading', async () => {
        await half(); const disk = d.text.get(TO)!; d.text.delete(TO);
        for (let i = 0; i < 30; i++) d.text.set(`N${i}.md`, i < 5 ? disk.replace(WORDS, 'other') : NOTE);
        d.text.set('Z.md', disk);
        const c = d.start(); d.writes = Infinity;
        const read = vi.spyOn((c.plugin as { app: { vault: { read(f: { path: string }): Promise<string> } } }).app.vault, 'read');
        await recoverAdds(c.plugin);
        expect(new Set(read.mock.calls.map(([f]) => f.path)).size).toBe(7);
        expect([d.waits, d.records]).toEqual([false, []]);
    });
    it('an Undo after an add whose last step failed is not taken back by that open add', async () => {
        const c = d.start(); await added(c); d.text.set(IN, WORDS);
        const a = await added(c);
        expect(a.had).toBe(true);
        const open = { v: 1, kind: 'add', id: 'open', device: d.device, startedAt: 1, capture: IN, target: TO, source: a.receipt.source, had: true, before: await hash(WORDS), after: await hash(d.text.get(IN)!) };
        d.data[ADD_TO_NOTE_DATA_KEY] = [open];
        // No journal to save to, so nothing can be closed while this lasts
        setCaptureActive(true);
        expect((await undoAdd(c.plugin, a)).ok).toBe(true);
        setCaptureActive(false); await settle();
        expect([d.text.get(IN), d.kept, d.records]).toEqual([WORDS, [WORDS], []]);
    });
    it('added again while an Undo could not be finished: the new one counts', async () => {
        const c = d.start(); const a = await added(c);
        d.data[ADD_TO_NOTE_DATA_KEY] = [{ v: 1, kind: 'undo', id: 'old', device: d.device, startedAt: 1, capture: IN, target: TO, source: a.receipt.source, had: false, before: await hash(WORDS), after: await hash(d.text.get(IN)!), captureBefore: WORDS, journalBefore: {} }, { v: 9, device: d.device, capture: IN }];
        const other = d.start({ noteFiling: false, featureFlags: { 'capture-inbox': false } });
        // Off: the open record stays as it is
        expect((await addToNote(other.plugin, other.file(IN), other.file(TO))).ok).toBe(false);
        expect([d.records.length, d.waits]).toEqual([2, false]);
        const next = d.start(); await added(next); await settle();
        expect([d.kept, d.waits, d.records]).toEqual([[WORDS], false, [{ v: 9, device: d.device, capture: IN }]]);
    });
    it('something else under its name in the data file is left alone, and nothing is written', async () => {
        d.data[ADD_TO_NOTE_DATA_KEY] = 'x';
        const c = d.start();
        expect(await addToNote(c.plugin, c.file(IN), c.file(TO))).toEqual({ ok: false, error: 'add-failed' });
        expect([d.data[ADD_TO_NOTE_DATA_KEY], d.text.get(TO)]).toEqual(['x', NOTE]);
    });
    it('the record of another computer, one that cannot be read, and any record while both features are off stay', async () => {
        await half(); const mine = d.records[0] as Record<string, unknown>;
        d.data[ADD_TO_NOTE_DATA_KEY] = [{ ...mine, id: 'o', device: 'other' }, { v: 9 }, 'x']; d.writes = Infinity;
        await recoverAdds(d.start().plugin);
        expect([d.waits, d.records.length]).toEqual([true, 3]);
        d.data[ADD_TO_NOTE_DATA_KEY] = [mine];
        await recoverAdds(d.start({ noteFiling: false, featureFlags: { 'capture-inbox': false } }).plugin);
        expect([d.waits, d.records.length]).toEqual([true, 1]);
    });
});

describe('a long one', () => {
    const LONG = 'First.\n\nSecond.';
    it('is linked, not touched, and goes on waiting; Undo takes the link out, also after Obsidian rewrote it', async () => {
        d.text.set(IN, LONG);
        const c = d.start(); const a = await added(c);
        expect([a.kind, a.marked, d.kept, d.text.get(IN), d.records]).toEqual(['link', false, ['Paint'], LONG, []]);
        expect((await added(c)).had).toBe(true);
        d.text.set(TO, d.text.get(TO)!.replace('[[Paint]]', '[[0 Inbox/Paint]]'));
        expect((await undoAdd(c.plugin, a)).ok).toBe(true);
        expect(entriesOf(d.text.get(TO)!)).toEqual([]);
        expect(d.text.get(TO)).toContain('We build a boat.');
    });
    it('the link goes also when the note itself is in the trash', async () => {
        d.text.set(IN, LONG);
        const c = d.start(); const a = await added(c); c.remove(IN);
        expect([(await undoAdd(c.plugin, a)).ok, d.text.get(TO)]).toEqual([true, NOTE]);
    });
    it('Undo refuses when words were typed under the link', async () => {
        d.text.set(IN, LONG);
        const c = d.start(); const a = await added(c);
        const typed = d.text.get(TO)!.replace('[[Paint]]', '[[Paint]]\nRead the end first.'); d.text.set(TO, typed);
        expect([await undoAdd(c.plugin, a), d.text.get(TO)]).toEqual([{ ok: false, error: 'add-undo-target-changed' }, typed]);
    });
});

describe('what is refused', () => {
    const code = async (from = IN, to = TO, over = {}) => { const c = d.start(over); const before = new Map(d.text); const r = await addToNote(c.plugin, c.file(from), c.file(to)); expect(d.text).toEqual(before); return r.ok ? 'ok' : r.error; };
    it.each([
        ['a note outside the inbox', () => { d.text.set('N.md', 'x'); return code('N.md'); }, 'add-not-here'],
        ['a meeting note', () => { d.text.set(IN, '---\naio-meeting-id: m\n---\nx'); return code(); }, 'add-not-here'],
        ['a hand-back', () => { d.text.set(IN, '## Handoff\nx'); return code(); }, 'add-not-here'],
        ['a note held for a meeting', () => { held.meeting = new Set([IN]); return code(); }, 'add-not-here'],
        ['the sweep report', () => { d.text.set('0 Inbox/Report.md', 'x'); return code('0 Inbox/Report.md'); }, 'add-not-here'],
        ['a note kept out by a tag', () => { d.text.set(IN, 'x #secret'); return code(); }, 'add-left-out'],
        ['an empty note', () => { d.text.set(IN, ''); return code(); }, 'add-empty'],
        ['properties that cannot be read', () => { d.text.set(IN, '---\na: b\nx'); return code(); }, 'add-left-out'],
        ['itself', () => code(IN, IN), 'add-target'],
        ['a protected note', () => { d.text.set('Safe/a.md', ''); return code(IN, 'Safe/a.md'); }, 'add-target'],
        ['a left-out note', () => { d.text.set('Private/a.md', ''); return code(IN, 'Private/a.md'); }, 'add-target'],
        ['a note held for a meeting, as the other one', () => { held.meeting = new Set([TO]); return code(); }, 'add-target'],
        ['with both features off', () => code(IN, TO, { noteFiling: false, featureFlags: {} }), 'add-not-here'],
        ['when the record cannot be saved', () => { d.writes = 0; return code(); }, 'add-failed'],
    ])('%s', async (_n, run, want) => { expect(await run()).toBe(want); });
    it('the other note is protected at the moment of writing: nothing is written and nothing stays open', async () => {
        const c = d.start(); d.before = (p) => { if (p === TO) throw new Error('locked'); };
        expect(await addToNote(c.plugin, c.file(IN), c.file(TO))).toEqual({ ok: false, error: 'add-failed' });
        expect([d.text.get(IN), d.text.get(TO), d.records]).toEqual([WORDS, NOTE, []]);
    });
    it('the button and the picker ask the same rules', () => {
        const c = d.start();
        expect([addRefusal(c.plugin, c.file(IN) as never), addRefusal(c.plugin, c.file(TO) as never)]).toEqual([null, 'add-not-here']);
        expect([IN, TO].filter((p) => mayTake(c.plugin, c.file(IN) as never)(c.file(p) as never))).toEqual([TO]);
    });
});

describe('a handled note waits nowhere but in the sweep', () => {
    it('it is not among the notes to file, whoever marked it', () => {
        const plain = (frontmatter: Record<string, unknown>) => isPlainInboxNote({ path: IN, basename: 'Paint', ctime: 0, frontmatter } as never, () => true, { claimed: new Set(), excluded: () => false });
        expect([plain({}), plain({ 'capture-status': 'accepted' }), plain({ 'capture-status': 'processed' })]).toEqual([true, true, false]);
    });
    it('the sweep still reads it once, so a task in it is not lost', async () => {
        d.text.set(IN, 'Call Ann about the paint tomorrow.');
        const c = d.start(); await added(c);
        const asked: string[] = [];
        const run = await runSweep({
            candidates: () => [IN], readText: async (p) => d.text.get(p) ?? null, complete: async (prompt) => { asked.push(prompt); return ok('{"gtd_processing":{"next_actions":[]}}'); },
            policy: () => meetingGuardPolicy(c.plugin), ledger: () => c.settings.sweepLedger as never,
        }, { maxNotes: 10, maxChars: 12_000 });
        expect([run.ok, asked.length, asked[0]?.includes('Call Ann about the paint tomorrow.')]).toEqual([true, 1, true]);
    });
});

describe('the capture inbox and the sweep', () => {
    const journal = (j: CaptureJournal) => { d.data[CAPTURE_JOURNAL_DATA_KEY] = j; };
    const withStore = async (c: ReturnType<Disk['start']>) => { const store = new CaptureJournalStore(c.plugin); await store.load(); setCaptureController(c.plugin, { store } as never); return store; };
    it.each(['awaiting_review', 'waiting_for_stable', 'failed'] as const)('a capture that is %s leaves the queue and is free for the sweep; Undo brings it back as it was', async (state) => {
        const entry = captureEntry(IN, state, { source: 'note-text', noteText: WORDS });
        journal(upsertEntry(emptyJournal(), entry));
        const c = d.start({}, true); const store = await withStore(c);
        const a = await added(c);
        expect([heldPaths(store.get()), store.get().tombstones[IN].state]).toEqual([[], 'organised']);
        await undoAdd(c.plugin, a);
        expect([store.get().entries[IN], store.get().tombstones[IN]]).toEqual([entry, undefined]);
    });
    it.each(['processing', 'accept_pending_write'] as const)('one that is %s is not touched', async (state) => {
        journal(upsertEntry(emptyJournal(), captureEntry(IN, state)));
        const c = d.start({}, true); await withStore(c);
        expect(await addToNote(c.plugin, c.file(IN), c.file(TO))).toEqual({ ok: false, error: 'add-busy' });
    });
    it('a capture journal that is not read yet when an Undo is finished: the record waits for it', async () => {
        journal(upsertEntry(emptyJournal(), captureEntry(IN, 'awaiting_review', { source: 'note-text', noteText: WORDS })));
        const c = d.start({}, true); await withStore(c);
        const a = await added(c);
        d.writes = 2; await undoAdd(c.plugin, a); d.writes = Infinity;
        setCaptureActive(true);
        const next = d.start({}, true); await recoverAdds(next.plugin);
        expect(d.records).toHaveLength(1);
        const store = await withStore(next); await recoverAdds(next.plugin); setCaptureActive(false);
        expect([d.records, store.get().entries[IN]?.state, d.text.get(IN), d.kept]).toEqual([[], 'awaiting_review', WORDS, []]);
    });
    it.each(['awaiting_review', 'failed'] as const)('text that was heard and not checked yet is never skipped (%s)', async (state) => {
        journal(upsertEntry(emptyJournal(), captureEntry(IN, state, { source: 'transcript', text: 'Call Ann.' })));
        const c = d.start({}, true); await withStore(c);
        expect([await addToNote(c.plugin, c.file(IN), c.file(TO)), d.text.get(TO)]).toEqual([{ ok: false, error: 'add-check-first' }, NOTE]);
    });
    it('swept before stays swept, swept between add and Undo stays swept, never swept is never marked swept', async () => {
        const ledger = (c: ReturnType<Disk['start']>) => c.settings.sweepLedger as Record<string, { sha256: string }>;
        const c = d.start(); let a = await added(c);
        expect(ledger(c)).toEqual({});
        ledger(c)[IN] = { sha256: await hash(d.text.get(IN)!) };
        await undoAdd(c.plugin, a);
        expect(ledger(c)[IN].sha256).toBe(await hash(WORDS));
        a = await added(c);
        expect(ledger(c)[IN].sha256).toBe(await hash(d.text.get(IN)!));
    });
});
