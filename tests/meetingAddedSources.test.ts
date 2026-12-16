/** Reading an added transcript: which ways in there are, what each refuses before reading, and the limits. All words are invented. */
import { describe, expect, it, vi } from 'vitest';
import { Document, Packer, Paragraph } from 'docx';
import JSZip from 'jszip';
import { err, ok } from '../src/core/result';
import { ADD_CANCELLED, WORD_LIMITS, checkWordFile, readSource, type SourcePorts } from '../src/services/meetingPipeline/addedSources';
import { MAX_ADDED_CHARS, MAX_SOURCES, maybeSame, namedByPart, nothingAdded, sameWords, toStore, workOut, type CallSource } from '../src/services/meetingPipeline/addedEvidence';
import { transcriptKey } from '../src/services/meetingPipeline/transcriptImport';
import { transcriptText } from '../src/services/meetingPipeline/transcriptSourceText';
import { renderTranscriptFile } from '../src/services/meetingPipeline/transcriptFile';
import { call, hear, named, ours, random } from './helpers/inventedCalls';

const VTT = 'WEBVTT\n\n00:00:03.000 --> 00:00:05.000\n<v Anna Berg>First the budget.</v>\n\n00:00:09.000 --> 00:00:14.000\n<v Carl Ek>Good.</v>\n';
const enc = (t: string): Uint8Array => new TextEncoder().encode(t);
const go = (): AbortSignal => new AbortController().signal;
const SHA = 'b'.repeat(64);
const file = (bytes: Uint8Array, name = 'a.vtt'): never => ok({ name, path: name, bytes }) as never;
const ports = (over: Partial<SourcePorts> = {}): SourcePorts => ({
    fromVault: async () => file(enc(VTT)), fromDisk: async () => file(enc(VTT)), noteInfo: () => null, readText: async () => ok(null),
    allowed: () => true, wordText: (b, f) => transcriptText(b, f), sha256: async () => SHA, pasted: 'Pasted text', ...over,
});

describe('the ways in', () => {
    it('reads pasted text, a vault file and a file on this computer; every cue keeps its time', async () => {
        for (const [pick, label] of [[{ paste: VTT }, 'Pasted text'], [{ vaultPath: 'x/a.vtt' }, 'a.vtt'], [{ diskPath: 'C:/x/a.VTT' }, 'a.vtt']] as const) {
            const r = await readSource(pick, ports(), go());
            expect(r).toEqual(ok({ label, key: transcriptKey(SHA), platform: 'teams', lines: [{ at: 3, speaker: 'Anna Berg', text: 'First the budget.' }, { at: 9, speaker: 'Carl Ek', text: 'Good.' }] }));
        }
    });
    it('reads the transcript of a meeting note only when it says it is of that meeting', async () => {
        const text = renderTranscriptFile('m2', 'op', [{ at: 0, speaker: 'Anna Berg', text: 'Hello.' }]);
        const info = { source: 'zoom', meetingId: 'm2', transcriptPath: 'T/b.md', key: 'tx_9' };
        const p = ports({ noteInfo: () => info, readText: async () => ok(text) });
        expect(await readSource({ notePath: 'N/b.md' }, p, go())).toMatchObject(ok({ label: 'b', key: 'tx_9', platform: 'zoom', ownNote: 'N/b.md', lines: [{ speaker: 'Anna Berg' }] }));
        expect(await readSource({ notePath: 'N/b.md' }, { ...p, noteInfo: () => ({ ...info, meetingId: 'm3' }) }, go())).toEqual(err('meeting-transcript-file-gone'));
        expect(await readSource({ notePath: 'N/b.md' }, ports(), go())).toEqual(err('meeting-transcript-file-gone'));
        const long = renderTranscriptFile('m2', 'op', [{ at: 0, speaker: 'Anna Berg', text: 'x'.repeat(MAX_ADDED_CHARS) }]);
        expect(await readSource({ notePath: 'N/b.md' }, { ...p, readText: async () => ok(long) }, go())).toEqual(err('meeting-transcript-too-large'));
        const readText = vi.fn(async () => ok(text));
        expect(await readSource({ notePath: 'N/b.md' }, { ...p, readText, allowed: (x) => x !== 'T/b.md' }, go())).toEqual(err('plaud-process-kept-out'));
        expect(readText).not.toHaveBeenCalled();
    });
    it('gives each refusal the code that says what to do', async () => {
        const of = (code: string) => readSource({ vaultPath: 'a.vtt' }, ports({ fromVault: async () => err(code) }), go());
        expect(await of('meeting-docs-kept-out')).toEqual(err('plaud-process-kept-out'));
        expect(await of('meeting-docs-too-large')).toEqual(err('meeting-transcript-too-large'));
        expect(await of('anything else')).toEqual(err('meeting-transcript-file-gone'));
        expect(await readSource({ vaultPath: 'a.pdf' }, ports(), go())).toEqual(err('meeting-transcript-unreadable'));
        expect(await readSource({ paste: '  ' }, ports(), go())).toEqual(err('meeting-transcript-empty'));
        expect(await readSource({ paste: 'x'.repeat(MAX_ADDED_CHARS + 1) }, ports(), go())).toEqual(err('meeting-transcript-too-large'));
    });
    it('says nothing when the window was closed meanwhile', async () => {
        const stop = new AbortController();
        const p = ports({ fromVault: async () => { stop.abort(); return file(enc(VTT)); } });
        expect(await readSource({ vaultPath: 'a.vtt' }, p, stop.signal)).toEqual(err(ADD_CANCELLED));
    });
});

describe('a Word file', () => {
    const word = async (): Promise<Uint8Array> => new Uint8Array(await Packer.toArrayBuffer(new Document({ sections: [{ children: ['Anna Berg   0:03', 'First the budget.', 'Carl Ek   0:09', 'Good.'].map((t) => new Paragraph(t)) }] })));
    it('is read when it is a real one', async () => {
        const bytes = await word();
        expect(await readSource({ vaultPath: 'a.docx' }, ports({ fromVault: async () => file(bytes, 'a.docx') }), go())).toMatchObject({ ok: true, value: { lines: [{ speaker: 'Anna Berg' }, { speaker: 'Carl Ek' }] } });
    });
    it('is unpacked within limits before the reader sees it', async () => {
        const bytes = await word();
        expect(await checkWordFile(bytes)).toEqual(ok(undefined));
        expect(await checkWordFile(bytes, undefined, { ...WORD_LIMITS, maxTotalBytes: 500 })).toEqual(err('meeting-transcript-too-large'));
        expect(await checkWordFile(bytes, undefined, { ...WORD_LIMITS, maxXmlBytes: 50 })).toEqual(err('meeting-transcript-too-large'));
        // Every part with text has that limit, not only the main one.
        const padded = await JSZip.loadAsync(bytes);
        padded.file('word/styles.xml', ' '.repeat(300_000));
        expect(await checkWordFile(await padded.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), undefined, { ...WORD_LIMITS, maxXmlBytes: 200_000 })).toEqual(err('meeting-transcript-too-large'));
        const wordText = vi.fn(async () => ok('x'));
        const bad = await readSource({ vaultPath: 'a.docx' }, ports({ wordText, fromVault: async () => file(enc('not a zip'), 'a.docx') }), go());
        expect(bad).toEqual(err('meeting-transcript-unreadable'));
        expect(wordText).not.toHaveBeenCalled();
    });
    it('that is protected says so', async () => {
        const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array<number>(600).fill(0)]);
        expect(await checkWordFile(ole)).toEqual(err('meeting-transcript-protected'));
    });
});

describe('what an added transcript shows', () => {
    const SAID = call(random(1), 20, 3);
    const side = { transcriptSha256: SHA, lines: hear(random(2), SAID, { wrong: 0.1, name: ours }) };
    const part = (key: string, from: number, to: number): CallSource => ({ label: key, key, platform: 'teams', lines: hear(random(3), SAID, { wrong: 0.1, name: named, from, to, shift: -from }) });
    const pace = (): void => undefined;

    it('does not depend on the order in which parts were added', async () => {
        const [a, b] = [part('tx_a', 0, 600), part('tx_b', 600, 1200)];
        const [one, two] = [await workOut(side, [a, b], null, pace), await workOut(side, [b, a], null, pace)];
        if (!one.ok || !two.ok) throw new Error('refused');
        expect({ ...one.value, sources: [] }).toEqual({ ...two.value, sources: [] });
        expect(one.value.speakers.map((s) => [s.label, s.verdict, s.names[0]])).toEqual([0, 1, 2].map((w) => [ours(w), 'clear', named(w)]));
    });
    it('refuses another call and more than it can compare', async () => {
        const other: CallSource = { label: 'x', key: 'tx_x', platform: 'teams', lines: hear(random(4), call(random(5), 20, 3), { wrong: 0.1, name: named }) };
        expect(await workOut(side, [other], null, pace)).toEqual(err('meeting-transcript-not-same-call'));
        expect(await workOut(side, [part('tx_a', 0, 1200), other], null, pace)).toEqual(err('meeting-transcript-not-same-call'));
        expect(await workOut(side, Array.from({ length: MAX_SOURCES + 1 }, (_, i) => part(`tx_${i}`, 0, 600)), null, pace)).toEqual(err('meeting-transcript-too-large'));
    });
    it('keeps what was ticked, and stores nothing when nothing was added', async () => {
        const a = part('tx_a', 0, 1200);
        a.lines.push(...Array.from({ length: 8 }, (_, i) => ({ at: 1300 + i * 10, speaker: 'Anna Berg', text: `goodbye everybody and see you on day ${i}` })));
        const first = await workOut(side, [a], null, pace);
        if (!first.ok) throw new Error(first.error);
        const after = first.value.missing.find((m) => m.where === 'after')!;
        expect(after.on).toBe(false);
        after.on = true;
        const stored = toStore('m1', first.value)!;
        expect(stored.lines.map((g) => g.where)).toEqual(['after']);
        const again = await workOut(side, [a], stored, pace);
        expect(again.ok && again.value.missing.filter((m) => m.on).map((m) => m.where)).toEqual(['after']);
        // With a line among them that was not there when they were ticked, the person is asked again.
        for (const extra of [{ at: 1400, speaker: 'Anna Berg', text: 'and one more thing that nobody saw' }, { ...a.lines[a.lines.length - 1] }, { ...a.lines[a.lines.length - 1], at: 1450, speaker: 'Carl Ek' }]) {
            const more = await workOut(side, [{ ...a, lines: [...a.lines, extra] }], stored, pace);
            expect(more.ok && more.value.missing.find((m) => m.where === 'after')?.on).toBe(false);
        }
        expect(toStore('m1', nothingAdded(SHA))).toBeNull();
    });
    it('knows two spellings for the same words', () => {
        expect(sameWords({ from: 'Orenko', to: 'A' }, { from: 'orenko', to: 'B' })).toBe(true);
        expect(sameWords({ from: '50', to: '15', in: { at: 1 } }, { from: '50', to: '60', in: { at: 2 } })).toBe(false);
    });
});

describe('who is meant by a full name', () => {
    it('is the one person named by a part of it, and nobody when that is not sure', () => {
        expect(namedByPart('Jan Ek', ['Jan', 'Mia'], ['Jan Ek', 'Mia Lund'])).toBe('Jan');
        expect(namedByPart('Jan Ek', ['Jan'], ['Jan Ek', 'Jan Holm'])).toBeUndefined();
        expect(namedByPart('Jan Ek', ['Jan', 'Ek'], ['Jan Ek'])).toBeUndefined();
        expect(namedByPart('Jan Ek', ['Jan Holm', 'Jana'], ['Jan Ek'])).toBeUndefined();
        expect(maybeSame('Marike', 'Marieke Vos')).toBe(true);
        expect(maybeSame('Jenni', 'Jens Berg')).toBe(false);
    });
});
