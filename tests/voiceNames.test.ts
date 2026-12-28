/** A voice note with two speakers is named like a meeting, on the computer that wrote it. All names are invented. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/llmFacade', () => ({
    pluginContext: () => ({}),
    // The summary names whoever the transcript it was given names second
    summarizeText: async (_c: unknown, prompt: string) => {
        const who = prompt.includes('Bo Lund') ? 'Bo Lund' : 'Speaker 2';
        return { success: true, content: JSON.stringify({ title: 'Walk', summary: `${who} will send the figures.`, ideas: [], actions: [{ text: 'Send the figures', owner: who }] }) };
    },
}));
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/utils/noticeUtils', async (orig) => ({ ...(await orig<object>()), noticeWithAction: vi.fn() }));
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import type { PlaudRuntime } from '../src/services/plaudImport/plaudRuntime';
import { TWO_SPEAKERS, importer, launcher, resetModel, rest, seedMeeting, stubWindow } from './helpers/meetingNamesWorld';
import { idOf } from './helpers/testUtils';

vi.setConfig({ testTimeout: 30_000 });
const running: PlaudRuntime[] = [];
const go = launcher(running);
beforeEach(() => { resetModel(); stubWindow(); });
afterEach(() => { for (const r of running.splice(0)) r.stop(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('a written voice note with two speakers', () => {
    it('takes the names into the note, and nothing is left to do', async () => {
        const c = importer();
        const entry = await seedMeeting(c, 1, TWO_SPEAKERS, { kind: 'voice', });
        c.files.set(entry.notePath, c.files.get(entry.notePath)!.replace('aio-note-type: meeting', 'aio-note-type: voice'));
        const r = await go(c);
        await rest(r);
        const first = c.files.get(entry.notePath);
        const view = await r.names.open(idOf(1));
        if (!view.ok) throw new Error(view.error);
        const a = await r.names.answer(idOf(1), 'named', { labels: [{ label: 'Speaker 1', person: { name: 'Anna Berg' } }, { label: 'Speaker 2', person: { name: 'Bo Lund' } }], present: [] }, view.value.basis);
        const done = a.ok && a.value.next === 'rewrite-offered' ? await r.names.rewrite(idOf(1)) : null;
        await rest(r);
        await r.names.lookForMissing();
        expect(first).toContain('Speaker 2 will send');
        expect(done?.ok).toBe(true);
        expect(c.files.get(entry.notePath)).toContain('Bo Lund will send');
        expect(r.names.list()).toEqual([]);
        expect(r.names.missing()).toEqual([]);
    });

    it('is offered "Put names in" when a label is left, and takes the name to the end', async () => {
        const c = importer();
        const entry = await seedMeeting(c, 1, TWO_SPEAKERS, { kind: 'voice', });
        c.files.set(entry.notePath, c.files.get(entry.notePath)!.replace('aio-note-type: meeting', 'aio-note-type: voice'));
        const r = await go(c);
        await rest(r);
        const view = await r.names.open(idOf(1));
        if (!view.ok) throw new Error(view.error);
        await r.names.answer(idOf(1), 'named', { labels: [{ label: 'Speaker 1', person: { name: 'Anna Berg' } }, { label: 'Speaker 2', person: { name: 'Bo Lund' } }], present: [] }, view.value.basis);
        expect((await r.names.rewrite(idOf(1))).ok).toBe(true);
        await rest(r);
        c.files.set(entry.notePath, c.files.get(entry.notePath)!.replace('Send the figures', 'Send Speaker 1 the figures'));
        await r.names.lookForMissing();
        expect(r.names.stale().map((x) => x.notePath)).toEqual([entry.notePath]);
        expect((await r.processing.putNames(entry.notePath)).ok).toBe(true);
        expect(c.files.get(entry.notePath)).toContain('Send Anna Berg the figures');
        await r.names.lookForMissing();
        expect(r.names.stale()).toEqual([]);
    });
});
