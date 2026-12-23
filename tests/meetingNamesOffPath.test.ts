/**
 * "Ask who was there" is default off and byte-identical when off. The fixture comes from the code before the feature (170dee6c): this file and
 * its helper copied there, without the names service, and run with `CAPTURE_GOLDEN=1`. It holds the queue, Regenerate, every model request, the saved hints, the journal and every file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import { ok } from '../src/core/result';
import { MeetingNamesService } from '../src/services/meetingPipeline/people/meetingNamesService';
import { ProcessingRuntime, phraseNames } from '../src/services/meetingPipeline/processingRuntime';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { TWO_SPEAKERS, computer, freeze, model, resetModel, seedMeeting, type Computer } from './helpers/meetingNamesWorld';

const FIXTURE = resolve(__dirname, 'fixtures/meetingNamesOffPath.golden.json');
const TEAMS: TranscriptLine[] = [{ at: 0, speaker: 'Maria Lind', text: 'We start with the budget.' }, { at: 8, speaker: 'Peter Holm', text: 'I send the figures.' }];
const NO_LABELS: TranscriptLine[] = [{ at: 0, text: 'We start with the budget.' }, { at: 8, text: 'I send the figures.' }];
const ALONE: TranscriptLine[] = [{ at: 0, speaker: 'Speaker 1', text: 'A short memo to myself.' }, { at: 30, speaker: 'Speaker 1', text: 'Call the garage.' }];

/**
 * The order the fixture's note writes happened in, each recording told by words only its own transcript has. Two recordings are processed
 * at once and each write takes the next id, so without this the ids follow whichever hash finishes first.
 */
const WRITE_ORDER: ReadonlyArray<readonly [number, string]> = [[2, 'Maria Lind: We start'], [1, 'Good morning, shall we'], [3, '[00:00] We start with the budget.'], [4, 'A short memo to myself.']];
function inWriteOrder(c: Computer): (sent: string) => Promise<void> {
    const waiting: Array<() => void> = [];
    const push = c.writes.push.bind(c.writes);
    // Woken by the write itself, so a slow machine only makes the test slower
    c.writes.push = (...paths) => { const n = push(...paths); for (const wake of waiting.splice(0)) wake(); return n; };
    return async (sent) => {
        const at = WRITE_ORDER.findIndex(([, words]) => sent.includes(words));
        if (at < 0) throw new Error('a call for a recording with no place in the write order');
        if (at === 0) return;
        const before = ` Meeting ${WRITE_ORDER[at - 1][0]}.md`;
        while (!c.writes.some((p) => p.endsWith(before))) await new Promise<void>((r) => { waiting.push(r); });
    };
}

export async function runOffPath(c: Computer, withNames = false): Promise<unknown> {
    model.turn = inWriteOrder(c);
    model.suggest = async () => ok([{ label: 'Speaker 2', name: 'Anna', basis: 'addressed', quote: 'Thank you Anna', atMs: 90_000 }]);
    await seedMeeting(c, 1, TWO_SPEAKERS);
    await seedMeeting(c, 2, TEAMS);
    await seedMeeting(c, 3, NO_LABELS);
    await seedMeeting(c, 4, ALONE, { kind: 'voice', kindSource: 'guessed' });
    const names = withNames ? new MeetingNamesService(c.plugin, {
        journalReady: () => runtime.isStarted(), entries: () => runtime.entries(), owns: () => true, processingOn: () => true, release: (id) => runtime.release(id), dropHeld: (id) => runtime.dropHeld(id),
        regenerate: (p) => runtime.regenerate(p), moveActions: () => { throw new Error('no actions here'); }, decided: () => { throw new Error('no actions here'); }, plan: () => { throw new Error('nothing to plan'); }, correctNote: () => { throw new Error('nothing to correct'); }, added: () => runtime.added, retry: () => { throw new Error('nothing to retry'); }, readText: (p) => runtime.readText(p), allowed: (p, t) => runtime.readAllowed(p, t), egressAllowed: () => runtime.llmAllowed(), recordedOf: (e) => runtime.recordedOf(e),
        importFolder: () => '0 Inbox', emit: () => undefined, tellWaiting: () => { throw new Error('nothing waits'); },
    }) : null;
    const runtime: ProcessingRuntime = new ProcessingRuntime(c.plugin, {
        ...(names ? { names: () => names } : {}),
        actions: () => { throw new Error('no actions here'); }, plaudLedger: () => ({ v: 1, entries: {}, pending: {} }) as never, sidecarFolder: () => 'AI-Organiser/Transcripts/Plaud', importFolder: () => '0 Inbox', ownsImport: () => true, emit: () => undefined,
    });
    await runtime.start();
    await names?.start();
    expect(names?.isStarted() ?? false).toBe(false);
    for (let i = 0; i < 50; i++) { await runtime.whenIdle(); await new Promise((r) => setTimeout(r, 0)); }
    const first = Object.values(c.journal()).find((e) => e.plaudId === 'rec1')!;
    const again = await runtime.regenerate(first.notePath);
    runtime.stop();
    return JSON.parse(JSON.stringify({ calls: model.calls, files: [...c.files].sort(([a], [b]) => a.localeCompare(b)), writes: c.writes.filter((p) => !p.includes('.lines.json')).sort() /* which lines the app wrote: kept with names on and off */, journal: c.journal(), known: c.settings.meetingKnownPeople, phrases: phraseNames(c.settings), again })) as unknown;
}

beforeEach(() => { resetModel(); freeze(); vi.useFakeTimers({ now: Date.parse('2026-12-15T10:00:00Z'), toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('names before the summary: off', () => {
    it.each([false, true])('gives the same requests, notes, hints and journal, byte for byte, as before the feature (names service there: %s)', async (there) => {
        const got = await runOffPath(computer('alpha', { meetingKnownPeople: ['Maria Lind'] }), there);
        if (process.env.CAPTURE_GOLDEN && !existsSync(FIXTURE)) writeFileSync(FIXTURE, `${JSON.stringify(got, null, 1)}\n`);
        const golden = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { calls: { prompts: string[] }; files: Array<[string, string]> };
        expect(golden.calls.prompts).toHaveLength(5);
        expect(golden.files.some(([, t]) => t.includes('### Anna'))).toBe(true);
        expect(got).toEqual(golden);
    });
});
