/** The rules of the people files: combining, answers, keeping and removing people, and the order they are offered in. All names are invented. */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import {
    addPatch, answerPatch, answerState, applyPatch, combinePeople, keptPerson, matchSuggestion, meaning, mergePatch, missingAnswers, orderPeople, removePatch, renamePatch, type CombinedPeople,
    type NewAnswer, type PeoplePatch,
} from '../src/services/meetingPipeline/people/meetingPeople';
import { canonical, decodePeopleFile, emptyPeopleFile, encodePeopleFile, isPeopleFile, peopleFileId, type PeopleFile } from '../src/services/meetingPipeline/people/peopleFile';
import { applyAnswer, needsNames, participantsWith, pickQuotes, speakersKey, speakersOfActions } from '../src/services/meetingPipeline/people/namesForMeeting';

const sha = async (t: string): Promise<string> => createHash('sha256').update(t).digest('hex');
const S = 'f'.repeat(64);
const id = (n: number): string => n.toString(16).padStart(12, '0');
const file = (n: number, over: Partial<PeopleFile> = {}): PeopleFile => ({ ...emptyPeopleFile(id(n)), ...over });
const person = (name: string, n: number, aliases: string[] = []): { name: string; aliases: string[]; n: number } => ({ name, aliases, n });
const answer = (aid: string, over: Partial<NewAnswer> = {}): NewAnswer => ({ id: aid, kind: 'named', recorded: '2026-12-01', speakersSha256: S, present: [], labels: [], ...over });
const names = (c: CombinedPeople): string[] => [...c.people.values()].map((p) => p.name).sort();
/** Everything that can be seen of a combined state, in a fixed form. */
const picture = (c: CombinedPeople): string => canonical([
    [...c.people.values()].sort((a, b) => (a.id < b.id ? -1 : 1)), [...c.live].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, l]) => [k, l.map((a) => [a, meaning(c, a)])]),
    [...c.waiting].sort(([a], [b]) => (a < b ? -1 : 1)), [...c.written].sort(([a], [b]) => (a < b ? -1 : 1)), [...c.removedNames].sort(), c.maxN,
]);

describe('file format', () => {
    it('reads back what it wrote, shows no name in readable form, and has no link, tag, heading or property', async () => {
        const f = file(1, { people: { p1: person('Anna Virtanen', 1, ['Ännä']) }, answers: { m1: { ...answer('a1'), n: 2, replaces: ['x'], present: ['p1'], labels: [{ label: 'Speaker 1', name: 'Anna Virtanen', personId: 'p1' }] } } });
        const text = await encodePeopleFile(f, sha);
        expect(text).not.toMatch(/Anna|Virtanen/);
        expect(text.startsWith('AI Organiser keeps the people you named here.')).toBe(true);
        expect(text).not.toMatch(/^#|^---|\[\[|(^|\s)#\w/m);
        const back = await decodePeopleFile(text, sha);
        expect(back.ok && canonical(back.value)).toBe(canonical(f));
        // git may change line endings: the same data
        const crlf = await decodePeopleFile(text.replace(/\n/g, '\r\n'), sha);
        expect(crlf.ok && canonical(crlf.value)).toBe(canonical(f));
    });

    it('refuses anything that is not exactly one whole file', async () => {
        const text = await encodePeopleFile(file(1, { people: { p1: person('Anna', 1) } }), sha);
        const other = await encodePeopleFile(file(1, { people: { p1: person('Bo', 1) } }), sha);
        const bad = ['', text.slice(0, text.length / 2), text.slice(0, -4), `<<<<<<< HEAD\n${text}=======\n${other}>>>>>>> x\n`, text + other, text.replace('eyJ', 'eyK'), 'hello'];
        for (const b of bad) expect((await decodePeopleFile(b, sha)).ok).toBe(false);
        const huge = { ...file(1), people: { p1: person('x'.repeat(101), 1) } };
        expect((await decodePeopleFile(await encodePeopleFile(huge, sha), sha)).ok).toBe(false);
    });

    it('is recognised by its name, conflict copies of every service included, and nothing else is', () => {
        const base = 'aio-people-0123456789ab';
        const yes = ['.md', ' (Conflicted copy PC 202612151200).md', '-DESKTOP-1.md', ' 2.md', " (Louis's conflicted copy 2026-12-15).md", ' (1).md', '.sync-conflict-20261215-120000-ABCDEFG.md'];
        for (const y of yes) { expect(isPeopleFile(`Any/Folder/${base}${y}`)).toBe(true); expect(peopleFileId(`${base}${y}`)).toBe('0123456789ab'); }
        expect(isPeopleFile(`${base.toUpperCase()}.MD`)).toBe(true);
        for (const n of ['aio-people-0123456789abc.md', 'aio-people-012345.md', 'my aio-people-0123456789ab.md', `${base}.txt`, 'aio-people-0123456789ab/Note.md', 'People.md']) expect(isPeopleFile(n)).toBe(false);
    });
});

describe('who is who', () => {
    it('joins people with the same name, and keeps every other name as an alias', () => {
        const c = combinePeople([file(1, { people: { b: person('Anna  virtanen', 1) } }), file(2, { people: { a: person('Anna Virtanen', 3, ['Anna V']), c: person('Bo', 2) } })]);
        expect([...c.people.values()]).toEqual(expect.arrayContaining([{ id: 'a', name: 'Anna Virtanen', aliases: ['Anna V'] }, { id: 'c', name: 'Bo', aliases: [] }]));
        expect(c.people.size).toBe(2);
        expect(c.finalId('b')).toBe('a');
    });

    it('a merged Alex becomes Sam; another Alex added elsewhere stays Alex', () => {
        const one = file(1, { people: { a1: person('Alex', 1), s: person('Sam', 2) } });
        const merged = applyPatch(one, mergePatch(combinePeople([one]), 'a1', 's')!);
        const c = combinePeople([merged, file(2, { people: { a2: person('Alex', 1) } })]);
        expect(names(c)).toEqual(['Alex', 'Sam']);
        expect(c.finalId('a1')).toBe('s');
        expect(c.people.get('s')?.aliases).toEqual(['Alex']);
        expect(c.finalId('a2')).toBe('a2');
    });

    it('one person merged into two: the later merge counts; circles end at the smallest id', () => {
        const people = { a: person('A', 1), b: person('B', 1), c: person('C', 1) };
        const two = combinePeople([file(1, { people, merged: { a: { into: 'b', n: 4 } } }), file(2, { merged: { a: { into: 'c', n: 4 } } })]);
        expect(two.finalId('a')).toBe('c'); // same n: the higher file id
        const circle = combinePeople([file(1, { people, merged: { a: { into: 'b', n: 4 }, b: { into: 'c', n: 5 }, c: { into: 'a', n: 6 } } })]);
        expect([circle.finalId('a'), circle.finalId('b'), circle.finalId('c')]).toEqual(['a', 'a', 'a']);
        expect(circle.people.size).toBe(1);
    });

    it('removed wins over a later rename, merge or use, and a merge into a removed person is dropped', async () => {
        const start = file(1, { people: { a: person('Anna', 1), b: person('Bo', 1) } });
        const gone = applyPatch(start, (await removePatch(combinePeople([start]), 'b', sha))!);
        expect(gone.people.b).toBeUndefined();
        expect(JSON.stringify(gone.removed)).not.toContain('Bo');
        const offline = file(2, { people: { b: person('Bobby', 9) }, merged: { a: { into: 'b', n: 8 } } });
        const c = combinePeople([gone, offline]);
        expect(names(c)).toEqual(['Anna']);
        expect(c.finalId('b')).toBeNull();
        expect(c.finalId('a')).toBe('a');
        expect(c.removedNames.has(await sha('bo'))).toBe(true);
        // Added again on purpose: a new person
        const again = combinePeople([applyPatch(gone, addPatch(c, 'b2', 'Bo')), offline]);
        expect(names(again)).toEqual(['Anna', 'Bo']);
    });

    it('removing takes every id the person has; renaming keeps two same-name ids together', async () => {
        const f1 = file(1, { people: { a: person('Anna', 1) } });
        const f2 = file(2, { people: { z: person('anna', 1) } });
        const c = combinePeople([f1, f2]);
        const renamed = combinePeople([applyPatch(f1, renamePatch(c, 'a', 'Anna Berg')!), f2]);
        expect(names(renamed)).toEqual(['Anna Berg']);
        expect(renamed.finalId('z')).toBe('a');
        const removed = combinePeople([applyPatch(f1, (await removePatch(c, 'a', sha))!), f2]);
        expect(removed.people.size).toBe(0);
    });

    it('a heard name is matched by name, by alias, and by first name only when one person has it', () => {
        const c = combinePeople([file(1, { people: { a: person('Anna Berg', 1, ['Ann']), b: person('Bo Dahl', 1), c: person('Bo Ek', 1) } })]);
        expect(matchSuggestion(c, 'anna  berg')?.id).toBe('a');
        expect(matchSuggestion(c, 'Ann')?.id).toBe('a');
        expect(matchSuggestion(c, 'Anna')?.id).toBe('a');
        expect(matchSuggestion(c, 'Bo')).toBeUndefined();
        expect(matchSuggestion(c, 'Anna Holm')).toBeUndefined();
        expect(keptPerson(c, 'Anna')).toBeUndefined();
    });
});

describe('answers', () => {
    const give = (files: PeopleFile[], at: number, m: string, a: NewAnswer): PeopleFile[] => files.map((f, i) => (i === at ? applyPatch(f, answerPatch(combinePeople(files), m, a)) : f));

    it('a later answer replaces the ones it knew; two that did not know each other are two', () => {
        let files = [file(1, { people: { a: person('Anna', 1), b: person('Bo', 1) } }), file(2)];
        files = give(files, 0, 'm', answer('a1', { present: ['a'] }));
        files = give(files, 1, 'm', answer('a2', { present: ['b'] }));
        expect(answerState(combinePeople(files), 'm', S)).toMatchObject({ state: 'one', ids: ['a2'] });
        // Given on computer 1 without having seen a2
        const apart = [applyPatch(files[0], answerPatch(combinePeople([files[0]]), 'm', answer('a3', { present: ['a'] }))), files[1]];
        const two = answerState(combinePeople(apart), 'm', S);
        expect(two.state === 'two' && two.answers.map((x) => x.id).sort()).toEqual(['a2', 'a3']);
        const settled = give(apart, 0, 'm', answer('a4', { present: ['a'] }));
        expect(answerState(combinePeople(settled), 'm', S)).toMatchObject({ state: 'one', ids: ['a4'] });
    });

    it('the same answer given twice is one, also with two ids of one person', () => {
        const files = [file(1, { people: { a: person('Anna', 1) }, answers: { m: { ...answer('x', { present: ['a'], labels: [{ label: 'Speaker 1', name: 'Anna', personId: 'a' }] }), n: 3, replaces: [] } } }),
            file(2, { people: { z: person('ANNA', 1) }, answers: { m: { ...answer('y', { present: ['z'], labels: [{ label: 'Speaker 1', name: 'ANNA', personId: 'z' }] }), n: 3, replaces: [] } } })];
        expect(answerState(combinePeople(files), 'm', S)).toMatchObject({ state: 'one', ids: ['x', 'y'] });
    });

    it('fits only the speakers it was given for, and a plan gives way to an answer', () => {
        const files = [file(1, { answers: { m: { ...answer('x'), n: 1, replaces: [] }, p: { ...answer('q', { kind: 'planned' }), n: 1, replaces: [] } } }), file(2, { answers: { p: { ...answer('r'), n: 1, replaces: [] } } })];
        const c = combinePeople(files);
        expect(answerState(c, 'm', 'e'.repeat(64)).state).toBe('none');
        expect(answerState(c, 'p', S)).toMatchObject({ state: 'one', ids: ['r'] });
        expect(answerState(combinePeople([files[0]]), 'p', S).state).toBe('none');
    });

    it('an answer seen before and unreadable now is missing until it is back or replaced', () => {
        const waiting = { m: { n: 1, ask: 'w', recorded: '2026-12-01', speakersSha256: S, known: ['x', 'y'] } };
        const one = file(1, { waiting, answers: { m: { ...answer('x'), n: 2, replaces: [] } } });
        expect(missingAnswers(combinePeople([one]), 'm')).toEqual(['y']);
        const settled = applyPatch(one, answerPatch(combinePeople([one]), 'm', answer('z')));
        expect(missingAnswers(combinePeople([settled]), 'm')).toEqual([]);
        // ... and when the unreadable file returns, its answer is already replaced
        expect(answerState(combinePeople([settled, file(2, { answers: { m: { ...answer('y'), n: 2, replaces: [] } } })]), 'm', S)).toMatchObject({ state: 'one', ids: ['z'] });
    });

    it('keeps the newest 50 replaced ids', () => {
        let f = file(1);
        for (let i = 0; i < 70; i++) f = applyPatch(f, answerPatch(combinePeople([f]), 'm', answer(`a${i}`)));
        expect(f.answers.m.replaces).toHaveLength(50);
        expect(f.answers.m.replaces[49]).toBe('a68');
    });
});

describe('combining is the same on every computer', () => {
    /** A small seeded generator, so a failure can be repeated. */
    const rng = (seed: number) => () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };

    it('whatever the order, the delay, repeated delivery, old conflict copies, or two computers sharing an id', async () => {
        for (let seed = 1; seed <= 60; seed++) {
            const rnd = rng(seed * 7919);
            const pick = <T,>(l: readonly T[]): T => l[Math.floor(rnd() * l.length)];
            const fileIds = seed % 3 === 0 ? [id(1), id(1), id(3)] : [id(1), id(2), id(3)];
            // What each computer has of every file; computer i writes file i.
            const own: PeopleFile[] = fileIds.map((f) => emptyPeopleFile(f));
            const seen: PeopleFile[][] = [[], [], []];
            const copies: PeopleFile[] = [];
            const removed = new Set<string>();
            let uid = 0;
            for (let step = 0; step < 60; step++) {
                const i = Math.floor(rnd() * 3);
                const c = combinePeople([own[i], ...seen[i]]);
                const ids = [...c.people.keys()].sort();
                const m = `m${Math.floor(rnd() * 4)}`;
                const what = rnd();
                let patch: PeoplePatch | null = null;
                if (what < 0.25 || ids.length === 0) patch = addPatch(c, `p${uid++}`, pick(['Anna', 'Bo', 'Cem', 'Dora', 'Eli', 'Fay']));
                else if (what < 0.35) patch = renamePatch(c, pick(ids), pick(['Anna', 'Gil', 'Hana']));
                else if (what < 0.45) patch = mergePatch(c, pick(ids), pick(ids));
                else if (what < 0.5) { patch = await removePatch(c, pick(ids), sha); for (const r of Object.keys(patch?.removed ?? {})) removed.add(r); }
                else if (what < 0.75) patch = answerPatch(c, m, answer(`a${uid++}`, { kind: pick(['named', 'labels', 'planned'] as const), present: [pick(ids)], labels: [{ label: 'Speaker 1', name: 'X', personId: pick(ids) }] }));
                else if (what < 0.85) patch = { waiting: { [m]: rnd() < 0.3 ? { n: c.maxN + 1, closed: true } : { n: c.maxN + 1, ask: `w${uid++}`, recorded: '2026-12-01', speakersSha256: S, known: [] } } };
                else if (what < 0.95) patch = { written: { [m]: { n: c.maxN + 1, writeId: `w${uid++}`, answers: [], speakersOf: { abc123: ['Speaker 1'] } } } };
                else copies.push(structuredClone(own[i]));
                if (patch) own[i] = applyPatch(own[i], patch);
                // Some files arrive somewhere, late and in any order.
                if (rnd() < 0.4) { const from = Math.floor(rnd() * 3); const to = Math.floor(rnd() * 3); if (from !== to) seen[to] = [...seen[to].filter(() => rnd() < 0.8), structuredClone(own[from])]; }
            }
            const all = [...own, ...copies];
            const want = picture(combinePeople(all));
            for (let k = 0; k < 6; k++) {
                const shuffled = [...all, ...all.filter(() => rnd() < 0.5)].map((f) => ({ f, r: rnd() })).sort((a, b) => a.r - b.r).map((x) => structuredClone(x.f));
                expect(picture(combinePeople(shuffled)), `seed ${seed}`).toBe(want);
            }
            const c = combinePeople(all);
            for (const r of removed) expect(c.people.has(r), `seed ${seed}`).toBe(false);
            // Nobody who was added and not removed is missing: the id leads to a person.
            for (const f of all) for (const p of Object.keys(f.people)) if (!removed.has(p)) expect(c.people.has(c.finalId(p) ?? ''), `seed ${seed} ${p}`).toBe(true);
            // Waiting and written are whole entries of one file, with the highest number there is.
            for (const [m, w] of c.written) { const list = all.map((f) => f.written[m]).filter(Boolean); expect(list.some((x) => canonical(x) === canonical(w))).toBe(true); expect(w.n).toBe(Math.max(...list.map((x) => x.n))); }
            for (const [m, w] of c.waiting) { const list = all.map((f) => f.waiting[m]).filter(Boolean); expect(list.some((x) => canonical(x) === canonical(w))).toBe(true); expect(w.n).toBe(Math.max(...list.map((x) => x.n))); }
        }
    });

    it('two versions of one file with the same numbers give one result in either order', () => {
        const a = file(1, { people: { p: person('Anna', 5) }, merged: { q: { into: 'p', n: 5 } }, answers: { m: { ...answer('x'), n: 5, replaces: [] } }, waiting: { m: { n: 5, closed: true } }, written: { m: { n: 5, writeId: 'w1', answers: [], speakersOf: {} } } });
        const b = file(1, { people: { p: person('Anja', 5), q: person('Quin', 1), r: person('Rut', 1) }, merged: { q: { into: 'r', n: 5 } }, answers: { m: { ...answer('x', { present: ['p'] }), n: 5, replaces: [] } }, waiting: { m: { n: 5, ask: 'z', recorded: '2026-12-01', speakersSha256: S, known: [] } }, written: { m: { n: 5, writeId: 'w2', answers: [], speakersOf: {} } } });
        expect(picture(combinePeople([a, b]))).toBe(picture(combinePeople([b, a])));
    });
});

describe('the order people are offered in', () => {
    const day = (n: number): string => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
    const history = (list: Array<{ day: number; who: string[]; m?: string }>): CombinedPeople => combinePeople([file(1, {
        people: Object.fromEntries([...new Set(list.flatMap((x) => x.who))].map((w) => [w.toLowerCase(), person(w, 1)])),
        answers: Object.fromEntries(list.map((x, i) => [x.m ?? `m${i}`, { ...answer(`a${i}`, { recorded: day(x.day), present: x.who.map((w) => w.toLowerCase()) }), n: i + 1, replaces: [] }])),
    })]);

    it('a new weekly colleague passes one who left after 40 weekly meetings after 12 of their own', () => {
        const left = Array.from({ length: 40 }, (_, i) => ({ day: i * 7, who: ['Old'] }));
        let passed = 0;
        for (let k = 1; k <= 40 && passed === 0; k++) {
            const list = [...left, ...Array.from({ length: k }, (_, i) => ({ day: 40 * 7 + i * 7, who: ['Young'] }))];
            if (orderPeople(history(list), () => undefined, null, day(40 * 7 + (k - 1) * 7))[0] === 'young') passed = k;
        }
        expect(passed).toBe(12);
    });

    it('puts the regulars of the chosen folder first, follows a moved note, and counts a future date as today', () => {
        const c = history([{ day: 0, who: ['Ann'], m: 'series' }, { day: 1, who: ['Bo'] }, { day: 2, who: ['Bo'] }, { day: 3, who: ['Cem'] }]);
        const where = new Map([['series', 'A'], ['m3', 'B']]);
        expect(orderPeople(c, (m) => where.get(m), null, day(3))[0]).toBe('bo');
        expect(orderPeople(c, (m) => where.get(m), 'A', day(3))).toEqual(['ann', 'bo', 'cem']);
        where.set('series', 'C');
        expect(orderPeople(c, (m) => where.get(m), 'A', day(3))[0]).toBe('bo');
        const future = history([{ day: 90, who: ['Ann'] }, { day: 3, who: ['Bo'] }, { day: 2, who: ['Bo'] }]);
        expect(orderPeople(future, () => undefined, null, day(3))[0]).toBe('bo');
    });

    it('is not changed by answering the same meeting again, counts a merged pair once, and drops when removed from a meeting', () => {
        const base = file(1, { people: { a: person('Ann', 1), b: person('Bo', 1), c: person('Cem', 1) } });
        const say = (f: PeopleFile, m: string, aid: string, present: string[]): PeopleFile => applyPatch(f, answerPatch(combinePeople([f]), m, answer(aid, { present })));
        let f = say(say(say(base, 'm1', 'x1', ['a', 'c']), 'm2', 'x2', ['a', 'c']), 'm3', 'x3', ['b', 'c']);
        const order = (g: PeopleFile): string[] => orderPeople(combinePeople([g]), () => undefined, null, '2026-12-01');
        expect(order(f)).toEqual(['c', 'a', 'b']);
        for (const n of ['y1', 'y2', 'y3']) f = say(f, 'm3', n, ['b', 'c']);
        expect(order(f)).toEqual(['c', 'a', 'b']);
        // Ann and Cem are one: three meetings, not five
        const merged = applyPatch(f, mergePatch(combinePeople([f]), 'a', 'c')!);
        expect(order(merged)).toEqual(['c', 'b']);
        // Skipped and suggested meetings count for nobody
        expect(order(applyPatch(base, answerPatch(combinePeople([base]), 'm', answer('s', { kind: 'suggested', present: ['b'] }))))).toEqual(['a', 'b', 'c']);
        // Taken out of both meetings: lower
        expect(order(say(say(f, 'm1', 'z1', ['c']), 'm2', 'z2', ['c']))).toEqual(['c', 'b', 'a']);
        // A meeting with two different answers does not count until one is chosen
        const apart = [f, file(2, { answers: { m3: { ...answer('q', { present: ['a'] }), n: 99, replaces: [] } } })];
        const settled = [f, applyPatch(apart[1], answerPatch(combinePeople(apart), 'm3', answer('q2', { present: ['b', 'c'] })))];
        expect(orderPeople(combinePeople(apart), () => undefined, null, '2026-12-01')).toEqual(['a', 'c', 'b']);
        expect(orderPeople(combinePeople(settled), () => undefined, null, '2026-12-01')).toEqual(['c', 'a', 'b']);
    });

    it('has one importer, so the number cannot reach a screen, a prompt or a log', () => {
        const root = resolve(__dirname, '../src');
        const files: string[] = [];
        const walk = (d: string): void => { for (const f of readdirSync(d)) { const p = `${d}/${f}`; if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p); } };
        walk(root);
        const users = files.filter((f) => /\borderPeople\b/.test(readFileSync(f, 'utf8'))).map((f) => f.split('/').pop()).sort();
        expect(users).toEqual(['meetingNamesService.ts', 'meetingPeople.ts']);
    });
});

describe('one meeting', () => {
    const lines = [{ at: 0, speaker: 'Speaker 1', text: 'Hi.' }, { at: 5, speaker: 'Speaker 2', text: 'We should start with the budget now.' }, { at: 70, speaker: 'Speaker 1', text: 'Fine.' }, { at: 200, speaker: 'Speaker 2', text: 'And the workshop needs a room for twenty people in March.' }];

    it('waits when a meeting has no labels or a Speaker N, never for a voice note or when everybody has a name', () => {
        expect(needsNames('meeting', lines)).toBe(true);
        expect(needsNames('voice', lines)).toBe(false);
        expect(needsNames('meeting', [{ at: 0, text: 'x' }])).toBe(true);
        expect(needsNames('meeting', [{ at: 0, speaker: 'Maria Lind', text: 'x' }])).toBe(false);
        expect(needsNames('meeting', [{ at: 0, speaker: 'Maria Lind', text: 'x' }, { at: 1, speaker: 'Speaker 2', text: 'y' }])).toBe(true);
    });

    it('the labels belong to the speakers, not to the words', () => {
        expect(speakersKey(lines.map((l) => ({ ...l, text: `${l.text} typo` })))).toBe(speakersKey(lines));
        expect(speakersKey(lines.map((l, i) => (i === 1 ? { ...l, speaker: 'Speaker 3' } : l)))).not.toBe(speakersKey(lines));
    });

    it('names the confirmed labels, leaves the empty one, and lists who was silent', () => {
        const c = combinePeople([file(1, { people: { a: person('Anna Berg', 2), b: person('Bo', 1) } })]);
        const got = applyAnswer(c, { ...answer('x', { present: ['a', 'b'], labels: [{ label: 'Speaker 2', name: 'Anna', personId: 'a' }] }), n: 1, replaces: [] }, ['x'], lines);
        expect(got.lines.map((l) => l.speaker)).toEqual(['Speaker 1', 'Anna Berg (Speaker 2)', 'Speaker 1', 'Anna Berg (Speaker 2)']);
        expect(got.labels).toEqual([{ label: 'Speaker 1', name: 'Speaker 1' }, { label: 'Speaker 2', name: 'Anna Berg' }]);
        expect(participantsWith(got.lines, got.present)).toBe('Anna Berg\nBo');
        // A removed person keeps the name stored with the label
        const removed = combinePeople([file(1, { removed: { a: { n: 3, names: [] } } })]);
        expect(applyAnswer(removed, { ...answer('x', { present: ['a'], labels: [{ label: 'Speaker 2', name: 'Anna', personId: 'a' }] }), n: 1, replaces: [] }, ['x'], lines)).toMatchObject({ present: [], labels: [{}, { name: 'Anna' }] });
    });

    it('knows which speaker each action came from', () => {
        const labels = [{ label: 'Speaker 1', name: 'Anna' }, { label: 'Speaker 2', name: 'Anna' }, { label: 'Speaker 3', name: 'Speaker 3' }, { label: 'Speaker 4', name: 'Bo' }];
        const act = (owner: string): { text: string; owner: string } => ({ text: 't', owner });
        expect(speakersOfActions([act('Anna (Speaker 2)'), act('Anna'), act('Speaker 3'), act('bo'), act('Carla'), act('')], labels)).toEqual([['Speaker 2'], ['Speaker 1', 'Speaker 2'], ['Speaker 3'], ['Speaker 4'], [], []]);
    });

    it('quotes: the first real line, then the longest one more than a minute away, at most 200 characters', () => {
        expect(pickQuotes(lines, 'Speaker 2')).toEqual([{ at: 5, text: lines[1].text }, { at: 200, text: lines[3].text }]);
        expect(pickQuotes(lines, 'Speaker 1').map((q) => q.text)).toEqual(['Fine.', 'Hi.']);
        const long = pickQuotes([{ at: 0, speaker: 'A', text: 'word '.repeat(4000) }], 'A');
        expect(long).toHaveLength(1);
        expect(long[0].text.length).toBeLessThanOrEqual(200);
        expect(long[0].text.endsWith('word…')).toBe(true);
        expect(pickQuotes(lines, 'nobody')).toEqual([]);
    });
});
