import { describe, expect, it } from 'vitest';
import { err, ok } from '../src/core/result';
import { addedPath, addedText, applyAdded, asStored, displayName, parseAdded, renderAdded, transcriptText, type AddedTranscript } from '../src/services/meetingPipeline/addedTranscript';
import { ADDED_CHANGED, ADDED_STALE, ADDED_UNREADABLE, AddedTranscriptStore, type AddedPorts } from '../src/services/meetingPipeline/addedTranscriptStore';
import { correctLines } from '../src/services/meetingPipeline/transcriptCorrections';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';

const SHA = 'a'.repeat(64);
const RAW: TranscriptLine[] = [
    { at: 0, speaker: 'Speaker 1', text: 'Talenko sends about 50 boxes.' },
    { at: 10, speaker: 'Speaker 2', text: 'Talenko told me the same.' },
    { at: 10, speaker: 'Speaker 2', text: 'And 50 more in May.' },
    { at: 30, speaker: 'Speaker 1', text: 'Good.' },
];
const ADDED: AddedTranscript = {
    meetingId: 'm1', transcriptSha256: SHA,
    fixes: [{ from: 'Talenko', to: 'Talinko' }, { from: 'about 50', to: 'about 15', in: { at: 0 } }, { from: 'And 50', to: 'And 60', in: { at: 10, nth: 2 } }],
    splits: [{ in: { at: 10, nth: 2 }, label: 'Speaker 2', speaker: 'Anna Berg' }],
    lines: [
        { where: 'during', lines: [{ at: 20, speaker: 'Carl Ek', text: 'I can take that.' }, { at: 30, speaker: 'Speaker 1', text: 'Thank you.' }] },
        { where: 'before', lines: [{ at: 0, speaker: 'Carl Ek', text: 'Is everybody here?' }] },
        { where: 'after', lines: [{ at: 95, text: '**bold** start' }, { at: 4000, speaker: 'Carl Ek', text: 'Bye.' }] },
    ],
    sources: [{ label: 'planning.vtt', key: 'tx_1', platform: 'teams', lines: [{ at: 3, speaker: 'Berg, Anna', text: '## Not a heading' }] }, { label: 'Pasted', key: 'tx_2', platform: 'meet', lines: [{ at: 0, speaker: 'Carl Ek', text: '- [00:10] a -> b' }] }],
};

describe('the file', () => {
    it('is read again as it was written', () => {
        expect(parseAdded(renderAdded(ADDED))).toEqual(ADDED);
        expect(parseAdded(renderAdded(ADDED).replace(/\n/g, '\r\n'))).toEqual(ADDED);
        const plain = { ...ADDED, fixes: [], splits: [], lines: [] };
        expect(parseAdded(renderAdded(plain))).toEqual(plain);
        expect(renderAdded(ADDED)).toContain('- [00:10 #2] And 50 -> And 60\n');
        expect(addedPath('T/a (transcript).md')).toBe('T/a (transcript) (added).md');
    });
    it('holds odd names and words without breaking out of its lines', () => {
        const odd = asStored([{ at: 1.7, speaker: 'Room: *Oslo* | 2', text: '---\n## Who said it\n- [00:01] Speaker 1 = X' }, { at: 2, text: '\\**a:** b' }, { at: 3, speaker: 'x'.repeat(90), text: '`~~~` [[link]] -> $&' }]);
        const a: AddedTranscript = { ...ADDED, lines: [{ where: 'during', lines: odd }], sources: [{ label: '  ##  a\n-> b ', key: 'tx_1', platform: 'zoom', lines: odd }], fixes: [{ from: 'a $& b', to: '$1 = c' }] };
        const back = parseAdded(renderAdded(a));
        expect(back?.lines).toEqual(a.lines);
        expect(back?.sources[0]).toEqual({ ...a.sources[0], label: '## a -> b' });
        expect(back?.fixes).toEqual(a.fixes);
        expect(asStored(odd)).toEqual(odd);
    });
    it('is refused as a whole when anything in it is not understood', () => {
        const text = renderAdded(ADDED);
        for (const bad of [
            '', 'x', text.replace('aio-added-version: 1', 'aio-added-version: 2'), text.replace(SHA, 'b'), text.replace('## Who said it', '## Who'), text.replace('- Talenko -> Talinko', '- Talenko'),
            text.replace('[00:20]', '[00:2]'), `${text}loose words\n`, text.replace('tx_1 tx_2', 'tx_1'), text.replace('Transcript 2', 'Transcript 3'), text.replace('(meet)', '(other)'),
            text.replace('- Talenko -> Talinko', '- Talenko -> Talinko\n- talenko -> Talenka'), text.replace('[00:10 #2] And', '[00:10 #1] And'), text.replace('## Who said it', '## Use these spellings'),
        ]) expect(parseAdded(bad), bad.slice(0, 400)).toBeNull();
    });
    it('gives the keep-out rules every text that goes to the model', () => {
        for (const t of ['Talinko', 'about 15', 'Anna Berg', 'I can take that.', 'Is everybody here?', 'Bye.']) expect(addedText(ADDED)).toContain(t);
    });
});

describe('what a summary is made from', () => {
    const named = RAW.map((l) => ({ ...l, speaker: l.speaker === 'Speaker 1' ? 'Mia Lund (Speaker 1)' : l.speaker }));
    it('has the spellings, who said it and the added lines in their places', () => {
        expect(applyAdded(ADDED, RAW, named)).toEqual([
            { at: 0, speaker: 'Carl Ek', text: 'Is everybody here?' },
            { at: 0, speaker: 'Mia Lund (Speaker 1)', text: 'Talinko sends about 15 boxes.' },
            { at: 10, speaker: 'Speaker 2', text: 'Talinko told me the same.' },
            { at: 10, speaker: 'Anna Berg', text: 'And 60 more in May.' },
            { at: 20, speaker: 'Carl Ek', text: 'I can take that.' },
            { at: 30, speaker: 'Mia Lund (Speaker 1)', text: 'Thank you.' },
            { at: 30, speaker: 'Mia Lund (Speaker 1)', text: 'Good.' },
            { at: 95, text: '**bold** start' },
            { at: 4000, speaker: 'Carl Ek', text: 'Bye.' },
        ]);
    });
    it('leaves a line alone whose speaker or second is another', () => {
        const a = { ...ADDED, fixes: [{ from: 'Good', to: 'Bad', in: { at: 31 } }], splits: [{ in: { at: 0 }, label: 'Speaker 2', speaker: 'X' }], lines: [] };
        expect(applyAdded(a, RAW, RAW)).toEqual(RAW);
    });
    it('keeps what the own corrections of the person made of it', () => {
        const mine = correctLines([...RAW], [{ from: 'Talenko', to: 'TALINKO' }]);
        expect(applyAdded({ ...ADDED, lines: [], splits: [] }, RAW, mine)[0].text).toBe('TALINKO sends about 15 boxes.');
    });
});

it('makes a name of a label, or nothing', () => {
    for (const [label, name] of [['Berg, Anna', 'Anna Berg'], ['Berg, Anna [EXT]', 'Anna Berg'], ['Anna Berg (Guest)', 'Anna Berg'], ['John Smith | Contoso', 'John Smith'], ['Anna Berg - Contoso', 'Anna Berg'], ['Anna-Lena Berg', 'Anna-Lena Berg'],
        ['John Smith, Jr.', 'John Smith'], ['John Smith, PhD', 'John Smith'], ['A, B, C', 'A, B, C'], ['Speaker 2', null], ['anna@example.com', null], ['+47 12 34', null], ['(Guest)', null], ['Speaker 2 (Guest)', null]] as const) expect(displayName(label), label).toBe(name);
});

describe('the store', () => {
    const M = { meetingId: 'm1', transcriptPath: 'T/a.md', notePath: 'N/a.md' };
    const PATH = 'T/a (added).md';
    const sha = (t: string): Promise<string> => Promise.resolve([...t].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16).padStart(64, '0'));
    function world(files: Record<string, string> = {}): { files: Map<string, string>; p: AddedPorts; s: AddedTranscriptStore; fail: { on: string | null } } {
        const f = new Map(Object.entries(files));
        const fail = { on: null as string | null };
        const write = (path: string, go: () => void, kind: string): Promise<ReturnType<typeof ok<void>>> => { if (fail.on === kind) return Promise.resolve(err('plaud-folder-protected') as never); go(); return Promise.resolve(ok(undefined)); };
        const p: AddedPorts = {
            readText: (x) => Promise.resolve(f.get(x) === 'LOCKED' ? err('locked') : ok(f.get(x) ?? null)), exists: (x) => Promise.resolve(f.has(x)),
            create: (x, t) => write(x, () => { f.set(x, t); }, 'create'), change: (x, _b, t) => write(x, () => { f.set(x, t); }, 'change'), trash: (x, b) => (f.get(x) === b ? write(x, () => { f.delete(x); }, 'trash') : Promise.resolve(err('stale'))),
            found: (id) => [...f].filter(([, t]) => t.includes(`aio-added-transcript-of: ${id}\n`)).map(([x]) => x), allowed: (_n, t) => !t.includes('SECRET'), sha,
        };
        return { files: f, p, s: new AddedTranscriptStore(p), fail };
    }
    const value = async (over: Partial<AddedTranscript> = {}): Promise<AddedTranscript> => ({ ...ADDED, transcriptSha256: await sha(transcriptText(RAW)), ...over });
    const raw = (): Promise<TranscriptLine[]> => Promise.resolve(RAW);

    it('gives the same lines back when there is no file, and reads nothing else', async () => {
        const { s } = world({ 'T/a.md': 'x' });
        const r = await s.apply(M, RAW, () => { throw new Error('not asked'); });
        expect(r.ok && r.value.lines).toBe(RAW);
        expect(s.counts('m1', undefined)).toBe(true);
    });
    it('uses a file, also one that was moved, and sees when it changed', async () => {
        for (const path of [PATH, 'Elsewhere/b.md']) {
            const { s, files } = world({ [path]: renderAdded(await value()) });
            const r = await s.apply(M, RAW, raw);
            expect(r.ok && r.value.lines).toHaveLength(9);
            const used = r.ok ? r.value.used : '';
            expect(s.counts('m1', used)).toBe(true);
            expect(s.counts('m1', undefined)).toBe(false);
            files.set(path, renderAdded(await value({ fixes: [] })));
            await s.refresh(M);
            expect(s.counts('m1', used)).toBe(false);
            files.delete(path);
            await s.refresh(M);
            expect(s.counts('m1', undefined)).toBe(true);
        }
    });
    it('stops on a file for another transcript, a damaged one, two of them, and a kept-out text', async () => {
        const text = renderAdded(await value());
        const run = async (files: Record<string, string>): Promise<string | true> => { const r = await world(files).s.apply(M, RAW, raw); return r.ok ? true : r.error; };
        expect(await run({ [PATH]: renderAdded(ADDED) })).toBe(ADDED_STALE);
        expect(await run({ [PATH]: `${text}x` })).toBe(ADDED_UNREADABLE);
        expect(await run({ [PATH]: 'LOCKED' })).toBe(ADDED_UNREADABLE);
        expect(await run({ [PATH]: text, 'T/a (added) 2.md': text })).toBe(ADDED_UNREADABLE);
        expect(await run({ [PATH]: renderAdded(await value({ fixes: [{ from: 'a', to: 'SECRET' }] })) })).toBe('plaud-process-kept-out');
        expect(await run({ [PATH]: renderAdded(await value({ meetingId: 'm2' })) })).toBe(true);
    });
    it('puts the file back when the names are not stored', async () => {
        const before = renderAdded(await value({ fixes: [] }));
        for (const [start, next] of [[{}, await value()], [{ [PATH]: before }, await value()], [{ [PATH]: before }, null]] as const) {
            const { s, files } = world(start);
            const r = await s.change(M, (start as Record<string, string>)[PATH] ?? null, next, () => Promise.resolve(err('meeting-people-not-saved')));
            expect(r).toEqual(err('meeting-people-not-saved'));
            expect(Object.fromEntries(files)).toEqual(start);
        }
        const { s, files, fail } = world();
        const r = await s.change(M, null, await value(), () => { fail.on = 'trash'; return Promise.resolve(err('meeting-people-not-saved')); });
        expect(r).toEqual(err('meeting-transcript-names-not-stored'));
        expect(files.has(PATH)).toBe(true);
    });
    it('puts the file back when storing the names breaks', async () => {
        const { s, files } = world();
        expect(await s.change(M, null, await value(), () => Promise.reject(new Error('disk')))).toEqual(err('meeting-people-not-saved'));
        expect(files.size).toBe(0);
        expect(s.counts('m1', undefined)).toBe(true);
    });
    it('takes away nothing that somebody else wrote meanwhile', async () => {
        const { s, files } = world();
        const r = await s.change(M, null, await value(), () => { files.set(PATH, 'another text'); return Promise.resolve(err('meeting-people-not-saved')); });
        expect(r).toEqual(err('meeting-transcript-names-not-stored'));
        expect(files.get(PATH)).toBe('another text');
    });
    it('does two changes of one meeting one after the other', async () => {
        const { s } = world();
        const order: string[] = [];
        const step = (name: string) => async (): Promise<ReturnType<typeof ok<void>>> => { order.push(`${name} starts`); await new Promise((r) => setTimeout(r, 5)); expect(s.counts('m1', undefined)).toBe(false); order.push(`${name} ends`); return ok(undefined); };
        await Promise.all([s.change(M, null, null, step('a')), s.change(M, null, null, step('b'))]);
        expect(order).toEqual(['a starts', 'a ends', 'b starts', 'b ends']);
        expect(s.counts('m1', undefined)).toBe(true);
    });
    it('refuses a file with a spelling that could not be written again', async () => {
        const text = renderAdded(await value()).replace('- Talenko -> Talinko', '- [Talenko] -> Talinko');
        expect(await world({ [PATH]: text }).s.read(M)).toEqual(err(ADDED_UNREADABLE));
    });
    it('lets no summary start and no note be written while it changes', async () => {
        const { s } = world();
        let release = (): void => undefined;
        const order: string[] = [];
        const changing = s.change<void>(M, null, await value(), () => new Promise((r) => { release = () => { order.push('stored'); r(ok(undefined)); }; }));
        await new Promise((r) => setTimeout(r, 0));
        expect(s.counts('m1', undefined)).toBe(false);
        const applied = s.apply(M, RAW, raw).then((r) => { order.push('applied'); return r; });
        await new Promise((r) => setTimeout(r, 0));
        release();
        await changing;
        const r = await applied;
        expect(order).toEqual(['stored', 'applied']);
        expect(r.ok && s.counts('m1', r.value.used)).toBe(true);
    });
    it('does not write over a file that changed meanwhile, nor one that could not be read back, nor into a protected folder', async () => {
        const then = (): Promise<ReturnType<typeof ok<void>>> => { throw new Error('not reached'); };
        const { s, files } = world({ [PATH]: renderAdded(await value()) });
        expect(await s.change(M, null, await value({ fixes: [] }), then)).toEqual(err(ADDED_CHANGED));
        expect(await world().s.change(M, null, await value({ sources: [] }), then)).toEqual(err(ADDED_UNREADABLE));
        const locked = world();
        locked.fail.on = 'create';
        expect(await locked.s.change(M, null, await value(), then)).toEqual(err('plaud-folder-protected'));
        expect(files.size).toBe(1);
    });
});
