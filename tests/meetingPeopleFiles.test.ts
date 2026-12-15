/**
 * The people files on disk, on one or several simulated computers and with any sync service or none: nothing a sync service does may lose a
 * person, and a file that cannot be used is never written over. All names are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { addPatch, answerPatch, applyPatch, combinePeople, mergePatch, removePatch, type CombinedPeople, type PeoplePatch } from '../src/services/meetingPipeline/people/meetingPeople';
import { MAX_WRITE_CHARS, decodePeopleFile, emptyPeopleFile, encodePeopleFile, isPeopleFile, peopleFileId, type PeopleFile } from '../src/services/meetingPipeline/people/peopleFile';
import { createMeetingPeopleStore, watchPeopleFiles, type MeetingPeopleStore } from '../src/services/meetingPipeline/people/meetingPeopleStore';
import { createTFile, TFolder } from './mocks/obsidian';
import { computer, type Computer } from './helpers/meetingNamesWorld';

const sha = async (t: string): Promise<string> => createHash('sha256').update(t).digest('hex');
const S = 'f'.repeat(64);
const start = (c: Computer, host = c.name): MeetingPeopleStore => createMeetingPeopleStore(c.plugin, () => host);
const peoplePaths = (c: Computer): string[] => [...c.files.keys()].filter(isPeopleFile).sort();
const names = (s: MeetingPeopleStore): string[] => [...s.get().people.values()].map((p) => p.name).sort();
const ownId = (c: Computer): string => (c.local.get('ai-organiser-people') as { id: string }).id;
const ownPath = (c: Computer): string => peoplePaths(c).find((p) => p.endsWith(`aio-people-${ownId(c)}.md`))!;
let serial = 0;
const add = async (s: MeetingPeopleStore, name: string): Promise<void> => { const r = await s.update((c) => addPatch(c, `p${++serial}`, name)); expect(r).toEqual({ ok: true, value: undefined }); };
const put = (c: Computer, path: string, text: string): void => { c.files.set(path, text); c.tick(path); };
/** Copy every people file of one computer to the other, as a sync service that keeps files apart does. */
const sync = (from: Computer, to: Computer): void => { for (const p of peoplePaths(from)) if (to.files.get(p) !== from.files.get(p)) put(to, p, from.files.get(p)!); };
const decode = async (text: string): Promise<PeopleFile> => { const r = await decodePeopleFile(text, sha); if (!r.ok) throw new Error(r.error); return r.value; };

beforeEach(() => { serial = 0; vi.stubGlobal('window', globalThis); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('one computer, no sync', () => {
    it('makes no file until something is kept, then one, and finds it again after a restart', async () => {
        const c = computer('alone');
        const s = start(c);
        await s.refresh();
        expect(peoplePaths(c)).toEqual([]);
        expect(await s.update(() => null)).toEqual({ ok: true, value: undefined });
        expect(peoplePaths(c)).toEqual([]);
        await add(s, 'Anna');
        await add(s, 'Bo');
        expect(peoplePaths(c)).toHaveLength(1);
        expect(peoplePaths(c)[0]).toMatch(/\/Config\/People\/aio-people-[0-9a-f]{12}\.md$/);
        const again = start(c);
        await again.refresh();
        expect(names(again)).toEqual(['Anna', 'Bo']);
        await add(again, 'Cem');
        expect(peoplePaths(c)).toHaveLength(1);
        expect(again.health()).toEqual({ unreadable: 0, missing: [], files: 1, many: false, readOnly: false });
        // The id is nowhere a sync service copies settings from
        expect(JSON.stringify(c.data())).not.toContain(ownId(c));
    });

    it('works without local storage: each session has a file of its own', async () => {
        const c = computer('alone');
        c.storage.broken = true;
        const s = start(c);
        await add(s, 'Anna');
        await add(s, 'Bo');
        expect(peoplePaths(c)).toHaveLength(1);
        const next = start(c);
        await next.refresh();
        expect(names(next)).toEqual(['Anna', 'Bo']);
        await add(next, 'Cem');
        expect(peoplePaths(c)).toHaveLength(2);
        expect(names(next)).toEqual(['Anna', 'Bo', 'Cem']);
    });

    it('a failed save says so, changes nothing, and the next one works', async () => {
        const c = computer('alone');
        const s = start(c);
        await add(s, 'Anna');
        const before = c.files.get(ownPath(c));
        c.failWrites.when = isPeopleFile;
        expect(await s.update((x) => addPatch(x, 'b', 'Bo'))).toEqual({ ok: false, error: 'meeting-people-not-saved' });
        expect(c.files.get(ownPath(c))).toBe(before);
        expect(names(s)).toEqual(['Anna']);
        c.failWrites.when = null;
        await add(s, 'Cem');
        expect(names(s)).toContain('Cem');
        expect(peoplePaths(c)).toHaveLength(1);
    });

    it('a change that is refused by the rules writes nothing', async () => {
        const c = computer('alone');
        const s = start(c);
        await add(s, 'Anna');
        const n = c.writes.length;
        await s.update((x) => mergePatch(x, 'nobody', 'p1'));
        expect(c.writes).toHaveLength(n);
    });
});

describe('protected folders', () => {
    it('writes nothing when the plugin folder is protected, says why, and works once it is not', async () => {
        const c = computer('alone', { protectedFolders: ['AI-Organiser'] });
        const s = start(c);
        await s.refresh();
        expect(s.health().readOnly).toBe(true);
        expect(await s.update((x) => addPatch(x, 'a', 'Anna'))).toEqual({ ok: false, error: 'meeting-people-protected' });
        expect(c.writes).toEqual([]);
        (c.settings as { protectedFolders: string[] }).protectedFolders = [];
        await add(s, 'Anna');
        expect(s.health().readOnly).toBe(false);
    });

    it('asks for the path the file is at now: moved into a protected folder, it is left alone', async () => {
        const c = computer('alone', { protectedFolders: ['Locked'] });
        const s = start(c);
        await add(s, 'Anna');
        const from = ownPath(c);
        const to = `Locked/${from.split('/').pop()!}`;
        put(c, to, c.files.get(from)!);
        c.files.delete(from);
        const before = c.files.get(to);
        expect(await s.update((x) => addPatch(x, 'b', 'Bo'))).toEqual({ ok: false, error: 'meeting-people-protected' });
        expect(c.files.get(to)).toBe(before);
        expect(names(s)).toEqual(['Anna']);
    });
});

describe('several computers', () => {
    it('each writes only its own file and both see everybody; a removal reaches the other file and its local copy', async () => {
        const a = computer('anvil');
        const b = computer('birch', { pluginFolder: 'Other' });
        const sa = start(a);
        const sb = start(b);
        await add(sa, 'Anna');
        await add(sb, 'Bo');
        sync(a, b); sync(b, a);
        await sa.refresh(); await sb.refresh();
        expect(names(sa)).toEqual(['Anna', 'Bo']);
        expect(names(sb)).toEqual(['Anna', 'Bo']);
        const bFile = a.files.get(ownPath(b));
        await add(sa, 'Cem');
        expect(a.files.get(ownPath(b))).toBe(bFile);

        const bo = [...sa.get().people.values()].find((p) => p.name === 'Bo')!.id;
        expect((await sa.update((x) => removePatch(x, bo, sha))).ok).toBe(true);
        sync(a, b);
        await sb.refresh();
        expect(names(sb)).toEqual(['Anna', 'Cem']);
        expect((await decode(b.files.get(ownPath(b))!)).people).toEqual({});
        expect(JSON.stringify(b.local.get('ai-organiser-people'))).not.toContain('Bo');
        // ... and an old version of that file does not bring the person back
        put(a, ownPath(b), bFile!);
        await sa.refresh();
        expect(names(sa)).toEqual(['Anna', 'Cem']);
    });

    it('a copied computer with another name takes its own file, and keeps the changes it had', async () => {
        const a = computer('anvil');
        const sa = start(a);
        await add(sa, 'Anna');
        const b = computer('copy of anvil');
        for (const [k, v] of a.files) put(b, k, v);
        for (const [k, v] of a.local) b.local.set(k, structuredClone(v));
        const sb = start(b);
        await sb.refresh();
        await add(sb, 'Bo');
        expect(ownId(b)).not.toBe(ownId(a));
        expect(b.files.get(ownPath(a))).toBe(a.files.get(ownPath(a)));
        expect(names(sb)).toEqual(['Anna', 'Bo']);
    });

    for (const [how, restart] of [['one version overwrites the other', false], ['one version overwrites the other', true], ['both are merged into garbled text', false], ['both are merged into garbled text', true]] as const) {
        it(`two computers with one id and one name: ${how}${restart ? ', then a restart' : ''}; nobody is lost`, async () => {
            const a = computer('twin');
            let sa = start(a);
            await add(sa, 'Anna');
            const b = computer('twin');
            for (const [k, v] of a.files) put(b, k, v);
            for (const [k, v] of a.local) b.local.set(k, structuredClone(v));
            let sb = start(b);
            for (let i = 0; i < 20; i++) { await add(sa, `A${i}`); await add(sb, `B${i}`); }
            const shared = ownPath(a);
            expect(ownPath(b)).toBe(shared);
            const winner = how.startsWith('one') ? b.files.get(shared)! : `${a.files.get(shared)!.slice(0, 300)}${b.files.get(shared)!.slice(200)}`;
            put(a, shared, winner); put(b, shared, winner);
            if (restart) { sa = start(a); sb = start(b); }
            await sa.refresh(); await sb.refresh();
            await add(sa, 'Last A');
            await add(sb, 'Last B');
            expect(ownId(a)).not.toBe(ownId(b));
            for (let i = 0; i < 2; i++) { sync(a, b); sync(b, a); await sa.refresh(); await sb.refresh(); }
            const all = ['Anna', 'Last A', 'Last B', ...Array.from({ length: 20 }, (_, i) => [`A${i}`, `B${i}`]).flat()].sort();
            expect(names(sa)).toEqual(all);
            expect(names(sb)).toEqual(all);
        });
    }

    it('settings that sync, do not sync, or come back old never make two computers write one file', async () => {
        const a = computer('anvil');
        const sa = start(a);
        await add(sa, 'Anna');
        const b = computer('birch', {}, { data: a.data() });
        const sb = start(b);
        sync(a, b);
        await add(sb, 'Bo');
        b.setData({});
        await add(sb, 'Cem');
        expect(ownId(a)).not.toBe(ownId(b));
        expect(peoplePaths(b)).toHaveLength(2);
        expect(b.files.get(ownPath(a))).toBe(a.files.get(ownPath(a)));
    });
});

// ---- what sync services and git do to files ------------------------------------------------------------------------------------------

const CONFLICT_NAMES = [' (Conflicted copy birch 202612151200)', '-BIRCH', ' 2', " (Anna's conflicted copy 2026-12-15)", ' (1)', '.sync-conflict-20261215-120000-ABCDEFG'];

describe('conflict copies of every service', () => {
    it.each(CONFLICT_NAMES)('"%s": an older copy changes nothing, is left where it is, and people only in it are there', async (suffix) => {
        const c = computer('anvil');
        const s = start(c);
        await add(s, 'Anna');
        const old = c.files.get(ownPath(c))!;
        await add(s, 'Bo');
        const copy = ownPath(c).replace(/\.md$/, `${suffix}.md`);
        put(c, copy, old);
        await s.refresh();
        expect(names(s)).toEqual(['Anna', 'Bo']);
        await add(s, 'Cem');
        expect(c.files.get(copy)).toBe(old);
        // A copy that holds something the original lost
        const only = await decode(old);
        put(c, copy, await encodePeopleFile(applyPatch(only, { people: { zz: { name: 'Dora', aliases: [], n: 9 } } }), sha));
        await s.refresh();
        expect(names(s)).toEqual(['Anna', 'Bo', 'Cem', 'Dora']);
        expect(s.health().unreadable).toBe(0);
    });
});

type Harm = { name: string; text?: (good: string) => string; unreadable?: true; gone?: true; shown: 'unreadable' | 'missing' | 'nothing' };
const HARMS: Harm[] = [
    { name: 'empty', text: () => '', shown: 'unreadable' },
    { name: 'half written', text: (g) => g.slice(0, Math.floor(g.length / 2)), shown: 'unreadable' },
    { name: 'git conflict markers', text: (g) => `<<<<<<< HEAD\n${g}=======\n${g}>>>>>>> other\n`, shown: 'unreadable' },
    { name: 'listed but not downloaded', unreadable: true, shown: 'unreadable' },
    { name: 'gone', gone: true, shown: 'missing' },
    { name: 'other line endings', text: (g) => g.replace(/\n/g, '\r\n'), shown: 'nothing' },
];

describe.each(HARMS)('a file that is $name', (harm) => {
    const spoil = (c: Computer, path: string): string | undefined => {
        const good = c.files.get(path)!;
        if (harm.gone) { c.files.delete(path); return undefined; }
        if (harm.unreadable) { c.unreadable.add(path); c.tick(path); return good; }
        const bad = harm.text!(good);
        put(c, path, bad);
        return bad;
    };
    const heal = (c: Computer, path: string, good: string): void => { c.unreadable.delete(path); put(c, path, good); };
    const shown = (s: MeetingPeopleStore): string => (s.health().unreadable > 0 ? 'unreadable' : s.health().missing.length > 0 ? 'missing' : 'nothing');

    it.each([false, true])('of another computer (restart: %s): said, never written, and right again when the file is', async (restart) => {
        const a = computer('anvil');
        const b = computer('birch');
        const sb = start(b);
        await add(sb, 'Bo');
        let s = start(a);
        await add(s, 'Anna');
        sync(b, a);
        await s.refresh();
        const path = ownPath(b);
        const good = a.files.get(path)!;
        const bad = spoil(a, path);
        if (restart) s = start(a);
        await s.refresh();
        expect(shown(s)).toBe(harm.shown);
        await add(s, 'Cem');
        expect(a.files.get(path)).toBe(bad);
        if (!restart && !harm.gone) expect(names(s)).toEqual(['Anna', 'Bo', 'Cem']); // the last good version of this session
        else expect(names(s)).toEqual(harm.shown === 'nothing' ? ['Anna', 'Bo', 'Cem'] : ['Anna', 'Cem']);
        heal(a, path, good);
        await s.refresh();
        expect(shown(s)).toBe('nothing');
        expect(names(s)).toEqual(['Anna', 'Bo', 'Cem']);
    });

    it.each([false, true])('of its own (restart: %s): not written over; the next change goes to a new file with everything', async (restart) => {
        const a = computer('anvil');
        let s = start(a);
        await add(s, 'Anna');
        await add(s, 'Bo');
        const path = ownPath(a);
        const id = peopleFileId(path);
        const good = a.files.get(path)!;
        const bad = spoil(a, path);
        if (restart) s = start(a);
        await s.refresh();
        expect(shown(s)).toBe(harm.shown);
        await add(s, 'Cem');
        expect(names(s)).toEqual(['Anna', 'Bo', 'Cem']);
        if (harm.shown === 'nothing') { expect(ownId(a)).toBe(id); return; }
        expect(ownId(a)).not.toBe(id);
        expect(a.files.get(path)).toBe(bad);
        heal(a, path, good);
        await s.refresh();
        expect(shown(s)).toBe('nothing');
        expect(names(s)).toEqual(['Anna', 'Bo', 'Cem']);
    });
});

describe('more of the same', () => {
    it('a file he deleted himself can be ignored', async () => {
        const c = computer('anvil');
        const s = start(c);
        await add(s, 'Anna');
        put(c, 'AI-Organiser/Config/People/aio-people-00000000000b.md', await encodePeopleFile({ ...emptyPeopleFile('00000000000b'), people: { b: { name: 'Bo', aliases: [], n: 1 } } }, sha));
        await s.refresh();
        c.files.delete('AI-Organiser/Config/People/aio-people-00000000000b.md');
        await s.refresh();
        expect(s.health().missing).toEqual(['00000000000b']);
        await s.ignoreMissing();
        expect(s.health().missing).toEqual([]);
        const again = start(c);
        await again.refresh();
        expect(again.health().missing).toEqual([]);
    });

    it('a file whose content belongs to another id is not believed', async () => {
        const c = computer('anvil');
        const s = start(c);
        put(c, 'x/aio-people-00000000000b.md', await encodePeopleFile({ ...emptyPeopleFile('00000000000c'), people: { b: { name: 'Bo', aliases: [], n: 1 } } }, sha));
        await s.refresh();
        expect(names(s)).toEqual([]);
        expect(s.health().unreadable).toBe(1);
    });

    it('stopped between noting the write and writing, the file is still its own', async () => {
        const c = computer('anvil');
        const s = start(c);
        await add(s, 'Anna');
        const id = ownId(c);
        c.failWrites.when = isPeopleFile;
        await s.update((x) => addPatch(x, 'b', 'Bo'));
        c.failWrites.when = null;
        const again = start(c);
        await add(again, 'Cem');
        expect(ownId(c)).toBe(id);
        expect(peoplePaths(c)).toHaveLength(1);
    });

    it('no file passes 1 MB: the next change starts an empty one, and a removed name leaves the full one too', async () => {
        const c = computer('anvil');
        const s = start(c);
        await add(s, 'Anna');
        const big = (x: CombinedPeople, from: number): PeoplePatch => ({ people: Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`big${from + i}`, { name: `${from + i} ${'n'.repeat(90)}`, aliases: Array.from({ length: 4 }, (_x, k) => `${k} ${from + i} ${'a'.repeat(80)}`), n: x.maxN + 1 }])) });
        for (let i = 0; i < 4; i++) expect((await s.update((x) => big(x, i * 900))).ok).toBe(true);
        expect(peoplePaths(c).length).toBeGreaterThan(1);
        for (const p of peoplePaths(c)) expect(c.files.get(p)!.length).toBeLessThanOrEqual(MAX_WRITE_CHARS);
        expect(s.get().people.size).toBe(3601);
        const full = peoplePaths(c).filter((p) => p !== ownPath(c));
        expect((await s.update((x) => removePatch(x, 'p1', sha))).ok).toBe(true);
        for (const p of full) expect((await decode(c.files.get(p)!)).people.p1).toBeUndefined();
        expect([...s.get().people.values()].some((p) => p.name === 'Anna')).toBe(false);
    });

    it('changes asked for at the same time all land, one after the other', async () => {
        const c = computer('anvil');
        const s = start(c);
        await Promise.all(Array.from({ length: 25 }, (_, i) => add(s, `P${i}`)));
        expect(s.get().people.size).toBe(25);
        expect(peoplePaths(c)).toHaveLength(1);
    });

    it('a burst of 100 file events is one look', async () => {
        vi.useFakeTimers();
        const c = computer('anvil');
        const s = start(c);
        for (let i = 0; i < 60; i++) put(c, `S/aio-people-${i.toString(16).padStart(12, '0')}.md`, await encodePeopleFile({ ...emptyPeopleFile(i.toString(16).padStart(12, '0')), people: { [`q${i}`]: { name: `Q${i}`, aliases: [], n: 1 } } }, sha));
        const stop = watchPeopleFiles(c.plugin.app, () => s.changed());
        const before = s.combinations;
        for (let i = 0; i < 100; i++) c.fire('modify', peoplePaths(c)[i % 60]);
        await vi.advanceTimersByTimeAsync(600);
        vi.useRealTimers();
        await s.refresh();
        expect(s.combinations - before).toBeLessThanOrEqual(2);
        expect(s.get().people.size).toBe(60);
        expect(s.health().many).toBe(true);
        stop();
        // Other notes never cause a look
        const at = s.combinations;
        c.files.set('Note.md', 'x');
        c.fire('modify', 'Note.md');
        expect(s.combinations).toBe(at);
    });

    it('an answer and the people it adds are one write', async () => {
        const c = computer('anvil');
        const s = start(c);
        await add(s, 'Anna');
        const n = c.writes.length;
        await s.update((x) => answerPatch(x, 'm', { id: 'a1', kind: 'named', recorded: '2026-12-01', speakersSha256: S, present: ['new'], labels: [] }, { new: { name: 'Bo', aliases: [], n: x.maxN + 1 } }));
        expect(c.writes).toHaveLength(n + 1);
        expect(s.get().live.get('m')).toHaveLength(1);
        expect(names(s)).toEqual(['Anna', 'Bo']);
    });
});

describe('found by the code audit', () => {
    it('a rename on another computer is told, also when its number is below one that is known', async () => {
        const c = computer('anvil');
        const s = start(c);
        const other = 'AI-Organiser/Config/People/aio-people-00000000000b.md';
        const bo = async (name: string, n: number): Promise<string> => encodePeopleFile({ ...emptyPeopleFile('00000000000b'), people: { b: { name, aliases: [], n } } }, sha);
        put(c, other, await bo('Bo', 1));
        for (const n of ['Anna', 'Cem', 'Dora']) await add(s, n);
        const told = vi.fn();
        s.subscribe(told);
        put(c, other, await bo('Bosse', 2));
        await s.refresh();
        expect(names(s)).toContain('Bosse');
        expect(told).toHaveBeenCalledTimes(1);
        await s.refresh();
        expect(told).toHaveBeenCalledTimes(1);
    });

    it('a full own file that is gone is made again, next to a file with the new change', async () => {
        const c = computer('anvil');
        const s = start(c);
        const many = (x: CombinedPeople, from: number, count: number): PeoplePatch => ({ people: Object.fromEntries(Array.from({ length: count }, (_, i) => [`m${from + i}`, { name: `${from + i} ${'n'.repeat(90)}`, aliases: Array.from({ length: 4 }, (_x, k) => `${k} ${from + i} ${'a'.repeat(80)}`), n: x.maxN + 1 }])) });
        expect((await s.update((x) => many(x, 0, 1100))).ok).toBe(true);
        for (let i = 0; i < 51; i++) await add(s, `Small ${i}`);
        expect(peoplePaths(c)).toHaveLength(1);
        c.files.delete(ownPath(c));
        expect((await s.update((x) => many(x, 5000, 500))).ok).toBe(true);
        expect(s.get().people.size).toBe(1100 + 51 + 500);
        for (const p of peoplePaths(c)) expect(c.files.get(p)!.length).toBeLessThanOrEqual(MAX_WRITE_CHARS);
        const again = start(c);
        await again.refresh();
        expect(again.get().people.size).toBe(1100 + 51 + 500);
        // 52 writes of a file of nearly 1 MB
    }, 30_000);

    it('a folder that is moved or deleted is looked at too', () => {
        const handlers: Record<string, (f: unknown, old?: string) => void> = {};
        const app = { vault: { on: (ev: string, fn: (f: unknown, old?: string) => void) => { handlers[ev] = fn; return {}; }, offref: () => undefined } };
        const seen = vi.fn();
        watchPeopleFiles(app as never, seen);
        const folder = new TFolder();
        folder.path = 'Elsewhere';
        handlers.rename(folder, 'AI-Organiser/Config');
        handlers.delete(folder);
        expect(seen).toHaveBeenCalledTimes(2);
        handlers.modify(createTFile('Notes/a.md'));
        expect(seen).toHaveBeenCalledTimes(2);
    });

    it('a long chain of merges is followed to its end, and a circle ends in its smallest id', () => {
        const merged = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`c${i}`, { into: `c${i + 1}`, n: i + 1 }]));
        const people = Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`c${i}`, { name: `N${i}`, aliases: [], n: i + 1 }]));
        const all = combinePeople([{ ...emptyPeopleFile('00000000000a'), people, merged }]);
        expect(all.finalId('c0')).toBe('c1000');
        const ring = combinePeople([{ ...emptyPeopleFile('00000000000a'), people: { x: people.c1, y: people.c2, z: people.c3 }, merged: { z: { into: 'y', n: 1 }, y: { into: 'x', n: 2 }, x: { into: 'y', n: 3 } } }]);
        expect(['x', 'y', 'z'].map((p) => ring.finalId(p))).toEqual(['x', 'x', 'x']);
    });

    it('a change that was reported as not saved is not made later', async () => {
        const c = computer('anvil');
        const s = start(c);
        await add(s, 'Anna');
        c.failWrites.when = isPeopleFile;
        expect((await s.update((x) => addPatch(x, 'b', 'Bo'))).ok).toBe(false);
        c.failWrites.when = null;
        // The own file is gone, so it is made again from what this computer knows
        c.files.delete(ownPath(c));
        await add(s, 'Cem');
        expect(names(s)).toEqual(['Anna', 'Cem']);
    });
});
