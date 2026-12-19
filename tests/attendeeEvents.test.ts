/**
 * The attendees property at its events, through the real runtimes. All names are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/utils/noticeUtils', async (orig) => ({ ...(await orig<object>()), noticeWithAction: vi.fn() }));
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: WHO, llm: WHO }) };
});

import type { AnswerValue } from '../src/services/meetingPipeline/people/meetingNamesService';
import type { PlaudRuntime } from '../src/services/plaudImport/plaudRuntime';
import { computer, launch, model, owner, resetModel, rest, seedMeeting, stubWindow, type Computer } from './helpers/meetingNamesWorld';

vi.setConfig({ testTimeout: 30_000 });
const running: PlaudRuntime[] = [];
const idOf = (n: number): string => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const noteOf = (c: Computer): string => [...c.files].find(([p, t]) => !p.includes('transcript') && t.includes(`aio-meeting-id: ${idOf(1)}`))![1];
const named = (one: string, two: string): AnswerValue => ({ present: [], labels: [{ label: 'Speaker 1', person: { name: one } }, { label: 'Speaker 2', person: { name: two } }] });
const importer = (over: object = {}): Computer => {
    const c = owner(computer('alpha', { meetingNamesFirst: true, meetingNameSpeakers: false, weeklyRhythm: true, peopleNotesFolder: '5 People', featureFlags: { 'plaud-import': true, 'inbox-sweep': true }, ...over }));
    c.files.set('5 People/Anna Berg.md', '# Anna\n');
    c.files.set('5 People/Anna Holm.md', '# Anna H\n');
    return c;
};

beforeEach(() => { resetModel(); stubWindow(); });
afterEach(() => { for (const r of running.splice(0)) r.stop(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** The summary of a meeting whose names were confirmed, as the real runtime writes it. */
async function summarised(c: Computer, one = 'Bo Lund', two = 'Anna Berg'): Promise<PlaudRuntime> {
    model.actions = () => [{ text: 'Send the figures', owner: '00:08' }];
    await seedMeeting(c, 1);
    const r = await launch(c);
    running.push(r);
    const v = await r.names.open(idOf(1));
    if (!v.ok) throw new Error(v.error);
    expect((await r.names.answer(idOf(1), 'named', named(one, two), v.value.basis)).ok).toBe(true);
    await rest(r);
    return r;
}

describe('the attendees property is written at its events only', () => {
    it('event 1: the summary written with confirmed names; a person with no note of their own gets no link; the person\'s own name is never linked', async () => {
        const c = importer({ meetingMyNames: ['Bo Lund'] });
        await summarised(c);
        const note = noteOf(c);
        expect(note).toContain('aio-attendees:');
        expect(note).toContain('"[[5 People/Anna Berg]]"');
        expect(note).not.toContain('Bo Lund"');
        expect(note).toContain('## Actions');
    });
    it('switch off, or no people folder: the note has no property, and the rest is the same', async () => {
        for (const over of [{ weeklyRhythm: false }, { peopleNotesFolder: '' }]) {
            const c = importer({ meetingMyNames: ['Bo Lund'], ...over });
            await summarised(c);
            expect(noteOf(c)).not.toContain('aio-attendees');
            for (const r of running.splice(0)) r.stop();
        }
    });
    it('event 2: a corrected name moves the link of that person only', async () => {
        const c = importer({ meetingMyNames: ['Bo Lund'] });
        const r = await summarised(c);
        expect(noteOf(c)).toContain('Anna Berg');
        const v = await r.names.open(idOf(1));
        if (!v.ok) throw new Error(v.error);
        expect((await r.names.answer(idOf(1), 'named', named('Bo Lund', 'Anna Holm'), v.value.basis)).ok).toBe(true);
        await rest(r);
        const note = noteOf(c);
        expect(note).toContain('"[[5 People/Anna Holm]]"');
        expect(note).not.toContain('Anna Berg]]');
    });
    it('a failed link harms nothing: the summary and the names stand', async () => {
        const c = importer({ meetingMyNames: ['Bo Lund'], protectedFolders: [] });
        // a person's note that cannot be found by the write: the folder is gone after the summary
        const r = await summarised(c, 'Bo Lund', 'Cara Dale');
        expect(noteOf(c)).toContain('## Actions');
        expect(noteOf(c)).not.toContain('aio-attendees');
        expect(r.names.presentNames(idOf(1))).toEqual(expect.arrayContaining(['Cara Dale']));
    });
});
