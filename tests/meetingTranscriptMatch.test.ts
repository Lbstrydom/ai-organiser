import { describe, expect, it } from 'vitest';
import { MATCH, Stopped, judgeSpeakers, matchCall, pacer, shiftNear, spoken, type Compared, type SpeakerMatch } from '../src/services/meetingPipeline/transcriptMatch';
import { differences, holes, likeness, missingLines, splitSpeaker } from '../src/services/meetingPipeline/transcriptDiff';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { call, hear, named, ours, random, type Ears, type Said } from './helpers/inventedCalls';

const isName = (label: string): string | null => (/^Speaker \d|@|^\+/.test(label) ? null : label.replace(/ \|.*$/, ''));
async function compare(a: TranscriptLine[], ...others: TranscriptLine[][]): Promise<{ mine: Awaited<ReturnType<typeof spoken>>; files: Compared[]; who: Record<string, SpeakerMatch> } | null> {
    const mine = await spoken(a);
    const files: Compared[] = [];
    for (const b of others) {
        const theirs = await spoken(b);
        const match = await matchCall(mine, theirs, b.length > 1 && b.every((l) => l.at % 60 === 0));
        if (match === null) return null;
        files.push({ theirs, match });
    }
    return { mine, files, who: Object.fromEntries(judgeSpeakers(mine, files, isName).map((s) => [s.label, s])) };
}
/** The same call heard twice; the platform started `late` seconds after the recording. */
function twice(seed: number, wrong: number, o: { minutes?: number; people?: number; mine?: Partial<Ears>; other?: Partial<Ears>; late?: number } = {}): { said: Said[]; a: TranscriptLine[]; b: TranscriptLine[] } {
    const rnd = random(seed);
    const said = call(rnd, o.minutes ?? 60, o.people ?? 4);
    const late = o.late ?? 240;
    return { said, a: hear(rnd, said, { wrong, name: ours, ...o.mine }), b: hear(rnd, said, { wrong, name: named, from: late, shift: -late, ...o.other }) };
}

describe('the same call', () => {
    for (const wrong of [0.1, 0.2, 0.3, 0.4]) {
        it(`is recognised with ${wrong * 100}% wrong words on each side, and nobody gets a wrong name`, async () => {
            for (let seed = 1; seed <= 10; seed++) {
                const { a, b } = twice(seed, wrong);
                const r = await compare(a, b);
                expect(r).not.toBeNull();
                expect(Math.abs(shiftNear(r!.files[0].match.pairs, 1800) - 240)).toBeLessThan(5);
                for (let who = 0; who < 4; who++) expect(r!.who[ours(who)]).toMatchObject({ verdict: 'clear', theirs: [named(who)] });
            }
        });
    }
    it('is recognised with long turns, Meet stamps, a paused recording and a short call', async () => {
        for (let seed = 1; seed <= 10; seed++) {
            const long = twice(seed, 0.3, { other: { turn: 400 } });
            expect((await compare(long.a, long.b))?.who['Speaker 1'].theirs).toEqual([named(0)]);
            const meet = twice(seed, 0.2, { late: 0, other: { stamp: 300, turn: 400 } });
            expect((await compare(meet.a, meet.b))?.who['Speaker 2']).toMatchObject({ theirs: [named(1)] });
            const paused = twice(seed, 0.2, {});
            const jumped = paused.a.map((l) => (l.at > 1800 ? { ...l, at: l.at + 600 } : l));
            expect((await compare(jumped, paused.b))?.who['Speaker 3']).toMatchObject({ verdict: 'clear', theirs: [named(2)] });
            const short = twice(seed, 0.2, { minutes: 6, people: 2, late: 30 });
            expect(await compare(short.a, short.b)).not.toBeNull();
        }
    });
    it('is recognised in a script without spaces', async () => {
        const rnd = random(5);
        const said = call(rnd, 20, 2).map((s) => ({ ...s, word: [...s.word].map((c) => String.fromCodePoint(0x4e00 + c.codePointAt(0)! * 7 + s.word.length)).join('') }));
        const glue = (ls: TranscriptLine[]): TranscriptLine[] => ls.map((l) => ({ ...l, text: l.text.replace(/ /g, '') }));
        expect(await compare(glue(hear(rnd, said, { wrong: 0, name: ours })), glue(hear(rnd, said, { wrong: 0, name: named })))).not.toBeNull();
    });
});

describe('another call', () => {
    it('is refused, whatever phrases the two share', async () => {
        for (let seed = 1; seed <= 200; seed++) {
            const rnd = random(seed);
            expect(await compare(hear(rnd, call(rnd, 30, 4), { wrong: 0.1, name: ours }), hear(rnd, call(rnd, 30, 4), { wrong: 0.1, name: named }))).toBeNull();
        }
    });
    it('is refused when only the opening and the closing words are the same', async () => {
        for (let seed = 1; seed <= 20; seed++) {
            const rnd = random(seed);
            const opening = call(rnd, 1.5, 1);
            const closing = call(rnd, 1, 1, 3700);
            const meeting = (): Said[] => [...opening, ...call(rnd, 58, 4, 100), ...closing];
            expect(await compare(hear(rnd, meeting(), { wrong: 0.1, name: ours }), hear(rnd, meeting(), { wrong: 0.1, name: named }))).toBeNull();
        }
    });
    it('is refused when there is almost nothing in it', async () => {
        const { a } = twice(1, 0.1);
        expect(await compare(a, [{ at: 0, speaker: 'Anna Berg', text: 'Hello everybody.' }])).toBeNull();
        expect(await compare([], a)).toBeNull();
        expect(await compare(a, [])).toBeNull();
    });
});

describe('who is who', () => {
    const verdicts = async (o: Parameters<typeof twice>[2], seed = 3): Promise<Record<string, SpeakerMatch>> => { const { a, b } = twice(seed, 0.2, o); return (await compare(a, b))!.who; };
    it('never gives one account for a room to anybody', async () => {
        const who = await verdicts({ other: { name: (w) => (w < 2 ? 'Room Oslo' : named(w)) } });
        expect(who['Speaker 1']).toMatchObject({ verdict: 'shared', theirs: ['Room Oslo'], with: ['Speaker 2'] });
        expect(who['Speaker 2']).toMatchObject({ verdict: 'shared', with: ['Speaker 1'] });
        expect(who['Speaker 3'].verdict).toBe('clear');
    });
    it('says when one speaker of ours is two people, and which lines are whose', async () => {
        const { a, b, said } = twice(3, 0.2, { mine: { name: (w) => ours(w === 1 ? 0 : w), turn: 12 } });
        const r = (await compare(a, b))!;
        expect(r.who['Speaker 1'].verdict).toBe('mixed');
        expect([...r.who['Speaker 1'].theirs].sort()).toEqual([named(0), named(1)]);
        const split = splitSpeaker(r.mine, r.files, 'Speaker 1', () => true);
        expect(split.length).toBeGreaterThan(50);
        const right = split.filter((l) => { const s = said.filter((x) => x.at >= l.in.at && x.at < l.in.at + 3); return s.some((x) => named(x.who) === l.speaker); });
        expect(right.length / split.length).toBeGreaterThan(0.97);
    });
    it('gives no name that is none, and none of two that look the same', async () => {
        expect((await verdicts({ other: { name: (w) => (w === 0 ? 'Speaker 9' : named(w)) } }))['Speaker 1'].verdict).toBe('unnamed');
        const twins = await verdicts({ other: { name: (w) => (w === 0 ? 'John Smith | Contoso' : w === 1 ? 'John Smith | Fabrikam' : named(w)) } });
        expect([twins['Speaker 1'].verdict, twins['Speaker 2'].verdict]).toEqual(['shared', 'shared']);
    });
    it('says nothing about who speaks only outside the part it covers', async () => {
        const rnd = random(8);
        const said = [...call(rnd, 10, 1).map((s) => ({ ...s, who: 3 })), ...call(rnd, 30, 3, 640)];
        const r = (await compare(hear(rnd, said, { wrong: 0.1, name: ours }), hear(rnd, said, { wrong: 0.1, name: named, from: 700, shift: -700 })))!;
        expect(r.who['Speaker 4']).toMatchObject({ verdict: 'little', outside: true, theirs: [] });
    });

    /** Two lines a minute apart, word by word the same except for who said them; enough pairs stand around each */
    const exact = (parts: Array<[string, string, number]>): { a: TranscriptLine[]; b: TranscriptLine[] } => {
        const rnd = random(4);
        const words = call(rnd, 12, 1).map((s) => s.word);
        let at = 0;
        const a: TranscriptLine[] = [];
        const b: TranscriptLine[] = [];
        for (const [mine, theirs, n] of parts) {
            const text = words.splice(0, n).join(' ');
            a.push({ at, speaker: mine, text });
            b.push({ at: at + 7, speaker: theirs, text });
            at += 20;
        }
        return { a, b };
    };
    const many = (mine: string, theirs: string, total: number, each = 10): Array<[string, string, number]> => Array.from({ length: Math.ceil(total / each) }, (_, i) => [mine, theirs, Math.min(each, total - i * each)]);
    const rest = many('Speaker 9', 'Zoe Falk', 300, 20);
    const one = async (parts: Array<[string, string, number]>): Promise<string> => { const { a, b } = exact([...rest, ...parts]); return (await compare(a, b))!.who['Speaker 1'].verdict; };
    it('keeps to its limits', async () => {
        expect(await one(many('Speaker 1', 'Anna Berg', 39, 13))).toBe('little');
        expect(await one(many('Speaker 1', 'Anna Berg', 42, 14))).toBe('clear');
        expect(await one(many('Speaker 1', 'Anna Berg', 60, 30))).toBe('little');
        expect(await one(many('Speaker 1', 'Anna Berg', 80, 80))).toBe('clear');
        expect(await one([...many('Speaker 1', 'Anna Berg', 80), ...many('Speaker 1', 'Carl Ek', 20)])).toBe('clear');
        expect(await one([...many('Speaker 1', 'Anna Berg', 79, 12), ...many('Speaker 1', 'Carl Ek', 21, 12)])).toBe('mixed');
        expect(await one([...many('Speaker 1', 'Anna Berg', 50), ...many('Speaker 1', 'Carl Ek', 50)])).toBe('mixed');
        expect(await one([...many('Speaker 1', 'Anna Berg', 60), ...many('Speaker 2', 'Anna Berg', 9, 9)])).toBe('clear');
        expect(await one([...many('Speaker 1', 'Anna Berg', 60), ...many('Speaker 2', 'Anna Berg', 10, 10)])).toBe('shared');
    });
});

describe('several added transcripts', () => {
    it('count together, in any order, and do not vote where they disagree', async () => {
        const { a, b } = twice(6, 0.1);
        const half = b.filter((l) => l.at < 1700);
        const later = b.filter((l) => l.at > 1300).map((l) => (l.speaker === 'Carl Ek' && l.at < 1700 ? { ...l, speaker: 'Someone Else' } : l));
        const x = (await compare(a, half, later))!;
        const y = (await compare(a, later, half))!;
        expect(y.who).toEqual(x.who);
        expect(x.who['Speaker 1']).toMatchObject({ verdict: 'clear', theirs: [named(0)] });
    });
    it('give a missing line once when two pastes overlap', async () => {
        const { a, b } = twice(6, 0.1, { mine: { name: (w) => (w === 0 ? ours(0) : null) } });
        const all = await missingLines((await compare(a, b))!.mine, (await compare(a, b))!.files);
        const parts = (await compare(a, b.filter((l) => l.at < 2000), b.filter((l) => l.at > 1500)))!;
        const two = await missingLines(parts.mine, parts.files);
        const count = (m: typeof all): number => m.groups.flatMap((g) => g.lines).length;
        expect(Math.abs(count(two) - count(all))).toBeLessThanOrEqual(1);
    });
});

describe('what the recording misses', () => {
    it('is every longer turn of the others when only its owner was heard', async () => {
        for (let seed = 1; seed <= 10; seed++) {
            const { a, b } = twice(seed, 0.2, { late: 0, mine: { name: (w) => (w === 0 ? ours(0) : null) } });
            const r = (await compare(a, b))!;
            const m = await missingLines(r.mine, r.files);
            const lines = m.groups.flatMap((g) => g.lines);
            const others = b.filter((l) => l.speaker !== named(0) && l.text.split(' ').length >= 15);
            expect(m.much).toBe(true);
            expect(others.filter((l) => lines.some((x) => x.text === l.text)).length / others.length).toBeGreaterThan(0.95);
            expect(lines.filter((l) => l.speaker === named(0))).toEqual([]);
        }
    });
    it('is nothing when both heard everything, however badly', async () => {
        for (const wrong of [0.1, 0.25, 0.4]) for (let seed = 1; seed <= 10; seed++) {
            const { a, b } = twice(seed, wrong, { late: 0 });
            const r = (await compare(a, b))!;
            expect(await missingLines(r.mine, r.files)).toEqual({ groups: [], much: false });
        }
    });
    it('is told apart as before, during and after', async () => {
        const rnd = random(2);
        const said = call(rnd, 40, 3);
        const r = (await compare(hear(rnd, said, { wrong: 0.1, name: ours, from: 300, to: 1800, shift: -300 }), hear(rnd, said, { wrong: 0.1, name: named })))!;
        const m = await missingLines(r.mine, r.files);
        expect(m.groups.map((g) => g.where)).toEqual(['before', 'after']);
        expect(m.groups[1].lines.every((l) => l.at >= 1480)).toBe(true);
        expect(m.groups[0].lines.length).toBeGreaterThan(5);
    });
    it('is a hole when the added one was copied in part', async () => {
        const { a, b } = twice(7, 0.2);
        const part = b.filter((l) => l.at < 300 || l.at > 2400);
        const r = (await compare(a, part))!;
        const [hole, ...more] = holes(r.mine, r.files[0]);
        expect(more).toEqual([]);
        expect(hole.from).toBeGreaterThan(200);
        expect(hole.to).toBeGreaterThanOrEqual(2400);
        expect(r.who['Speaker 1'].theirs).toEqual([named(0)]);
        expect(holes((await compare(a, b))!.mine, (await compare(a, b))!.files[0])).toEqual([]);
    });
});

describe('names and numbers that differ', () => {
    const seeded = (seed: number, change: (words: string[], n: number) => string[], other: (words: string[], n: number) => string[]): { a: TranscriptLine[]; b: TranscriptLine[] } => {
        const { said } = twice(seed, 0, { minutes: 20 });
        const rnd = random(seed);
        const put = (name: (w: number) => string, with_: (words: string[], n: number) => string[]): TranscriptLine[] =>
            hear(rnd, said, { wrong: 0, name }).map((l, n) => ({ ...l, text: `${with_(l.text.split(' '), n).join(' ')}.` }));
        return { a: put(ours, change), b: put(named, other) };
    };
    const insert = (at: number[], word: string) => (words: string[], n: number): string[] => (at.includes(n) && words.length > 8 ? [...words.slice(0, 4), word, ...words.slice(4)] : words);
    /** Three lines long enough to hold the word */
    const places = (seed: number): number[] => { const { a } = seeded(seed, (w) => w, (w) => w); return a.map((l, n) => [l, n] as const).filter(([l]) => l.text.split(' ').length > 12).slice(3, 6).map(([, n]) => n); };
    const rowsOf = async (a: TranscriptLine[], b: TranscriptLine[]) => { const r = (await compare(a, b))!; return differences(r.mine, r.files); };

    it('lists a misspelt name once, with its places, for the whole meeting', async () => {
        for (const [from, to] of [['talenko', 'Talinko'], ['Selmar', 'Sélma'], ['Marrit', 'Marit']]) {
            const at = places(1);
            const { a, b } = seeded(1, insert(at, from), insert(at, to));
            const rows = await rowsOf(a, b);
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({ kind: 'name', fix: { from, to }, places: 3 });
            expect(rows[0].fix.in).toBeUndefined();
            expect(rows[0].quote).toContain(from);
        }
    });
    it('keeps a name fix to its place when the word is right elsewhere', async () => {
        const at = places(1);
        const { a, b } = seeded(1, insert(at, 'Kent'), (w, n) => insert(at, n === at[0] ? 'Trent' : 'Kent')(w, n));
        expect(await rowsOf(a, b)).toMatchObject([{ fix: { from: 'Kent', to: 'Trent', in: { at: expect.any(Number) as number } }, places: 1 }]);
    });
    it('gives a number with the word beside it, for its place only', async () => {
        const at = places(1);
        const { a, b } = seeded(1, insert(at.slice(0, 1), '50'), insert(at.slice(0, 1), '15'));
        const [row, ...more] = await rowsOf(a, b);
        expect(more).toEqual([]);
        const before = a[at[0]].text.split(' ')[3];
        expect(row).toMatchObject({ kind: 'number', fix: { from: `${before} 50`, to: `${before} 15`, in: { at: a[at[0]].at } } });
    });
    it('finds a number that stands beside a misheard name', async () => {
        const [n] = places(1);
        const { a, b } = seeded(1, insert([n], 'Hopeller they ask 115'), insert([n], 'Hoppela they ask 150'));
        const rows = await rowsOf(a, b);
        expect(rows).toHaveLength(2);
        expect(rows.find((r) => r.kind === 'number')?.fix).toEqual({ from: 'ask 115', to: 'ask 150', in: { at: a[n].at } });
        expect(rows.find((r) => r.kind === 'name')?.fix).toEqual({ from: 'Hopeller', to: 'Hoppela' });
    });
    it('keeps the words around a number whole when there are several spaces', async () => {
        const [n] = places(1);
        const { a, b } = seeded(1, insert([n], '50   000'), insert([n], '15 000'));
        const before = a[n].text.split(' ')[3];
        expect((await rowsOf(a, b))[0].fix).toMatchObject({ from: `${before} 50`, to: `${before} 15` });
        const other = seeded(1, insert([n], '50   001'), insert([n], '15  002'));
        expect((await rowsOf(other.a, other.b))[0].fix).toMatchObject({ from: `${before} 50 001`, to: `${before} 15 002` });
    });
    it('keeps a name fix to its place when another added transcript has the word', async () => {
        const at = places(1);
        const { a, b } = seeded(1, insert(at, 'Kent'), insert(at.slice(0, 1), 'Trent'));
        const { b: second } = seeded(1, insert(at, 'Kent'), insert(at.slice(1), 'Kent'));
        const r = (await compare(a, b, second))!;
        expect((await differences(r.mine, r.files)).map((x) => x.fix)).toEqual([{ from: 'Kent', to: 'Trent', in: { at: a[at[0]].at } }]);
    });
    it('lists nothing for other words, and nothing for the same number written otherwise', async () => {
        const at = places(1);
        const other = seeded(1, insert(at, 'bandage'), insert(at, 'bandwidth'));
        expect(await rowsOf(other.a, other.b)).toEqual([]);
        const same = seeded(1, insert(at, '1,500'), insert(at, '1500'));
        expect(await rowsOf(same.a, same.b)).toEqual([]);
        for (let seed = 1; seed <= 10; seed++) { const { a, b } = twice(seed, 0.3); expect(await rowsOf(a, b)).toEqual([]); }
    });
    it('says which of two lines with one time it means, and nothing when a line has the number twice', async () => {
        const at = places(1);
        const { a, b } = seeded(1, insert(at.slice(0, 1), '50'), insert(at.slice(0, 1), '15'));
        const i = at[0];
        const twin = a.map((l, n) => (n === i - 1 ? { ...l, at: a[i].at } : l));
        expect((await rowsOf(twin, b))[0].fix.in).toEqual({ at: a[i].at, nth: 2 });
        const words = a[i].text.split(' ');
        const double = a.map((l, n) => (n === i ? { ...l, text: `${l.text} ${words[3]} 50` } : l));
        expect(await rowsOf(double, b)).toEqual([]);
    });
    it('does not compare words without an end', async () => {
        const at = places(1);
        const { a, b } = seeded(1, insert(at, 'a'.repeat(200_000)), insert(at, `B${'a'.repeat(200_000)}`));
        expect(await rowsOf(a, b)).toEqual([]);
    });
    it('measures how alike two spellings are', () => {
        expect(likeness('Sélma', 'selma')).toBe(1);
        expect(likeness('abc', 'xyz')).toBe(0);
        expect(likeness('', 'x')).toBe(0);
    });
});

describe('the work', () => {
    it('stops when it is cancelled, and gives the window its turn', async () => {
        const { a, b } = twice(1, 0.1);
        const ctl = new AbortController();
        let clock = 0;
        let rests = 0;
        const pace = pacer(ctl.signal, 20, () => (clock += 30), () => { rests++; if (rests === 5) ctl.abort(); return Promise.resolve(); });
        await expect((async () => matchCall(await spoken(a, pace), await spoken(b, pace), false, pace))()).rejects.toBeInstanceOf(Stopped);
        expect(rests).toBe(5);
    });
    it('stays small for two identical long texts, for one word repeated and for lines that share one time', async () => {
        const rnd = random(1);
        const long = hear(rnd, call(rnd, 600, 4), { wrong: 0, name: ours });
        const t0 = performance.now();
        const r = await compare(long, long);
        const words = r!.mine.words.length;
        expect(words).toBeGreaterThan(MATCH.maxWords * 0.7);
        const same = Array.from({ length: 2000 }, (_, i) => ({ at: i, speaker: 'Speaker 1', text: 'yes yes yes yes yes' }));
        expect(await compare(same, same)).toBeNull();
        const flat = long.slice(0, 2000).map((l) => ({ ...l, at: 0 }));
        await compare(flat, flat);
        // Generous: it guards against work that grows with the square of the text, not against a slow computer.
        expect(performance.now() - t0).toBeLessThan(15_000);
    });
});
