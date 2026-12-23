// @vitest-environment happy-dom
/** From the first note to a remake: what the window is told about who wrote which line. The meeting is invented. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const ai = vi.hoisted(() => ({ answer: (_p: string, _o: any): any => ({ success: false }) }));
const windows = vi.hoisted(() => ({ results: [] as Array<{ own: ReadonlyMap<string, number> | null } | undefined>, answer: 'accept' }));
vi.mock('../src/services/llmFacade', () => ({ pluginContext: () => ({}), summarizeText: async (_c: unknown, prompt: string, options: any) => ai.answer(prompt, options) }));
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/ui/modals/ReviewEditsModal', () => ({
    ReviewEditsModal: class {
        constructor(...args: unknown[]) {
            const done = args.find((a) => typeof a === 'function') as (a: string) => void;
            windows.results.push(args.find((a) => typeof a === 'object' && a !== null && 'own' in a) as never);
            this.open = () => { done(windows.answer); };
        }
        open: () => void;
    },
}));
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import { ok } from '../src/core/result';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { freeze, model, resetModel, seedMeeting } from './helpers/meetingNamesWorld';
import { agendaPorts, annasComputer, firstNote, isGlance, modelReply, rest } from './helpers/wholeMeetingWorld';

const LINES = [{ at: 0, speaker: 'Speaker 1', text: 'Shall we plan the garden party today?' }, { at: 20, speaker: 'Speaker 2', text: "I'll order the hedge plants this week." }];
const read = (point: string) => ({
    understanding: { purpose: 'Plan', subjects: [{ id: 'S1', title: 'Hedge' }] }, metadata: { title: 'Garden' }, participants: [], agenda: [], risks: [], open_questions: [], deferred_items: [], decisions: [], parts: [],
    notable_points: [{ id: 'N1', text: point }], actions: [{ text: 'Order the hedge plants', owner: 'Anna', quote: "I'll order the hedge plants", source_timecodes: ['00:20'], state: 'agreed', serves: 'S1', weight: 'main' }],
});

beforeEach(() => { resetModel(); freeze(); vi.useFakeTimers({ now: Date.parse('2026-12-15T10:00:00Z'), toFake: ['Date'] }); windows.results = []; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it.each([['accept', true], ['reject', false]])('a line typed while the note was being made is the person\'s, and %s decides', async (answer, written) => {
    windows.answer = answer;
    const c = annasComputer({ enableReviewedEdits: true, meetingSummaryStyle: 'sections' });
    ai.answer = (_p, o) => modelReply(isGlance(o) ? { title: 'Garden party', subtitle: 'About the party.', sections: [] } : read('The nursery is open on Saturday'));
    model.suggest = async () => {
        const path = c.journal().rec1.notePath;
        if (!c.files.get(path)!.includes('My own point')) c.files.set(path, `${c.files.get(path)!}\n- My own point\n`);
        return ok([]);
    };
    await seedMeeting(c, 1, LINES);
    const r = new ProcessingRuntime(c.plugin, agendaPorts());
    await r.start();
    await rest(r);
    const first = firstNote(c);
    expect(first).toContain('My own point');
    ai.answer = (_p, o) => modelReply(isGlance(o) ? { title: 'Garden party', subtitle: 'About the party.', sections: [] } : read('The nursery closes at four'));
    await r.regenerate(c.journal().rec1.notePath);
    const own = windows.results[0]!.own!;
    expect([...own.keys()]).toContain('order the hedge plants');
    expect([...own.keys()]).not.toContain('my own point');
    expect(firstNote(c) !== first).toBe(written);
    r.stop();
});
