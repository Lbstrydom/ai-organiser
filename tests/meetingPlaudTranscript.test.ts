/**
 * The meeting pipeline reuses the transcript Plaud already made: no audio is read and no speech provider is asked. Off, or without a
 * usable Plaud transcript, the recording is transcribed exactly as before.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { err, ok, type Result } from '../src/core/result';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { parseTranscript } from '../src/services/plaudImport/plaudParse';
import { spokenTasks } from '../src/services/captureInbox/spokenTasks';
import { coversRecording, plaudTranscriptLines, plaudTranscriptSource } from '../src/services/meetingPipeline/plaudTranscript';
import { transcribeRecording, type TranscribePorts } from '../src/services/meetingPipeline/transcribeRecording';
import { parseTranscriptFile, renderTranscriptFile, type TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { nameSpeakersInLines } from '../src/services/meetingPipeline/speakerLabels';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { inboxKey } from '../src/services/meetingPipeline/inboxRecording';
import { transcriptKey } from '../src/services/meetingPipeline/transcriptImport';
import type { JournalEntry } from '../src/services/meetingPipeline/processingJournal';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const entry = (over: Partial<JournalEntry> = {}): JournalEntry => ({
    plaudId: 'f_s_aaaaaaaa', meetingId: ID, kind: 'meeting', kindSource: 'guessed', notePath: 'Inbox/m.md', audioPath: 'a.mp3', audioSha256: 'audio',
    stage: 'queued', attempts: 0, at: '2026-01-01T00:00:00.000Z', ...over,
});
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const PLAUD: TranscriptLine[] = [{ at: 1, speaker: 'Louis', text: 'Monday then.' }, { at: 13, speaker: 'Speaker 2', text: 'Fine.' }];

interface World { p: TranscribePorts; calls: string[]; saved: JournalEntry[]; files: Map<string, string>; failSaveAt: number }
function world(over: Partial<TranscribePorts> = {}): World {
    const w: World = { calls: [], saved: [], files: new Map(), failSaveAt: 0, p: undefined as never };
    const call = <T>(name: string, value: T): Promise<T> => { w.calls.push(name); return Promise.resolve(value); };
    w.p = {
        notePathAllowed: () => { w.calls.push('guard'); return true; },
        readAudio: () => call('readAudio', ok(new Uint8Array([1]))),
        sha256: (b) => Promise.resolve(b.byteLength === 1 ? 'audio' : sha(b)),
        hasDiarizer: () => call('hasDiarizer', true),
        canChunk: () => true,
        transcribe: () => call('transcribe', ok({ lines: [{ at: 0, speaker: 'Speaker 1', text: 'heard' }] })),
        egressAllowed: () => call('egress', ok(undefined)),
        uuid: () => 'op1',
        transcriptPath: () => call('path', ok('T/m (transcript).md')),
        createTranscript: (path, text) => { if (w.files.has(path)) return call('create', err('plaud-process-note-changed')); w.files.set(path, text); return call('create', ok(undefined)); },
        readTranscript: (path) => Promise.resolve(ok(w.files.get(path) ?? null)),
        saveEntry: (e): Promise<Result<void>> => {
            w.saved.push(e);
            return call(`save:${e.stage}`, w.saved.length === w.failSaveAt ? err('plaud-process-journal-corrupt') : ok(undefined));
        },
        now: () => new Date('2026-01-01T00:00:00.000Z'),
        ...over,
    };
    return w;
}
const run = (w: World, e = entry(), signal = new AbortController().signal) => transcribeRecording(e, w.p, signal);

describe('reading Plaud segments', () => {
    it('keeps the names set in Plaud and its generic labels, with the start time', () => {
        expect(plaudTranscriptLines(['[00:01 - 00:13] Louis: Yeah, Monday: really.', '[00:13 - 00:16] Speaker 2: No.', '[100:05 - 100:09] Jan van der Berg: Bye.'])).toEqual([
            { at: 1, speaker: 'Louis', text: 'Yeah, Monday: really.' },
            { at: 13, speaker: 'Speaker 2', text: 'No.' },
            { at: 6005, speaker: 'Jan van der Berg', text: 'Bye.' },
        ]);
    });
    it('keeps a lower-case name that is used more than once, and leaves one-off speech as text', () => {
        const out = plaudTranscriptLines(['[00:01 - 00:02] louis: one', '[00:03 - 00:04] louis: two', '[00:05 - 00:06] so the plan is: wait']);
        expect(out).toEqual([{ at: 1, speaker: 'louis', text: 'one' }, { at: 3, speaker: 'louis', text: 'two' }, { at: 5, text: 'so the plan is: wait' }]);
    });
    it('reads a transcript without speakers as plain text', () => {
        expect(plaudTranscriptLines(['[00:01 - 00:02] hello', '[00:03 - 00:04] Reminder: call Bob', '[00:05 - 00:06] at 10:30 then'])).toEqual([
            { at: 1, text: 'hello' }, { at: 3, text: 'Reminder: call Bob' }, { at: 5, text: 'at 10:30 then' },
        ]);
        expect(plaudTranscriptLines(['[00:01 - 00:02] Note: buy milk'])).toEqual([{ at: 1, text: 'Note: buy milk' }]);
        expect(plaudTranscriptLines(['[00:01 - 00:02] Reminder: milk', '[00:03 - 00:04] Reminder: eggs'])?.map((l) => l.text)).toEqual(['Reminder: milk', 'Reminder: eggs']);
    });
    it('gives null when nothing was said or a line is not a segment', () => {
        expect(plaudTranscriptLines([])).toBeNull();
        expect(plaudTranscriptLines(['[00:01 - 00:02] Louis: '])).toBeNull();
        expect(plaudTranscriptLines(['[00:01 - 00:02] Louis: hi', 'and more'])).toBeNull();
    });
    it('shows markup as text, and the file reads back as the same lines', () => {
        const lines = plaudTranscriptLines(['[00:01 - 00:02] Ann (Guest): see <img src=x> ![[secret]]', '[61:01 - 61:02] **Bob: odd', '[61:03 - 61:04] plain']);
        expect(lines?.[0]).toEqual({ at: 1, speaker: 'Ann Guest', text: 'see &lt;img src=x> !\\[[secret]]' });
        expect(parseTranscriptFile(renderTranscriptFile(ID, 'op', lines ?? []))?.lines).toEqual(lines);
    });
    it('a time no recording can have is refused, never a number that cannot be written back', () => {
        const huge = `[00:01 - 00:02] Louis: hi\n[${'9'.repeat(309)}:00 - ${'9'.repeat(309)}:05] Louis: bye`;
        expect(plaudTranscriptLines(huge.split('\n'))).toBeNull();
        expect(parseTranscript(`Transcript: T\n\n${huge}\n`).ok).toBe(false);
        const longest = plaudTranscriptLines(['[9999:58 - 9999:59] Louis: bye']) ?? [];
        expect(parseTranscriptFile(renderTranscriptFile(ID, 'op', longest))?.lines).toEqual(longest);
    });
    it.each(['[00:99 - 01:99] Louis: hi', '[00:01 - 99:60] Louis: hi', '[01:60:00 - 01:60:05] Louis: hi', '[00:09 - 00:01] Louis: hi'])('%s is not a time range, so nothing is used', (line) => {
        expect(plaudTranscriptLines(['[00:01 - 00:02] Louis: hi', line])).toBeNull();
    });
    it('the whole grammar accepts minutes past 99, as the tool prints a long recording', () => {
        const r = parseTranscript('Transcript: T\n\n[99:58 - 100:05] A: x\n[1000:05 - 1000:09] A: remind me to call Bob\n');
        expect(r.ok && r.value.lines).toHaveLength(2);
        expect(spokenTasks('[1000:05 - 1000:09] Louis: remind me to call Bob', { segmentPrefix: true }).map((t) => t.text)).toEqual(spokenTasks('[10:05 - 10:09] Louis: remind me to call Bob', { segmentPrefix: true }).map((t) => t.text));
    });
});

describe('the Plaud transcript source', () => {
    const never = new AbortController().signal;
    it.each(['plaud-transcript-empty', 'plaud-output-unreadable', 'plaud-signed-out', 'plaud-cli-timeout'])('%s is reported, so the audio is used', async (code) => {
        const log: string[] = [];
        const source = plaudTranscriptSource({ durationSec: () => null, fetch: () => Promise.resolve(err(code)), log: (m) => log.push(m) });
        expect(await source(entry(), never)).toEqual({ ok: false, error: code });
        expect(log.join()).toContain(code);
    });
    it('one that stops well before the end of the recording is not used, as Plaud may still be at work on it', async () => {
        const segments = ['[00:01 - 10:00] Louis: hi'];
        expect(coversRecording(segments, 600)).toBe(true);
        expect(coversRecording(segments, 720)).toBe(true);
        expect(coversRecording(segments, 750)).toBe(true);
        expect(coversRecording(segments, 3600)).toBe(false);
        expect(coversRecording(segments, null)).toBe(true);
        const source = plaudTranscriptSource({ durationSec: () => 3600, fetch: () => Promise.resolve(ok(segments)), log: () => undefined });
        expect(await source(entry(), never)).toEqual({ ok: false, error: 'plaud-transcript-incomplete' });
    });
    it('one that ends well after the recording does is not used either', async () => {
        expect(coversRecording(['[00:00 - 9999:59] Louis: hi'], 3600)).toBe(false);
        expect(coversRecording(['[00:00 - 60:30] Louis: hi'], 3600)).toBe(true);
        const source = plaudTranscriptSource({ durationSec: () => 3600, fetch: () => Promise.resolve(ok(['[00:00 - 9999:59] Louis: hi'])), log: () => undefined });
        expect(await source(entry(), never)).toEqual({ ok: false, error: 'plaud-transcript-incomplete' });
    });
    it('a throw is an error; a failure to remember the names does not lose the transcript', async () => {
        expect(await plaudTranscriptSource({ durationSec: () => null, fetch: () => Promise.reject(new Error('boom')), log: () => undefined })(entry(), never)).toEqual({ ok: false, error: 'plaud-cli-failed' });
        const source = plaudTranscriptSource({ durationSec: () => null, fetch: () => Promise.resolve(ok(['[00:01 - 00:02] Louis: hi'])), remember: () => Promise.reject(new Error('disk')), log: () => undefined });
        expect(await source(entry(), never)).toEqual(ok([{ at: 1, speaker: 'Louis', text: 'hi' }]));
    });
    it('asks for one recording at a time, and not at all once cancelled', async () => {
        let live = 0; let most = 0; let asked = 0;
        const source = plaudTranscriptSource({
            durationSec: () => null,
            fetch: async () => { asked++; live++; most = Math.max(most, live); await new Promise((r) => setTimeout(r, 5)); live--; return ok(['[00:01 - 00:02] Louis: hi']); },
            log: () => undefined,
        });
        const gone = new AbortController();
        const all = [source(entry(), never), source(entry(), never), source(entry(), gone.signal)];
        gone.abort();
        const got = await Promise.all(all);
        expect(most).toBe(1);
        expect(asked).toBe(2);
        expect(got[2]).toEqual({ ok: false, error: 'plaud-cancelled' });
    });
    it('a cancel during the fetch remembers nobody', async () => {
        const ctl = new AbortController();
        let remembered = 0;
        const source = plaudTranscriptSource({ durationSec: () => null, fetch: () => { ctl.abort(); return Promise.resolve(ok(['[00:01 - 00:02] Louis: hi'])); }, remember: () => { remembered++; return Promise.resolve(); }, log: () => undefined });
        expect(await source(entry(), ctl.signal)).toEqual({ ok: false, error: 'plaud-cancelled' });
        expect(remembered).toBe(0);
    });
    it('a failed fetch does not block the next one', async () => {
        let n = 0;
        const source = plaudTranscriptSource({ durationSec: () => null, fetch: () => (++n === 1 ? Promise.reject(new Error('boom')) : Promise.resolve(ok(['[00:01 - 00:02] Louis: hi']))), log: () => undefined });
        const [first, second] = await Promise.all([source(entry(), never), source(entry(), never)]);
        expect([first.ok, second.ok]).toEqual([false, true]);
    });
});

describe('transcribing with a Plaud transcript', () => {
    it('publishes it and asks no speech provider', async () => {
        const w = world({ plaudTranscript: () => Promise.resolve(ok(PLAUD)) });
        const r = await run(w);
        expect(w.calls).toEqual(['guard', 'path', 'save:transcribing', 'create', 'save:transcribed']);
        const text = w.files.get('T/m (transcript).md') ?? '';
        expect(text).toContain('aio-transcript-source: plaud');
        expect(parseTranscriptFile(text)).toEqual({ meetingId: ID, opId: 'op1', lines: PLAUD });
        expect(r.ok && r.value.lines).toEqual(PLAUD);
        expect(r.ok && r.value.entry).toEqual({ ...entry(), stage: 'transcribed', transcriptPath: 'T/m (transcript).md', transcriptSha256: sha(new TextEncoder().encode(text)) });
    });
    it('without a usable one, the audio is transcribed exactly as with the setting off', async () => {
        const off = world();
        const fallback = world({ plaudTranscript: () => Promise.resolve(err('plaud-transcript-empty')) });
        await run(off);
        await run(fallback);
        expect(off.calls).toEqual(['guard', 'readAudio', 'hasDiarizer', 'egress', 'path', 'save:transcribing', 'transcribe', 'create', 'save:transcribed']);
        expect([...off.files.values()]).toEqual([`---\naio-transcript-of: ${ID}\naio-transcript-op: op1\n---\n\n[00:00] **Speaker 1:** heard\n`]);
        expect(fallback.calls).toEqual(off.calls);
        expect(fallback.saved).toEqual(off.saved);
        expect([...fallback.files]).toEqual([...off.files]);
    });
    it.each([
        ['a recording from the meeting inbox', inboxKey('ab'.repeat(32))],
        ['an imported transcript', transcriptKey('ab'.repeat(32))],
    ])('%s has no Plaud recording behind it: Plaud is never asked, and every step is as with the setting off', async (_, plaudId) => {
        let asked = 0;
        const off = world();
        const on = world({ plaudTranscript: () => { asked++; return Promise.resolve(ok(PLAUD)); } });
        await run(off, entry({ plaudId }));
        await run(on, entry({ plaudId }));
        expect(asked).toBe(0);
        expect(on.calls).toEqual(off.calls);
        expect(on.saved).toEqual(off.saved);
        expect([...on.files]).toEqual([...off.files]);
    });
    it('a kept-out note is not fetched, and a cancel writes nothing', async () => {
        let asked = 0;
        const plaudTranscript = (): Promise<Result<TranscriptLine[]>> => { asked++; return Promise.resolve(ok(PLAUD)); };
        expect(await run(world({ notePathAllowed: () => false, plaudTranscript }))).toEqual({ ok: false, error: 'plaud-process-kept-out' });
        expect(asked).toBe(0);
        const ctl = new AbortController();
        const w = world({ plaudTranscript: () => { ctl.abort(); return Promise.resolve(ok(PLAUD)); } });
        expect(await run(w, entry(), ctl.signal)).toEqual({ ok: false, error: 'plaud-cancelled' });
        expect(w.saved).toEqual([]);
        expect(w.files.size).toBe(0);
    });
    it('a cancel while the path or the intent is being prepared starts no further write', async () => {
        const early = new AbortController();
        const a = world({ plaudTranscript: () => Promise.resolve(ok(PLAUD)), transcriptPath: () => { early.abort(); return Promise.resolve(ok('T.md')); } });
        expect(await run(a, entry(), early.signal)).toEqual({ ok: false, error: 'plaud-cancelled' });
        expect(a.saved).toEqual([]);
        const late = new AbortController();
        const b = world({ plaudTranscript: () => Promise.resolve(ok(PLAUD)), saveEntry: () => { late.abort(); return Promise.resolve(ok(undefined)); } });
        expect(await run(b, entry(), late.signal)).toEqual({ ok: false, error: 'plaud-cancelled' });
        expect(b.files.size).toBe(0);
    });
    it('a file the journal missed is adopted: Plaud and the provider are not asked again', async () => {
        let asked = 0;
        const w = world({ plaudTranscript: () => { asked++; return Promise.resolve(ok(PLAUD)); } });
        w.failSaveAt = 2;
        expect((await run(w)).ok).toBe(false);
        const again = await run(w, { ...w.saved[0], stage: 'queued' });
        expect(again.ok && again.value.lines).toEqual(PLAUD);
        expect(asked).toBe(1);
        expect(w.calls).not.toContain('transcribe');
    });
    it('a transcript that arrives after a failed audio attempt is used by the retry', async () => {
        let ready = false;
        const w = world({ plaudTranscript: () => Promise.resolve(ready ? ok(PLAUD) : err('plaud-transcript-empty')), transcribe: () => Promise.resolve(err('plaud-process-transcribe-failed')) });
        expect((await run(w)).ok).toBe(false);
        ready = true;
        const r = await run(w, { ...w.saved[w.saved.length - 1], stage: 'queued' });
        expect(r.ok && r.value.lines).toEqual(PLAUD);
    });
    it('a file that cannot be written fails the recording instead of paying for a transcription', async () => {
        const w = world({ plaudTranscript: () => Promise.resolve(ok(PLAUD)), createTranscript: () => Promise.resolve(err('plaud-folder-protected')) });
        expect(await run(w)).toEqual({ ok: false, error: 'plaud-folder-protected' });
        expect(w.calls).not.toContain('transcribe');
    });
    it('a recording already being transcribed in parts finishes that way', async () => {
        let asked = 0;
        const w = world({ plaudTranscript: () => { asked++; return Promise.resolve(ok(PLAUD)); } });
        const split = { v: 1 as const, opId: 'o', audioSha256: 'audio', durationSec: 10, partCount: 1, partSec: 20, overlapSec: 0, snapshot: { recipient: { provider: '', host: '', deployment: '' }, model: 'default' as const, locale: null, maxSpeakers: null, timestamps: 'word' as const, phrasesSha256: null }, done: {} };
        await run(w, entry({ split }));
        expect(asked).toBe(0);
    });
});

describe('speaker naming after reuse', () => {
    const ports = (suggested: { label: string; name: string }[], sent: string[][]) => ({
        enabled: () => true, egressAllowed: () => Promise.resolve(ok(undefined)), aborted: () => false, log: () => undefined,
        suggest: (l: { speakers: string[] }) => { sent.push(l.speakers); return Promise.resolve(ok(suggested)); },
    });
    it('names only the generic labels', async () => {
        const sent: string[][] = [];
        const out = await nameSpeakersInLines(PLAUD, ports([{ label: 'Speaker 2', name: 'Thorsten' }, { label: 'Louis', name: 'Bob' }], sent) as never);
        expect(out.map((l) => l.speaker)).toEqual(['Louis', 'Thorsten (Speaker 2)']);
        expect(sent).toHaveLength(1);
    });
});

describe('the setting', () => {
    type Ports = { transcribePorts(): TranscribePorts };
    const ports = (settings: object): TranscribePorts => {
        const fake = { plugin: { settings }, deps: { plaudTranscript: () => Promise.resolve(ok([])) }, longPorts: () => ({}), plaudLines: () => Promise.resolve(err('x')) };
        return (ProcessingRuntime.prototype as unknown as Ports).transcribePorts.call(fake);
    };
    it('is off by default, and off there is no way to ask Plaud', () => {
        expect(DEFAULT_SETTINGS.meetingUsePlaudTranscript).toBe(false);
        expect('plaudTranscript' in ports(DEFAULT_SETTINGS)).toBe(false);
        expect('plaudTranscript' in ports({ ...DEFAULT_SETTINGS, meetingUsePlaudTranscript: true })).toBe(true);
    });
    it('anything but a stored boolean is off', () => {
        const bad = { meetingUsePlaudTranscript: 'yes' } as unknown as Parameters<typeof migrateOldSettings>[0];
        migrateOldSettings(bad);
        expect((bad as unknown as { meetingUsePlaudTranscript: unknown }).meetingUsePlaudTranscript).toBe(false);
        const on = { meetingUsePlaudTranscript: true } as unknown as Parameters<typeof migrateOldSettings>[0];
        migrateOldSettings(on);
        expect((on as unknown as { meetingUsePlaudTranscript: unknown }).meetingUsePlaudTranscript).toBe(true);
    });
});
