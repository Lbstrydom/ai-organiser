/** meetingMakeNote: made-up meetings through the real runtimes. */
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
import { importer, launcher, model, resetModel, rest, review, seedMeeting, stubWindow, type Computer } from './helpers/meetingNamesWorld';
import { idOf } from './helpers/testUtils';

vi.setConfig({ testTimeout: 30_000 });

const running: PlaudRuntime[] = [];
const go = launcher(running);
const notes = (c: Computer): string[] => [...c.files].filter(([p, t]) => !p.includes('transcript') && t.includes(`\naio-meeting-id: ${idOf(1)}`)).map(([p]) => p);
const note = (c: Computer): string => c.files.get(notes(c)[0])!;
const SEND = { featureFlags: { 'plaud-import': true, 'inbox-sweep': true, 'google-tasks-export': true }, tasksListId: 'list1' };

/** A finished meeting note with one action sent to Google, then deleted by the person. */
async function deleted(over: object = {}): Promise<{ c: Computer; r: PlaudRuntime; path: string }> {
    const c = importer({ ...SEND, meetingNamesFirst: false, ...over });
    await seedMeeting(c, 1);
    const r = await go(c);
    await r.actions.claimReviewer();
    const m = await r.actions.open();
    if (!m.ok) throw new Error(m.error);
    const row = m.value.meetings[0].rows.find((x) => x.line.text === 'Send the new figures')!;
    expect(await r.actions.send([{ row, meeting: m.value.meetings[0] }])).toEqual({ ok: true, value: { sent: 1 } });
    const path = notes(c)[0];
    c.files.delete(path);
    c.fire('delete', path);
    await rest(r);
    return { c, r, path };
}
const offered = async (r: PlaudRuntime): Promise<string[]> => { const m = await r.actions.open(); if (!m.ok) throw new Error(m.error); return m.value.meetings.flatMap((x) => x.rows.filter((row) => row.state === 'open' || row.state === 'other-person').map((row) => row.line.text)); };

beforeEach(() => { resetModel(); review.answer = 'accept'; stubWindow(); });
afterEach(() => { for (const r of running.splice(0)) r.stop(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('make a note for a meeting whose note is gone', () => {
    it('writes one note of the same meeting from the transcript; what was sent is not offered again', async () => {
        const { c, r, path } = await deleted();
        const before = model.calls.minutes.length;
        const [a, b] = await Promise.all([r.processing.makeNote(idOf(1)), r.processing.makeNote(idOf(1))]);
        expect([a.ok, b.ok]).toContain(true);
        await rest(r);
        expect(notes(c)).toEqual([path]);
        expect(model.calls.minutes.length).toBe(before + 1);
        expect(note(c)).toContain('## Actions');
        expect(await offered(r)).toEqual(['Book the workshop room']);
        expect(c.journal().rec1.stage).toBe('written');
    });

    it('a stop after the record was kept and before the note: the next start finishes it', async () => {
        const { c, r, path } = await deleted();
        r.stop();
        const data = c.data();
        const e = (data['plaud-processing'] as { entries: Record<string, Record<string, unknown>> }).entries.rec1;
        Object.assign(e, { stage: 'transcribed', again: 'stub' });
        delete e.contentSha256;
        delete e.writeId;
        c.setData(data);
        const next = await go(c);
        await rest(next);
        expect(notes(c)).toEqual([path]);
        expect(c.journal().rec1.stage).toBe('written');
    });

    it('a meeting that waits for names gets its note and goes on waiting', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const path = notes(c)[0];
        c.files.delete(path);
        c.fire('delete', path);
        expect(await r.processing.makeNote(idOf(1))).toMatchObject({ ok: true });
        await rest(r);
        expect(notes(c)).toEqual([path]);
        expect(model.calls.minutes).toHaveLength(0);
        const v = await r.names.open(idOf(1));
        expect(v.ok && (await r.names.answer(idOf(1), 'labels', { present: [], labels: [] } as AnswerValue, v.value.basis)).ok).toBe(true);
        await rest(r);
        expect(note(c)).toContain('## Actions');
    });

    it('writes nothing while the action records cannot be read', async () => {
        const { c, r } = await deleted();
        vi.spyOn(r.actions, 'records').mockResolvedValue({ ok: false, error: 'meeting-actions-ledger-corrupt' });
        await r.processing.makeNote(idOf(1));
        await rest(r);
        expect(note(c)).not.toContain('## Actions');
    });

    it('without the approval nothing is sent', async () => {
        const { c, r } = await deleted();
        c.settings.plaudAutoProcessConsent = null;
        const before = model.calls.minutes.length;
        expect((await r.processing.makeNote(idOf(1))).ok).toBe(false);
        expect(model.calls.minutes.length).toBe(before);
        expect(notes(c)).toEqual([]);
    });
});
