/** Meetings whose speakers have no name are listed wherever their note lies. All names are invented. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/utils/noticeUtils', async (orig) => ({ ...(await orig<object>()), noticeWithAction: vi.fn() }));
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import type { PlaudRuntime } from '../src/services/plaudImport/plaudRuntime';
import { speakersStillMissing } from '../src/services/meetingPipeline/people/namesMissing';
import { renderTranscriptFile } from '../src/services/meetingPipeline/transcriptFile';
import { TWO_SPEAKERS, computer, importer, launcher, resetModel, rest, stubWindow, type Computer } from './helpers/meetingNamesWorld';
import { idOf } from './helpers/testUtils';

vi.setConfig({ testTimeout: 30_000 });

const running: PlaudRuntime[] = [];
const go = launcher(running);
const NOTE = '1 Projects/Depot/2026-12-03 Depot planning.md';
const TRANSCRIPT = 'Transcripts/2026-12-03 Depot planning (transcript).md';

/** A finished meeting note filed in a project folder, with its transcript; nothing in the journal or the people files */
function filed(c: Computer, type = 'meeting'): Computer {
    c.files.set(NOTE, `---\naio-meeting-id: ${idOf(7)}\naio-note-type: ${type}\naio-actions: none\nrecorded: 2026-12-03\n---\n\n# Depot planning\n`);
    c.files.set(TRANSCRIPT, renderTranscriptFile(idOf(7), 'op-7', TWO_SPEAKERS));
    return c;
}

beforeEach(() => { resetModel(); stubWindow(); });
afterEach(() => { for (const r of running.splice(0)) r.stop(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('meetings without names', () => {
    it('finds a filed meeting nobody asked about, and marks its note for naming', async () => {
        const r = await go(filed(importer()));
        await rest(r);
        expect(r.names.missing()).toEqual([{ meetingId: idOf(7), title: '2026-12-03 Depot planning', recorded: '2026-12-03', notePath: NOTE, count: 2 }]);
        expect(r.names.namesWaitFor(NOTE)).toBe(true);
    });

    it('is settled by Confirm, also for a speaker the person does not know', async () => {
        const r = await go(filed(importer()));
        const view = await r.names.open(idOf(7));
        if (!view.ok) throw new Error(view.error);
        await r.names.answer(idOf(7), 'named', { labels: [{ label: 'Speaker 1', person: { name: 'Anna Berg' } }], present: [] }, view.value.basis);
        await rest(r);
        expect(r.names.missing()).toEqual([]);
        expect(r.names.namesWaitFor(NOTE)).toBe(false);
    });

    it('lists a meeting whose note is gone as having no note', async () => {
        const c = filed(importer());
        c.files.delete(NOTE);
        const r = await go(c);
        await rest(r);
        expect(r.names.missing().map((m) => [m.meetingId, m.notePath])).toEqual([[idOf(7), null]]);
    });

    it('names a voice note with two speakers like a meeting, and Confirm settles it', async () => {
        const r = await go(filed(importer(), 'voice'));
        await rest(r);
        expect(r.names.missing()).toMatchObject([{ notePath: NOTE, count: 2 }]);
        expect(r.names.speakersOf(NOTE)).toBe(idOf(7));
        expect(r.names.meetingOf(NOTE)).toBeNull();
        const view = await r.names.open(idOf(7));
        if (!view.ok) throw new Error(view.error);
        await r.names.answer(idOf(7), 'named', { labels: [{ label: 'Speaker 1', person: { name: 'Anna Berg' } }], present: [] }, view.value.basis);
        await rest(r);
        expect(r.names.missing()).toEqual([]);
        // Like a finished meeting that was not imported here
        expect(r.names.list().map((x) => x.state)).toEqual(['other-computer']);
    });

    it('asks nothing of a voice note with one speaker', async () => {
        const c = filed(importer(), 'voice');
        c.files.set(TRANSCRIPT, renderTranscriptFile(idOf(7), 'op-7', TWO_SPEAKERS.filter((l) => l.speaker === 'Speaker 1')));
        const r = await go(c);
        await rest(r);
        expect(r.names.missing()).toEqual([]);
        expect(r.names.namesWaitFor(NOTE)).toBe(false);
        expect(r.names.speakersOf(NOTE)).toBeNull();
    });

    it('says nothing while "ask who was there" is off', async () => {
        const c = filed(importer({ meetingNamesFirst: false }));
        const read = vi.spyOn(c.plugin.app.vault, 'read');
        const cached = vi.spyOn(c.plugin.app.vault, 'cachedRead');
        const r = await go(c);
        await rest(r);
        expect([...read.mock.calls, ...cached.mock.calls].filter(([f]) => f.path === TRANSCRIPT)).toEqual([]);
        expect(r.names.missing()).toEqual([]);
        expect(r.names.namesWaitFor(NOTE)).toBe(false);
    });
});

describe('the rule, pure', () => {
    const none = { live: new Map(), waiting: new Map(), replaced: new Map(), people: new Map(), finalId: () => undefined } as never;
    it('asks for every Speaker N without an answer, and for none when the file has names or no speakers', () => {
        expect(speakersStillMissing(none, idOf(1), TWO_SPEAKERS, 'x')).toEqual(['Speaker 1', 'Speaker 2']);
        expect(speakersStillMissing(none, idOf(1), [{ at: 0, speaker: 'Anna', text: 'Hi' }], 'x')).toEqual([]);
        expect(speakersStillMissing(none, idOf(1), [{ at: 0, text: 'Hi' }], 'x')).toEqual([]);
    });
    const answered = (kind: string): never => ({
        ...(none as object),
        live: new Map([[idOf(1), [{ id: 'a', kind, speakersSha256: 'x', present: [], labels: [{ label: 'Speaker 1', name: 'Anna' }] }]]]),
    }) as never;
    it('reports nothing while an answer cannot be read, and everything while two answers differ', () => {
        const unreadable = { ...(none as object), waiting: new Map([[idOf(1), { known: ['gone'] }]]) } as never;
        expect(speakersStillMissing(unreadable, idOf(1), TWO_SPEAKERS, 'x')).toEqual([]);
        const answer = (id: string, name: string): object => ({ id, kind: 'named', speakersSha256: 'x', present: [], labels: [{ label: 'Speaker 1', name }] });
        const two = { ...(none as object), live: new Map([[idOf(1), [answer('a', 'Anna'), answer('b', 'Carl')]]]) } as never;
        expect(speakersStillMissing(two, idOf(1), TWO_SPEAKERS, 'x')).toEqual(['Speaker 1', 'Speaker 2']);
    });
    it('takes Confirm and Skip as the answer, and suggestions only for those they name', () => {
        expect(speakersStillMissing(answered('named'), idOf(1), TWO_SPEAKERS, 'x')).toEqual([]);
        expect(speakersStillMissing(answered('labels'), idOf(1), TWO_SPEAKERS, 'x')).toEqual([]);
        expect(speakersStillMissing(answered('suggested'), idOf(1), TWO_SPEAKERS, 'x')).toEqual(['Speaker 2']);
        expect(speakersStillMissing(answered('named'), idOf(1), TWO_SPEAKERS, 'other speakers')).toEqual(['Speaker 1', 'Speaker 2']);
    });
});
