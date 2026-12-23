// @vitest-environment happy-dom
/**
 * Names and terms for the standard Azure Speech model: off nothing changes, what the list holds, a refused list, recordings that are
 * transcribed in parts, and what the transcript and the window say about it. All words and names are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockRequestUrl = vi.fn();
vi.mock('obsidian', async (orig) => ({ ...(await import('./helpers/domObsidian')).domObsidian(await orig()), requestUrl: (...a: unknown[]) => mockRequestUrl(...a) }));
vi.mock('../src/ui/modals/ConfirmationModal', () => ({ confirmWithModal: vi.fn(async () => true) }));
vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: WHO, llm: WHO }) };
});

import fs from 'node:fs';
import path from 'node:path';
import { err, ok } from '../src/core/result';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { PLUGIN_SECRET_IDS } from '../src/core/secretIds';
import { en } from '../src/i18n/en';
import { buildStandardPhrases, isPhraseListRefused, resolveSpeechModelRequest } from '../src/services/azure/speechModel';
import { diarizedLimit, planSplit } from '../src/services/azure/speechLimits';
import { AzureSpeechDiarizationAdapter } from '../src/services/diarization/azureSpeechDiarizationAdapter';
import type { DiarizationOptions } from '../src/services/diarization/types';
import { madeOfParts, newSplitRecord, transcribeInParts, type LongPorts, type PartResult } from '../src/services/meetingPipeline/longRecording';
import { decodeJournal, type JournalEntry, type SplitSnapshot } from '../src/services/meetingPipeline/processingJournal';
import { transcribeRecording, type Heard, type TranscribePorts } from '../src/services/meetingPipeline/transcribeRecording';
import { parseTranscriptFile, renderTranscriptFile, transcriptOrigin } from '../src/services/meetingPipeline/transcriptFile';
import { plural } from '../src/utils/plural';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { closeAll, entry as entryOf, importer, run, start, text, type World } from './helpers/callWindow';
import { resetModel, seedMeeting } from './helpers/meetingNamesWorld';

installObsidianDomShims();
vi.setConfig({ testTimeout: 60_000 });

const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'azureSpeech', 'fast-transcription-2speaker.json'), 'utf-8')) as unknown;
const REFUSED = '{"error":{"code":"InvalidArgument","message":"The phraseList property is not supported in this region."}}';
const answer = { status: 200, text: JSON.stringify(FIXTURE), json: FIXTURE, headers: {}, arrayBuffer: new ArrayBuffer(0) };
const refusal = (body: string): object => ({ status: 400, text: body, json: null, headers: {}, arrayBuffer: new ArrayBuffer(0) });
const definitions = (): string[] => mockRequestUrl.mock.calls.map((call) => call[0] as { body: ArrayBuffer }).map((c) => /name="definition"\r\nContent-Type: application\/json\r\n\r\n(\{.*?\})\r\n/s.exec(new TextDecoder().decode(c.body))![1]);
const BARE = '{"locales":["en-US"],"diarization":{"enabled":true,"maxSpeakers":4}}';
const WITH = `${BARE.slice(0, -1)},"phraseList":{"phrases":["Mia Strom","Louis","Talinko"]}}`;
const ON = { azureSpeechPhraseHints: true, azureSpeechGlossary: ['Talinko'], meetingMyNames: ['Louis'] };

function adapter(over: object = {}): AzureSpeechDiarizationAdapter {
    return new AzureSpeechDiarizationAdapter({
        settings: { ...DEFAULT_SETTINGS, cloudServiceType: 'azure-claude', azureSpeechEndpoint: 'https://res.cognitiveservices.azure.com', azureSpeechRegion: 'swedencentral', azureSpeechMaxSpeakers: 4, ...over },
        t: en,
        secretStorageService: { isAvailable: () => true, getSecret: async (id: string) => (id === PLUGIN_SECRET_IDS.AZURE_SPEECH ? 'KEY' : null), resolveApiKey: async () => null },
    } as never);
}
const hear = (over: object, options: Partial<DiarizationOptions> = {}) => adapter(over).transcribeWithDiarization({ vault: {} } as never, new ArrayBuffer(2048), { languageHint: 'en', phraseNames: ['Mia Strom'], ...options } as DiarizationOptions);

beforeEach(() => { resetModel(); mockRequestUrl.mockReset(); });
afterEach(closeAll);

describe('what is sent', () => {
    it('off, the request is as it always was, whatever is in the lists', async () => {
        mockRequestUrl.mockResolvedValue(answer);
        const r = await hear({ ...ON, azureSpeechPhraseHints: false });
        expect(definitions()).toEqual([BARE]);
        expect(r.ok && 'hints' in r.value).toBe(false);
        expect(DEFAULT_SETTINGS.azureSpeechPhraseHints).toBe(false);
        expect(migrateOldSettings({ azureSpeechPhraseHints: 'yes' } as never)).toMatchObject({ azureSpeechPhraseHints: false });
        expect(migrateOldSettings({ azureSpeechPhraseHints: true } as never)).toMatchObject({ azureSpeechPhraseHints: true });
    });
    it('on, people come first, then the own names, then the glossary', async () => {
        mockRequestUrl.mockResolvedValue(answer);
        const r = await hear(ON);
        expect(definitions()).toEqual([WITH]);
        expect(r.ok && [r.value.model, r.value.hints, r.value.hintsLeft]).toEqual(['default', 3, undefined]);
    });
    it('on with nothing to send, the request is as it always was', async () => {
        mockRequestUrl.mockResolvedValue(answer);
        await hear({ ...ON, azureSpeechGlossary: [], meetingMyNames: [] }, { phraseNames: [] });
        expect(definitions()).toEqual([BARE]);
    });
    it('keeps within the limits and counts what did not fit', () => {
        expect(buildStandardPhrases(['x'.repeat(60), 'y'.repeat(61)])).toEqual({ phrases: ['x'.repeat(60)], left: 1 });
        const many = Array.from({ length: 501 }, (_, i) => `T${i}`);
        expect(buildStandardPhrases(many)).toEqual({ phrases: many.slice(0, 500), left: 1 });
        const long = Array.from({ length: 160 }, (_, i) => `${String(i).padStart(3, '0')}${'z'.repeat(47)}`);
        expect(buildStandardPhrases(long)).toEqual({ phrases: long, left: 0 });
        expect(buildStandardPhrases([...long, 'q'])).toEqual({ phrases: long, left: 1 });
    });
    it('a name that comes again later keeps its first place', () => {
        const many = ['Alice', ...Array.from({ length: 500 }, (_, i) => `T${i}`), 'ALICE'];
        expect(buildStandardPhrases(many)).toEqual({ phrases: many.slice(0, 500), left: 1 });
    });
    it('cleans, and keeps the first of a repeat', () => {
        expect(buildStandardPhrases(['  Anna‑Lena (Berg)  ', "O'Neil", '***', '', 'talinko', 'Talinko', 'Zoë', 7 as never]).phrases).toEqual(['Anna Lena Berg', "O'Neil", 'talinko', 'Zoë']);
        expect(resolveSpeechModelRequest({ ...ON, azureSpeechModel: 'default', azureSpeechGlossary: ['y'.repeat(61)] })).toEqual({ phrases: ['Louis'], left: 1 });
    });
});

describe('a list that is refused', () => {
    it('is left out of one more request, after the caller has noted it', async () => {
        mockRequestUrl.mockResolvedValueOnce(refusal(REFUSED)).mockResolvedValueOnce(answer);
        const noted = vi.fn(async () => { expect(mockRequestUrl).toHaveBeenCalledTimes(1); return ok(undefined); });
        const r = await hear(ON, { onPhrasesRefused: noted });
        expect(definitions()).toEqual([WITH, BARE]);
        expect(noted).toHaveBeenCalledTimes(1);
        expect(r.ok && r.value.hints).toBe(0);
    });
    it('stops when it cannot be noted', async () => {
        mockRequestUrl.mockResolvedValueOnce(refusal(REFUSED)).mockResolvedValueOnce(answer);
        expect((await hear(ON, { onPhrasesRefused: async () => err('disk full') })).ok).toBe(false);
        expect(mockRequestUrl).toHaveBeenCalledTimes(1);
    });
    it('another bad request is not sent again', async () => {
        mockRequestUrl.mockResolvedValue(refusal('{"error":{"message":"The audio could not be read."}}'));
        expect((await hear(ON)).ok).toBe(false);
        expect(mockRequestUrl).toHaveBeenCalledTimes(1);
        expect(isPhraseListRefused('http-429: phraseList')).toBe(false);
    });
});

const ID = '123e4567-e89b-42d3-a456-426614174000';
const SNAP: SplitSnapshot = { recipient: { provider: 'azure-speech', host: 'r.example', deployment: '' }, model: 'default', locale: null, maxSpeakers: 4, timestamps: 'word', phrasesSha256: 'h', phraseRules: 1 };
const PLAN = planSplit(14400, diarizedLimit('default'), 50 * 60, 60);
const entryWith = (over: object = {}): JournalEntry => ({
    plaudId: 'p1', meetingId: ID, kind: 'meeting', kindSource: 'guessed', notePath: 'Inbox/m.md', audioPath: 'a.mp3', audioSha256: 'x', stage: 'transcribing', attempts: 0, at: '2026-01-01T00:00:00.000Z',
    split: { ...newSplitRecord('op', 'x', 14400, PLAN, SNAP), ...over },
} as JournalEntry);

describe('a recording in parts', () => {
    /** Refuses the list for part 2, as the adapter reports it. */
    function ports(asked: boolean[], saved: JournalEntry[], store: Map<string, PartResult>, over: Partial<LongPorts> = {}): LongPorts {
        return {
            prepare: async () => ok({ dir: 'd', compressedPath: 'c', durationSec: 14400 }), dispose: () => undefined,
            cut: async (_s, i) => ok(new Uint8Array([i])), beforePart: async () => ok(undefined),
            transcribePart: async (_b, i, _signal, entry, refused) => {
                const bare = entry.split?.hintsRefused === true;
                asked[i] = !bare;
                if (!bare && i === 1) { const noted = await refused(); if (!noted.ok) return noted; }
                return ok({ segments: [{ startMs: 0, endMs: 5000, speaker: 'Speaker 1', text: `part ${i} hello world again today` }], model: 'default', hints: bare || i === 1 ? 0 : 3 });
            },
            loadPart: async (_e, i, sha) => ok(store.get(`${i}:${sha}`) ?? null),
            savePart: async (_e, i, p) => { store.set(`${i}:s${i}`, p); return ok(`s${i}`); },
            saveEntry: async (e) => { saved.push(structuredClone(e)); return ok(undefined); },
            ...over,
        };
    }
    it('a refusal is kept, also over a restart, and no finished part is asked for again', async () => {
        const asked: boolean[] = [];
        const saved: JournalEntry[] = [];
        const store = new Map<string, PartResult>();
        let cuts = 0;
        const first = await transcribeInParts(entryWith(), ports(asked, saved, store, { cut: async (_s, i) => (++cuts > 2 ? err('stopped') : ok(new Uint8Array([i]))) }), new AbortController().signal);
        expect(first.ok).toBe(false);
        expect(asked).toEqual([true, true]);
        const back = decodeJournal(JSON.parse(JSON.stringify({ v: 1, entries: { p1: saved[saved.length - 1] } })));
        if (back.status !== 'ok') throw new Error('the journal was not readable');
        expect(back.journal.entries.p1.split).toMatchObject({ hintsRefused: true, snapshot: { phraseRules: 1 } });
        const again: boolean[] = [];
        const r = await transcribeInParts(back.journal.entries.p1, ports(again, saved, store), new AbortController().signal);
        expect(Object.entries(again).map(([i, withList]) => [Number(i), withList])).toEqual(Array.from({ length: PLAN.partCount - 2 }, (_, i) => [i + 2, false]));
        expect(r.ok && r.value.made).toEqual({ model: 'default', hints: 0, parts: `1/${PLAN.partCount}` });
    });
    it('a refusal that cannot be saved stops the part', async () => {
        const r = await transcribeInParts(entryWith(), ports([], [], new Map(), { saveEntry: async (e) => (e.split?.hintsRefused ? err('disk full') : ok(undefined)) }), new AbortController().signal);
        expect(r.ok).toBe(false);
    });
    it('the journal takes no other value for either field', () => {
        const status = (split: object): string => decodeJournal({ v: 1, entries: { p1: entryWith(split) } }).status;
        expect(status({})).toBe('ok');
        expect(status({ hintsRefused: 'yes' })).toBe('corrupt');
        expect(status({ snapshot: { ...SNAP, phraseRules: 2 } })).toBe('corrupt');
    });
    it('says how many parts had names and terms', () => {
        const part = (model: 'default' | 'mai-transcribe', hints?: number, hintsLeft?: number): PartResult => ({ segments: [], model, ...(hints === undefined ? {} : { hints }), ...(hintsLeft === undefined ? {} : { hintsLeft }) });
        expect(madeOfParts([part('default'), part('default')])).toEqual({ model: 'default', hints: 0 });
        expect(madeOfParts([part('default', 5, 2), part('default', 5, 2)])).toEqual({ model: 'default', hints: 5, left: 2 });
        expect(madeOfParts([part('mai-transcribe', 5), part('default', 0)])).toEqual({ model: 'mixed', hints: 0, parts: '1/2' });
    });

    const long = async (over: object = {}) => {
        const c = importer({ azureSpeechMaxSpeakers: 4, meetingNameSpeakers: false, ...ON, ...over });
        const entry = await seedMeeting(c, 1);
        const w = await start(c);
        const ports = (w.r.processing as unknown as { transcribePorts(): TranscribePorts }).transcribePorts().long!;
        return { c, entry, ports };
    };
    it('one that was planned before goes on without a list', async () => {
        const { c, entry, ports } = await long({ azureSpeechPhraseHints: false });
        const old = await ports.makeSnapshot(entry);
        expect(old.phraseRules).toBeUndefined();
        expect(old.phrasesSha256).toBeNull();
        c.settings.azureSpeechPhraseHints = true;
        expect(await ports.snapshotAllowed(old)).toEqual({ ok: true, value: undefined });
    });
    it('one that is under way is not mixed with a changed list', async () => {
        const { c, entry, ports } = await long();
        const made = await ports.makeSnapshot(entry);
        expect(made.phraseRules).toBe(1);
        expect(await ports.snapshotAllowed(made)).toEqual({ ok: true, value: undefined });
        c.settings.azureSpeechGlossary = ['Talinko', 'Sjtam'];
        expect(await ports.snapshotAllowed(made)).toEqual({ ok: false, error: 'plaud-process-split-settings-changed' });
        c.settings.azureSpeechGlossary = ['Talinko'];
        c.settings.azureSpeechPhraseHints = false;
        expect(await ports.snapshotAllowed(made)).toEqual({ ok: false, error: 'plaud-process-split-settings-changed' });
    });
    it('the list was empty at the start: a first term is a change', async () => {
        const { c, entry, ports } = await long({ azureSpeechGlossary: [], meetingMyNames: [] });
        const made = await ports.makeSnapshot(entry);
        expect([made.phraseRules, made.phrasesSha256]).toEqual([1, null]);
        c.settings.azureSpeechGlossary = ['Talinko'];
        expect((await ports.snapshotAllowed(made)).ok).toBe(false);
    });
});

describe('what the transcript says', () => {
    const lines = [{ at: 0, speaker: 'Speaker 1', text: 'Hello' }];
    const made = { model: 'default' as const, hints: 34, left: 2, parts: '3/5' };
    it('keeps it, and reads the file as before', () => {
        const file = renderTranscriptFile(ID, 'op', lines, undefined, undefined, made);
        expect(transcriptOrigin(file)).toEqual(made);
        expect(file).toContain('aio-transcript-model: default\naio-transcript-hints: 34\naio-transcript-hints-parts: 3/5\naio-transcript-hints-left: 2\n---');
        expect(parseTranscriptFile(file)).toEqual(parseTranscriptFile(renderTranscriptFile(ID, 'op', lines)));
        expect(transcriptOrigin(renderTranscriptFile(ID, 'op', lines))).toBeNull();
        expect(transcriptOrigin(renderTranscriptFile(ID, 'op', lines, undefined, 'plaud'))).toBe('plaud');
        expect(transcriptOrigin(`${renderTranscriptFile(ID, 'op', lines)}\naio-transcript-model: default\n`)).toBeNull();
    });
    it('says nothing while both features are off', async () => {
        const write = async (say: boolean | undefined): Promise<string> => {
            let out = '';
            const heard: Heard = { lines, made };
            const p: TranscribePorts = {
                notePathAllowed: () => true, readAudio: async () => ok(new Uint8Array(10)), sha256: async () => 'x', hasDiarizer: async () => true, canChunk: () => false, egressAllowed: async () => ok(undefined),
                transcribe: async () => ok(heard), uuid: () => 'op', transcriptPath: async () => ok('T.md'), createTranscript: async (_p: string, body: string) => { out = body; return ok(undefined); },
                readTranscript: async () => ok(null), saveEntry: async () => ok(undefined), now: () => new Date(0), ...(say === undefined ? {} : { sayHowMade: () => say }),
            } as never;
            const { split: _split, ...plain } = entryWith();
            await transcribeRecording({ ...plain, stage: 'queued' } as JournalEntry, p, new AbortController().signal);
            return out;
        };
        const plain = await write(undefined);
        expect(plain).toContain('Hello');
        expect(plain).toBe(renderTranscriptFile(ID, 'op', lines));
        expect(await write(false)).toBe(plain);
        expect(await write(true)).toContain('aio-transcript-hints: 34');
    });

    const shown = async (front: string, over: object = {}): Promise<string> => {
        const c = importer({ meetingNameSpeakers: true, ...over });
        await seedMeeting(c, 1);
        const w: World = await start(c);
        const { transcriptPath, notePath } = entryOf(w);
        const file = c.files.get(transcriptPath!)!;
        c.files.set(transcriptPath!, file.replace('\n---', `\n${front}\n---`));
        await run(w, 'name-meeting-speakers', notePath);
        return text();
    };
    const t = en.callTranscript.origin;
    it('the window says it in one line', async () => {
        expect(await shown('aio-transcript-source: plaud')).toContain(t.plaud);
        closeAll();
        expect(await shown('aio-transcript-model: default\naio-transcript-hints: 34\naio-transcript-hints-left: 2')).toContain(`${plural(t.withTerms, 34)} ${plural(t.left, 2)}`);
        closeAll();
        expect(await shown('aio-transcript-model: default\naio-transcript-hints: 0\naio-transcript-hints-parts: 3/5')).toContain('Names and terms were used for 3 of 5 parts.');
        closeAll();
        expect(await shown('aio-transcript-parts: 2')).toContain('This recording was cut into 2 parts');
        expect(text()).toContain('one voice may appear as two speakers');
        closeAll();
        expect(await shown('aio-transcript-source: plaud')).not.toContain('was cut into');
        closeAll();
        expect(await shown('aio-transcript-source: plaud', { meetingAddTranscript: false, meetingNamesFirst: true })).not.toContain(t.plaud);
    });
});
