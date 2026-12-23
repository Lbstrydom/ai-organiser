import { describe, it, expect } from 'vitest';
import { SeriesWorld, meetingNote, uuid } from './helpers/seriesWorld';
import { joinSeries, lastOf, leaveSeries, membersOf, planJoin, roleOf, seriesIndex, seriesNote, seriesNoteAt, suggestSeries, withoutShared, type SeriesNote } from '../src/services/rhythm/meetingSeries';
import { withMeetingFrontmatter } from '../src/services/meetingPipeline/meetingNoteFormat';

const n = (path: string, o: { id: number; day?: string; people?: string[]; label?: string } ): SeriesNote =>
    seriesNote(path, path.replace(/\.md$/, ''), { 'aio-meeting-id': uuid(o.id), 'aio-note-type': 'meeting', ...(o.day ? { recorded: `${o.day}T09:00:00` } : {}), ...(o.people ? { 'aio-attendees': o.people } : {}), ...(o.label ? { 'aio-same-meeting': o.label } : {}) })!;
const never = () => false;

describe('which notes are one series', () => {
    it('a note alone is no series; a note that names the id of another is in its series, whatever the paths are', () => {
        const [a, b, c] = [n('A.md', { id: 1, day: '2026-12-02' }), n('sub/B.md', { id: 2, day: '2026-12-09', label: uuid(1) }), n('C.md', { id: 3, day: '2026-12-09' })];
        expect(membersOf([a, c], a)).toEqual([]);
        expect(membersOf([a, b, c], a).map((x) => x.path)).toEqual(['sub/B.md', 'A.md']);
        expect(membersOf([a, b, c], c)).toEqual([]);
    });
    it('the label stays when the note it came from is gone, and any other value is no series', () => {
        const [b, c] = [n('B.md', { id: 2, label: uuid(1) }), n('C.md', { id: 3, label: uuid(1).toUpperCase() })];
        expect(membersOf([b, c], b)).toHaveLength(2);
        for (const label of ['none', 'the weekly', '[x]']) expect(n('D.md', { id: 4, label }).label).toBeNull();
    });
    it('two notes with one id are in no series, and neither is written', () => {
        const all = withoutShared([n('A.md', { id: 1 }), n('A 1.md', { id: 1 }), n('B.md', { id: 2, label: uuid(1) })]);
        expect(all.map((x) => [x.label === null, x.shared])).toEqual([[true, true], [true, true], [false, false]]);
        expect(planJoin(all, all[0], all[2], never, () => uuid(9))).toEqual({ ok: false, error: 'same-meeting-shared-id' });
    });
    it('a voice note and an ordinary note are not meetings', () => {
        expect(seriesNote('v.md', 'v', { 'aio-meeting-id': uuid(1), 'aio-note-type': 'voice' })).toBeNull();
        expect(seriesNote('v.md', 'v', { title: 'x' })).toBeNull();
    });
    it('last time is the newest up to today; a later or undated note still shows the list, an older one the way to it', () => {
        const [old, today, next, undated] = [n('1.md', { id: 1, day: '2026-12-09' }), n('2.md', { id: 2, day: '2026-12-16', label: uuid(1) }), n('3.md', { id: 3, day: '2026-12-23', label: uuid(1) }), n('4.md', { id: 4, label: uuid(1) })];
        const last = lastOf([next, old, undated, today], '2026-12-16');
        expect(last?.path).toBe('2.md');
        expect([old, today, next, undated].map((x) => roleOf(x, last, '2026-12-16'))).toEqual(['earlier', 'list', 'list', 'list']);
        expect(lastOf([next, undated], '2026-12-16')).toBeNull();
        expect(roleOf(next, null, '2026-12-16')).toBeNull();
    });
});

describe('the note to ask about', () => {
    const now = n('2026-12-16 Garden team 12.md', { id: 5, day: '2026-12-16', people: ['[[Nina]]', '[[Ben]]'] });
    it('the same title without the day and the numbers, the newest first', () => {
        const all = [now, n('2026-12-02 Garden team 10.md', { id: 1, day: '2026-12-02' }), n('2026-12-09 garden Team.md', { id: 2, day: '2026-12-09' })];
        expect(suggestSeries(now, all)).toMatchObject({ note: { meetingId: uuid(2) }, reasons: [{ kind: 'same-title' }, { kind: 'time', weekday: 3, minutes: 540 }] });
    });
    it('never a later note, one more than 100 days back, one answered with no, or another title without the people', () => {
        const no = [n('2026-12-17 Garden team.md', { id: 1, day: '2026-12-17' }), n('2026-09-06 Garden team.md', { id: 2, day: '2026-09-06' }), n('2026-12-09 Garden team.md', { id: 3, day: '2026-12-09', label: 'none' }), n('2026-12-08 Garden team budget.md', { id: 4, day: '2026-12-08' }), n('2026-12-09 Kitchen.md', { id: 6, day: '2026-12-09' })];
        expect(suggestSeries(now, [now, ...no])).toBeNull();
        expect(suggestSeries(now, [now, n('2026-09-07 Garden team.md', { id: 2, day: '2026-09-07' })])?.note.meetingId).toBe(uuid(2));
    });
    it('one earlier note needs two of title words, weekday and time, people; each alone never asks', () => {
        const other = (title: string, day: string, people: string[] = []) => n(`${day} ${title}.md`, { id: 4, day, people });
        const kinds = (o: SeriesNote) => suggestSeries(now, [now, o])?.reasons.map((r) => r.kind) ?? null;
        expect(kinds(other('Garden team budget', '2026-12-08', ['[[5 People/Nina|Nina]]', '[[Ola]]']))).toBeNull();
        expect(kinds(other('Garden team budget', '2026-12-08', ['[[nina]]', '[[Ola]]']))).toEqual(['title-words', 'people']);
        expect(kinds(other('Garden team budget', '2026-12-09'))).toEqual(['title-words', 'time']);
        expect(kinds(other('Kitchen', '2026-12-09', ['[[Nina]]', '[[Ben]]']))).toEqual(['time', 'people']);
        for (const o of [other('Garden team budget', '2026-12-08'), other('Kitchen', '2026-12-09'), other('Kitchen', '2026-12-08', ['[[Nina]]', '[[Ben]]']), other('Kitchen', '2026-12-09', ['[[Ola]]', '[[Kim]]'])]) expect(kinds(o)).toBeNull();
    });
    it('a title of recorder words says nothing, also when both notes have it', () => {
        const at = (title: string, id: number, day: string) => n(`${title}.md`, { id, day });
        expect(suggestSeries(at('New recording 12', 5, '2026-12-16'), [at('New recording 11', 4, '2026-12-09')])).toBeNull();
    });
    it('a series the person confirmed needs one signal, and its usual time is one two of its notes share', () => {
        const at = (id: number, day: string, time: string) => seriesNote(`K${id}.md`, `Kitchen ${'abcdefg'[id]}`, { 'aio-meeting-id': uuid(id), 'aio-note-type': 'meeting', recorded: `${day}T${time}:00`, ...(id === 5 ? {} : { 'aio-same-meeting': uuid(1) }) })!;
        const asked = at(5, '2026-12-16', '09:15');
        expect(suggestSeries(asked, [asked, at(1, '2026-12-02', '09:00'), at(2, '2026-12-09', '09:20')])).toMatchObject({ note: { path: 'K2.md' }, reasons: [{ kind: 'time', weekday: 3, minutes: 560 }] });
        expect(suggestSeries(asked, [asked, at(1, '2026-12-02', '09:31'), at(2, '2026-12-09', '09:20')])).toBeNull();
        expect(suggestSeries(asked, [asked, at(1, '2026-12-01', '09:00'), at(2, '2026-12-09', '09:20')])).toBeNull();
    });
    it('any earlier meeting of the series can be the one that agrees', () => {
        const s = (title: string, id: number, day: string) => n(`${title}.md`, { id, day, label: uuid(1) });
        const asked = n('Garden budget 3.md', { id: 5, day: '2026-12-17' });
        expect(suggestSeries(asked, [asked, s('Garden budget', 1, '2026-12-01'), s('Annual accounts', 2, '2026-12-08')])).toMatchObject({ note: { path: 'Annual accounts.md' }, reasons: [{ kind: 'same-title' }] });
    });
    it('a note left alone with its own mark may be asked about again', () => {
        const alone = n('2026-12-16 Garden team.md', { id: 5, day: '2026-12-16', label: uuid(5) });
        expect(suggestSeries(alone, [alone, n('2026-12-09 Garden team.md', { id: 2, day: '2026-12-09' })])?.note.path).toBe('2026-12-09 Garden team.md');
    });
    it('a note that was answered for, or is grouped, is not asked about', () => {
        const earlier = n('2026-12-09 Garden team.md', { id: 2, day: '2026-12-09' });
        expect(suggestSeries({ ...now, said: true, label: null }, [now, earlier])).toBeNull();
        expect(suggestSeries(now, [now, earlier, n('x.md', { id: 7, label: uuid(5) })])).toBeNull();
    });
});

describe('the edits of a join', () => {
    const [a, b] = [n('A.md', { id: 1, day: '2026-12-02' }), n('B.md', { id: 2, day: '2026-12-09' })];
    const x = n('X.md', { id: 3, day: '2026-11-02', label: uuid(2) });
    const w = n('W.md', { id: 4, day: '2026-11-03', label: uuid(1) });
    const paths = (r: ReturnType<typeof planJoin>) => (r.ok ? r.value.map((e) => [e.note.path, e.label]) : r.error);
    it('one note alone moves; the later one when both are', () => {
        expect(paths(planJoin([a, b], a, b, never, () => ''))).toEqual([['A.md', uuid(1)], ['B.md', uuid(1)]]);
        expect(paths(planJoin([a, b, x], a, b, never, () => ''))).toEqual([['B.md', uuid(2)], ['A.md', uuid(2)]]);
    });
    it('two series: every note of one side, the chosen one last, so a second press finishes what a failure left', () => {
        expect(paths(planJoin([a, b, x, w], a, b, never, () => ''))).toEqual([['A.md', uuid(1)], ['X.md', uuid(1)], ['B.md', uuid(1)]]);
    });
    it('a protected note sends the change the other way; protected on both sides writes nothing', () => {
        expect(paths(planJoin([a, b], a, b, (p) => p === 'B.md', () => ''))).toEqual([['A.md', uuid(2)]]);
        expect(paths(planJoin([a, b], a, b, () => true, () => ''))).toBe('protected-path');
    });
    it('a note that said no takes the other label; two of them get a new one', () => {
        const [na, nb] = [n('A.md', { id: 1, label: 'none' }), n('B.md', { id: 2, label: 'none' })];
        expect(paths(planJoin([na, b], na, b, never, () => ''))).toEqual([['B.md', uuid(2)], ['A.md', uuid(2)]]);
        expect(paths(planJoin([na, nb], na, nb, never, () => uuid(9)))).toEqual([['A.md', uuid(9)], ['B.md', uuid(9)]]);
        expect(paths(planJoin([a, b], a, a, never, () => ''))).toEqual([]);
    });
});

describe('the writes', () => {
    const world = () => { const w = new SeriesWorld(); const texts = [1, 2, 3].map((i) => w.note(`M${i}.md`, { id: i, day: `2026-12-0${i}`, open: ['Risk: The gate sticks'] })); return { w, texts, p: w.make() as never }; };
    it('two answers at the same moment: the second is planned from what the first wrote, and all end in one series', async () => {
        const w = new SeriesWorld();
        for (const i of [1, 2, 3]) w.note(`M${i}.md`, { id: i, day: `2026-12-0${i}` });
        const p = w.make() as never;
        const both = await Promise.all([joinSeries(p, 'M1.md', 'M2.md'), joinSeries(p, 'M3.md', 'M2.md')]);
        expect(both.every((r) => r.ok)).toBe(true);
        expect(membersOf(seriesIndex(p), seriesNoteAt(p, 'M2.md')!)).toHaveLength(3);
    });
    it('two writes before the cache catches up: the first one showing up does not undo the second', async () => {
        const w = new SeriesWorld();
        for (const i of [1, 2]) w.note(`M${i}.md`, { id: i, day: `2026-12-0${i}` });
        const p = w.make() as never;
        w.freeze();
        await joinSeries(p, 'M1.md', 'M2.md');
        const joined = w.disk.get('M2.md')!;
        await leaveSeries(p, 'M2.md');
        const left = w.disk.get('M2.md')!;
        w.disk.set('M2.md', joined); w.freeze(); w.disk.set('M2.md', left); w.changed();
        expect(seriesNoteAt(p, 'M2.md')!.label).toBeNull();
        w.freeze(); w.changed();
        expect(seriesNoteAt(p, 'M2.md')!.label).toBeNull();
    });
    it('while the cache lags what was written counts; a newer value from elsewhere wins at once', async () => {
        const w = new SeriesWorld();
        for (const i of [1, 2]) w.note(`M${i}.md`, { id: i, day: `2026-12-0${i}` });
        const p = w.make() as never;
        w.freeze();
        await joinSeries(p, 'M1.md', 'M2.md');
        expect(membersOf(seriesIndex(p), seriesNoteAt(p, 'M2.md')!)).toHaveLength(2);
        w.note('M2.md', { id: 2, day: '2026-12-02', props: 'aio-same-meeting: none' });
        w.lag = false; w.changed();
        expect(seriesNoteAt(p, 'M2.md')!.label).toBeNull();
    });
    it('Yes adds one property to both notes, the first one too, and nothing else', async () => {
        const { w, texts, p } = world();
        expect(await joinSeries(p, 'M1.md', 'M2.md')).toEqual({ ok: true, value: undefined });
        for (const i of [0, 1]) expect(w.disk.get(`M${i + 1}.md`)).toBe(texts[i].replace('\n---\n\n', `\naio-same-meeting: ${uuid(1)}\n---\n\n`));
        expect(membersOf(seriesIndex(p), seriesNoteAt(p, 'M1.md')!)).toHaveLength(2);
        // The first note goes to the trash: the rest still know each other
        await joinSeries(p, 'M2.md', 'M3.md');
        w.files.delete('M1.md'); w.disk.delete('M1.md'); w.changed();
        expect(membersOf(seriesIndex(p), seriesNoteAt(p, 'M2.md')!).map((n) => n.path)).toEqual(['M3.md', 'M2.md']);
    });
    it('Windows line ends stay', async () => {
        const w = new SeriesWorld();
        w.note('M1.md', { id: 1 });
        const text = meetingNote({ id: 2 }).replace(/\n/g, '\r\n');
        w.add('M2.md', text);
        expect((await joinSeries(w.make() as never, 'M1.md', 'M2.md')).ok).toBe(true);
        expect(w.disk.get('M2.md')!.replace(`aio-same-meeting: ${uuid(1)}\r\n`, '')).toBe(text);
    });
    it('No and leaving write none; the others stay together, also when the label was that note\'s own id', async () => {
        const { w, p } = world();
        await joinSeries(p, 'M1.md', 'M2.md'); await joinSeries(p, 'M2.md', 'M3.md');
        expect((await leaveSeries(p, 'M1.md')).ok).toBe(true);
        expect(w.disk.get('M1.md')).toContain('aio-same-meeting: none\n');
        expect(membersOf(seriesIndex(p), seriesNoteAt(p, 'M2.md')!).map((m) => m.path)).toEqual(['M3.md', 'M2.md']);
    });
    it('what was written counts before the metadata cache has it', async () => {
        const { w, p } = world();
        w.freeze();
        await joinSeries(p, 'M1.md', 'M2.md');
        expect(membersOf(seriesIndex(p), seriesNoteAt(p, 'M1.md')!)).toHaveLength(2);
    });
    it('a protected note, a note that is gone and a note that is another meeting now are refused', async () => {
        const { w } = world();
        const before = new Map(w.disk);
        const p = w.make({ protectedFolders: ['Safe'] }) as never;
        w.note('Safe/A.md', { id: 8 }); w.note('Safe/B.md', { id: 9 });
        expect(await joinSeries(p, 'Safe/A.md', 'Safe/B.md')).toEqual({ ok: false, error: 'protected-path' });
        expect(await leaveSeries(p, 'gone.md')).toEqual({ ok: false, error: 'target-missing' });
        w.freeze();
        w.disk.set('M2.md', w.disk.get('M2.md')!.replace(uuid(2), uuid(7)));
        expect(await leaveSeries(p, 'M2.md')).toEqual({ ok: false, error: 'target-missing' });
        expect(w.disk.get('M1.md')).toBe(before.get('M1.md'));
    });
    it('a merge that fails half-way says so, and pressing again finishes it', async () => {
        const w = new SeriesWorld();
        w.note('A.md', { id: 1, day: '2026-12-01' }); w.note('A2.md', { id: 2, day: '2026-12-02', props: `aio-same-meeting: ${uuid(1)}` });
        w.note('B.md', { id: 3, day: '2026-12-03' }); w.note('B2.md', { id: 4, day: '2026-12-04', props: `aio-same-meeting: ${uuid(3)}` });
        const p = w.make();
        const process = p.app.vault.process;
        p.app.vault.process = async (f, fn) => { if (f.path === 'B2.md') throw new Error('locked'); return process(f, fn); };
        expect(await joinSeries(p as never, 'A.md', 'B2.md')).toEqual({ ok: false, error: 'same-meeting-unfinished' });
        p.app.vault.process = process;
        expect((await joinSeries(p as never, 'A.md', 'B2.md')).ok).toBe(true);
        expect(membersOf(seriesIndex(p as never), seriesNoteAt(p as never, 'A.md')!)).toHaveLength(4);
    });
    it('a remake keeps both properties', () => {
        const text = meetingNote({ id: 1, props: `aio-same-meeting: ${uuid(2)}\naio-taken-off:\n  - p-0123456789ab` });
        const made = withMeetingFrontmatter(text, { 'aio-note-type': 'meeting', recorded: '2026-12-10' }, 'x');
        const out = made;
        expect(out).toContain(`aio-same-meeting: ${uuid(2)}`);
        expect(out).toContain('p-0123456789ab');
    });
});
