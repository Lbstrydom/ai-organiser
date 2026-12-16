import { describe, expect, it } from 'vitest';
import { combineLinks, linkPrompt, parseLinkAnswer, passagesOf, planRequests, type Link, type Passage } from '../src/services/meetingPipeline/meetingDocs/documentLinks';
import type { ReadDocument } from '../src/services/meetingPipeline/meetingDocs/documentTypes';

const doc = (places: number, over: Partial<ReadDocument> = {}, text = (n: number) => `Topic number ${n} with cost ${n * 10}`): ReadDocument => ({
    kind: 'pptx', hasNotes: false, pictures: [],
    counts: { total: places, empty: 0, hidden: 0, shortened: 0, charts: 0, diagrams: 0, unread: 0 },
    places: Array.from({ length: places }, (_, i) => ({ n: i + 1, title: `Title ${i + 1}`, parts: [{ kind: 'text', text: `Title ${i + 1}`, isTitle: true }, { kind: 'text', text: text(i + 1) }] })),
    ...over,
});
const talk = (chars: number, word = 'we should decide on the second option today'): Passage[] =>
    passagesOf(Array.from({ length: Math.ceil(chars / word.length) }, (_, i) => ({ at: i, text: word })));
const plan = (passages: Passage[], files: ReadDocument[], providerChars = 1e6, picturesPerRequest = 3) => {
    const r = planRequests({ passages, files, providerChars, picturesPerRequest });
    if (!r.ok) throw new Error(`${r.error} file ${r.file}`);
    return r.value;
};

describe('passages', () => {
    it('numbers lines and cuts long ones, without speaker names', () => {
        const p = passagesOf([{ at: 3, speaker: 'Someone', text: `${'word '.repeat(70)}end. ${'more '.repeat(40)}` }, { at: 9, text: 'short' }]);
        expect(p.map((x) => x.id)).toEqual(['T1', 'T2', 'T3']);
        expect(p.every((x) => x.text.length <= 300 && !x.text.includes('Someone'))).toBe(true);
    });
});

describe('planning', () => {
    it('keeps every request within its limit and sends every passage once per file', () => {
        const passages = talk(250_000);
        const files = [doc(300), doc(20)];
        for (const limit of [60_000, 12_000]) {
            const got = planRequests({ passages, files, providerChars: limit, picturesPerRequest: 3 });
            if (!got.ok) { expect(limit).toBe(12_000); expect(got.error).toBe('meeting-docs-too-much'); continue; }
            for (const r of got.value.requests) expect(linkPrompt(r, files[r.file], new Map()).length).toBeLessThanOrEqual(limit);
            for (const f of [0, 1]) expect(got.value.requests.filter((r) => r.file === f).flatMap((r) => r.passages.map((p) => p.id))).toEqual(passages.map((p) => p.id));
            expect(got.value.total).toBe(got.value.requests.length);
        }
    });

    it('is the same before and after pictures are read, escaped text included', () => {
        const file = doc(40, { pictures: [{ id: 'P1', place: 1, ext: 'png', bytes: new Uint8Array() }] });
        file.places[0].parts.push({ kind: 'picture', text: '', picture: 'P1' });
        const got = plan(talk(20_000), [file], 30_000);
        const long = new Map([['P1', { text: '<'.repeat(1500), shortened: false }]]);
        for (const r of got.requests) expect(linkPrompt(r, file, long).length).toBeLessThanOrEqual(30_000);
        expect(got.pictureRequests).toBe(1);
    });

    it('chooses the places that share words with the talk, and spreads evenly when none do', () => {
        const big = doc(180, {}, (n) => `${n === 97 ? 'zebra migration budget ' : ''}${'filler '.repeat(100)}`);
        const near = plan(talk(3_000, 'the zebra migration budget is what we decide'), [big], 20_000);
        expect(near.requests[0].places).toContain(96);
        const far = plan(talk(3_000, 'aivan muuta puhetta suomeksi tanaan'), [doc(180, {}, () => 'english '.repeat(80))], 20_000);
        const places = far.requests[0].places;
        expect(places.length).toBeGreaterThan(5);
        expect(places[places.length - 1]).toBeGreaterThan(150);
        expect(far.compared[0]).toBe(new Set(far.requests.flatMap((r) => r.places)).size);
        expect(plan(talk(3_000), [big], 20_000)).toEqual(plan(talk(3_000), [big], 20_000));
    });

    it('refuses the whole run above the caps and names the file', () => {
        const got = planRequests({ passages: talk(450_000), files: [doc(5), doc(5), doc(5), doc(5), doc(5)], providerChars: 60_000, picturesPerRequest: 3 });
        expect(got).toMatchObject({ ok: false, error: 'meeting-docs-too-much' });
        expect(planRequests({ passages: talk(100), files: [doc(2)], providerChars: 8_000, picturesPerRequest: 3 }).ok).toBe(false);
    });
});

describe('answers', () => {
    const passages = passagesOf([{ at: 760, text: "Let's take the second option then." }, { at: 800, text: 'Yes.' }]);
    const file = doc(3);
    const request = { file: 0, passages, places: [0, 1] };
    const ask = (links: unknown): Link[] => {
        const r = parseLinkAnswer(JSON.stringify({ links, note: 'ignored' }), request, file, new Map());
        if (!r.ok) throw new Error(r.error);
        return r.value;
    };

    it('keeps only numbers that were sent, of one place, and more than a title', () => {
        expect(ask([{ t: 'T1', d: ['D2.2'], quote: 'invented words' }])).toEqual([{ file: 0, passage: passages[0], place: 1, parts: [1] }]);
        for (const bad of [{ t: 'T9', d: ['D1.2'] }, { t: 'T2', d: ['D1.2'] }, { t: 'T1', d: ['D3.2'] }, { t: 'T1', d: ['D1.2', 'D2.2'] }, { t: 'T1', d: ['D1.1'] },
            { t: 'T1', d: [] }, { t: 'T1', d: ['D1.1', 'D1.2', 'D1.3', 'D1.4'] }, { t: 'T1', d: 'D1.2' }, null]) {
            expect(ask([bad])).toEqual([]);
        }
        expect(parseLinkAnswer('Sure! Here they are.', request, file, new Map()).ok).toBe(false);
    });

    it('takes at most eight per file in turn, one place twice, shown by time', () => {
        const link = (at: number, place: number): Link => ({ file: 0, passage: { id: `T${at}`, at, text: 'x' }, place, parts: [0] });
        const got = combineLinks([[link(50, 1), link(10, 1), link(20, 1), link(30, 2)], Array.from({ length: 12 }, (_, i) => link(100 + i, 10 + i))]);
        expect(got).toHaveLength(8);
        expect(got.filter((l) => l.place === 1)).toHaveLength(2);
        expect(got.map((l) => l.passage.at)).toEqual([...got.map((l) => l.passage.at)].sort((a, b) => a - b));
    });
});
