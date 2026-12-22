// @vitest-environment happy-dom
/**
 * Through the pipeline: a remake of the same talk keeps the note's Worth knowing and Bottom line as written, and a remake after the talk
 * changed lets the new reading win, as before. An invented garden meeting.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ai = vi.hoisted(() => ({ calls: [] as Array<{ prompt: string; options: any }>, answer: (_p: string, _o: any): any => ({ success: false }) }));
vi.mock('../src/services/llmFacade', () => ({
    pluginContext: () => ({}),
    summarizeText: async (_c: unknown, prompt: string, options: any) => { ai.calls.push({ prompt, options }); return ai.answer(prompt, options); },
}));
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
const keep = vi.hoisted(() => ({ refuse: false }));
vi.mock('../src/services/meetingPipeline/remakeKeep', async (orig) => {
    const real = await orig<typeof import('../src/services/meetingPipeline/remakeKeep')>();
    return { ...real, keepShownLines: (...a: Parameters<typeof real.keepShownLines>) => (keep.refuse ? { ...real.keepShownLines(...a), brief: a[0], refused: 'not a valid brief' } : real.keepShownLines(...a)) };
});
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import { ok } from '../src/core/result';
import type { AIOrganiserSettings } from '../src/core/settings';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { MEETING_BRIEF_HEAD } from '../src/services/prompts/meetingBriefPrompts';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { freeze, model, resetModel, seedMeeting, type Computer } from './helpers/meetingNamesWorld';
import { rest, modelReply as reply, isWhole, firstNote as note, annasComputer as make, agendaPorts as ports } from './helpers/wholeMeetingWorld';

const LINES: TranscriptLine[] = [
    { at: 0, speaker: 'Speaker 1', text: 'Shall we plan the hedge and the garden party today?' },
    { at: 20, speaker: 'Speaker 2', text: "I'll order the hedge plants from the nursery this week." },
    { at: 40, speaker: 'Speaker 1', text: 'Good, then the party is in the garden and not in the hall.' },
    { at: 60, speaker: 'Speaker 2', text: 'The nursery is open on Saturday, and the compost heap is moving behind the shed.' },
    { at: 90, speaker: 'Speaker 2', text: 'I can share the photos of last year with the group.' },
];
const REST = { metadata: { title: 'Garden' }, participants: [], agenda: [], risks: [], open_questions: [], deferred_items: [] };
const NURSERY = 'The nursery is open on Saturday, so plants can be collected then';
const reading = (points: Array<{ id: string; text: string }>): object => ({
    understanding: { purpose: 'Plan the garden party', subjects: [{ id: 'S1', title: 'Hedge' }] }, ...REST, notable_points: points,
    decisions: [{ text: 'The party is in the garden', quote: 'then the party is in the garden', source_timecodes: ['00:40'], state: 'agreed', made: 'here' }],
    actions: [{ text: 'Order the hedge plants', owner: 'Anna', due_date: '2026-12-18', quote: "I'll order the hedge plants from the nursery", source_timecodes: ['00:20'], state: 'agreed', serves: 'S1', result: 'Plants are ordered', weight: 'main' }],
});
const FIRST = reading([{ id: 'N1', text: NURSERY }]);
/** The remake's reading of the same talk: the point reworded, and one the first reading passed over */
const SECOND = reading([{ id: 'N1', text: 'Plants can be picked up at the nursery on Saturday' }, { id: 'N2', text: 'The compost heap is moving behind the shed' }]);
const TODAY = { ...REST, notable_points: [], decisions: [], actions: [{ id: 'A1', text: "From today's way", owner: 'Anna', due_date: 'TBC', confidence: 'high' }] };
const SECTIONS = { title: 'Garden party', subtitle: 'The party is in the garden.', sections: [] };
const brief = (worth: string[], text: string): object => ({ title: 'Garden party plan', bullets: [{ kind: 'upshot', text, ids: ['D1'] }], worth });

const ON = { meetingSummaryStyle: 'sections', meetingNoteFunctions: true, meetingExecLayout: true } as Partial<AIOrganiserSettings>;
const worthOf = (text: string): string[] => (/## Worth knowing\n\n([\s\S]*?)\n(?:\n|<!--)/.exec(text.replace(/\r\n/g, '\n'))?.[1] ?? '').split('\n').filter((l) => l.startsWith('- '));
const bottomOf = (text: string): string[] => (/## Bottom line\n\n([\s\S]*?)\n(?:\n|<!--)/.exec(text.replace(/\r\n/g, '\n'))?.[1] ?? '').split('\n').filter((l) => l.startsWith('- ') && !l.startsWith('- Your move'));

let answers = { found: FIRST, brief: brief(['N1'], 'The hall stays free on the day') };

async function written(): Promise<{ c: Computer; r: ProcessingRuntime; path: string }> {
    const c = make(ON);
    await seedMeeting(c, 1, LINES);
    const path = c.journal().rec1.notePath;
    const r = new ProcessingRuntime(c.plugin, ports());
    await r.start(); await rest(r);
    expect(c.journal().rec1.stage).toBe('written');
    return { c, r, path };
}

beforeEach(() => {
    resetModel(); freeze(); vi.useFakeTimers({ now: Date.parse('2026-12-15T10:00:00Z'), toFake: ['Date'] });
    ai.calls = [];
    keep.refuse = false;
    answers = { found: FIRST, brief: brief(['N1'], 'The hall stays free on the day') };
    ai.answer = (p, o) => (isWhole(o) ? reply(answers.found) : p.startsWith(MEETING_BRIEF_HEAD) ? reply(answers.brief) : o?.timeoutMs === 120_000 ? reply(SECTIONS) : reply(TODAY));
    model.suggest = async () => ok([{ label: 'Speaker 2', name: 'Anna', basis: 'addressed', quote: 'q', atMs: 0 }]);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a remake of a brief note', () => {
    it('of the same talk keeps Worth knowing and the Bottom line as written, and adds only the matter the note did not say', async () => {
        const { c, r, path } = await written();
        const first = note(c);
        expect(worthOf(first)).toEqual([`- ${NURSERY}`]);
        answers = { found: SECOND, brief: brief(['N1', 'N2'], 'The garden is the place for the party') };
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        const again = note(c);
        expect(worthOf(again)).toEqual([`- ${NURSERY}`, '- The compost heap is moving behind the shed']);
        expect(again).not.toContain('Plants can be picked up');
        expect(bottomOf(again)).toEqual(['- The hall stays free on the day']);
    });

    it('after the talk changed lets the new reading win, as before', async () => {
        const { c, r, path } = await written();
        // The brief the note was written with heard other talk (an added call transcript, a correction, documents or notes since)
        const files = c.plugin.app.vault.adapter;
        const store = `${c.plugin.manifest.dir ?? ''}/plaud-processing/${c.journal().rec1.meetingId}.briefs.json`;
        const kept = await files.read(store);
        expect(kept).toMatch(/"heard":"[0-9a-f]+"/);
        await files.write(store, kept.replace(/"heard":"[0-9a-f]+"/, `"heard":"${'f'.repeat(64)}"`));
        answers = { found: SECOND, brief: brief(['N1', 'N2'], 'The garden is the place for the party') };
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        const again = note(c);
        expect(worthOf(again)).toEqual(['- Plants can be picked up at the nursery on Saturday', '- The compost heap is moving behind the shed']);
        expect(bottomOf(again)).toEqual(['- The garden is the place for the party']);
    });

    it('that cannot keep the note\'s lines writes nothing, never the new reading in their place', async () => {
        const { c, r, path } = await written();
        const first = note(c);
        answers = { found: SECOND, brief: brief(['N1', 'N2'], 'The garden is the place for the party') };
        keep.refuse = true;
        expect(await r.regenerate(path)).toEqual({ ok: false, error: 'meeting-remake-keep-failed' });
        r.stop();
        expect(note(c)).toBe(first);
    });
});
