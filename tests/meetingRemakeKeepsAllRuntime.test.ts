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
import { createHash } from 'node:crypto';
import { documentKeys, wordsOf } from '../src/services/meetingPipeline/meetingDocs/documentContext';
import { pictureDocument } from '../src/services/meetingPipeline/meetingDocs/pictureFile';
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

    it('after a document was added keeps every line and the actions, and only adds what is new', async () => {
        const c = make({ ...ON, meetingDocuments: true, meetingReadWhole: true });
        await seedMeeting(c, 1, LINES);
        const path = c.journal().rec1.notePath;
        const r = new ProcessingRuntime(c.plugin, { ...ports(), documentRead: async () => ok(pictureDocument('hedge plants 40 pieces from the nursery')) });
        await r.start(); await rest(r);
        const actionsOf = (t: string): string[] => t.split(/\r?\n/).filter((l) => l.startsWith('- [ ]'));
        const decidedOf = (t: string): string => /## Decided\r?\n([\s\S]*?)\r?\n(?:## |<!--)/.exec(t)?.[1] ?? '';
        const first = note(c);
        expect(actionsOf(first)).toHaveLength(1);
        c.files.set(path, first.replace('---\n', '---\naio-documents: ["[[Transcripts/Board (fedcba).md]]"]\n'));
        c.files.set('Transcripts/Board (fedcba).md', 'x');
        const second = structuredClone(SECOND) as any;
        second.decisions[0].text = 'The garden party is held in the garden';
        second.actions[0].text = 'Get hedge plants delivered by the nursery';
        answers = { found: second, brief: brief(['N1', 'N2'], 'The garden is the place for the party') };
        expect((await r.regenerate(path, undefined, { keepActions: true })).ok).toBe(true);
        const again = note(c);
        expect(actionsOf(again)).toEqual(actionsOf(first));
        expect(decidedOf(again)).toContain(decidedOf(first).trim());
        expect(worthOf(again)).toEqual([`- ${NURSERY}`, '- The compost heap is moving behind the shed']);
        // The person asking for the note to be made again themselves still gets the new list of actions nobody touched
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        expect(actionsOf(note(c))[0]).toContain('Get hedge plants delivered');
    });

    it('after a document was added says no matter twice, adds a new one, and leaves the Bottom line as the person has it', async () => {
        const c = make({ ...ON, meetingDocuments: true, meetingReadWhole: true });
        await seedMeeting(c, 1, LINES);
        const path = c.journal().rec1.notePath;
        const r = new ProcessingRuntime(c.plugin, { ...ports(), documentRead: async () => ok(pictureDocument('hedge plants 40 pieces from the nursery')) });
        await r.start(); await rest(r);
        const mine = '- The garden it is, and I am glad';
        const figures = '- Plant sales stand at 414M against a 450M forecast';
        c.files.set('Transcripts/Board (fedcba).md', 'x');
        c.files.set(path, note(c).replace('---\n', '---\naio-documents: ["[[Transcripts/Board (fedcba).md]]"]\n')
            .replace('- The hall stays free on the day', mine).replace('- The party is in the garden', '- The summer garden party is held in the garden beside the shed').replace(`- ${NURSERY}`, `- ${NURSERY}\n${figures}`));
        const second = structuredClone(SECOND) as any;
        second.decisions = [
            { ...second.decisions[0], text: 'The summer party is held in the garden beside the shed, with 40 guests and Robin at the grill' },
            { ...second.decisions[0], text: 'Anna orders the hedge plants from the nursery by Friday' },
            { ...second.decisions[0], text: 'The compost heap moves behind the greenhouse in spring' },
        ];
        second.notable_points = [{ id: 'N1', text: 'Plant sales are at 414 million against a 450 million forecast' }];
        answers = { found: second, brief: brief(['N1'], 'The garden is the place for the party') };
        expect((await r.regenerate(path, undefined, { keepActions: true })).ok).toBe(true);
        r.stop();
        const again = note(c);
        expect(bottomOf(again)).toEqual([mine]);
        const decided = (/## Decided\r?\n([\s\S]*?)\r?\n(?:## |<!--)/.exec(again)?.[1] ?? '').split(/\r?\n/).filter((l) => l.startsWith('- '));
        expect(decided).toHaveLength(2);
        expect(decided).toContain('- The summer garden party is held in the garden beside the shed');
        expect(decided.join()).toContain('The compost heap moves behind the greenhouse');
        expect(again).toContain(figures);
        expect(again).not.toContain('414 million');
    });

    it('of a note whose brief was made while documents still counted as the talk keeps its lines too', async () => {
        const c = make({ ...ON, meetingDocuments: true, meetingReadWhole: true });
        await seedMeeting(c, 1, LINES);
        const path = c.journal().rec1.notePath;
        const doc = pictureDocument('hedge plants 40 pieces from the nursery');
        const r = new ProcessingRuntime(c.plugin, { ...ports(), documentRead: async () => ok(doc) });
        await r.start(); await rest(r);
        c.files.set(path, note(c).replace('---\n', '---\naio-documents: ["[[Transcripts/Board (fedcba).md]]"]\n'));
        c.files.set('Transcripts/Board (fedcba).md', 'x');
        const files = c.plugin.app.vault.adapter;
        const store = `${c.plugin.manifest.dir ?? ''}/plaud-processing/${c.journal().rec1.meetingId}.briefs.json`;
        const talk = LINES.map((l) => [l.at, l.text]);
        const docs = [{ path: 'Transcripts/Board (fedcba).md', doc, own: true as const }];
        const old = createHash('sha256').update(JSON.stringify({ talk, documents: [wordsOf(docs), documentKeys(docs)], notes: [] })).digest('hex');
        await files.write(store, (await files.read(store)).replace(/"heard":"[0-9a-f]+"/, `"heard":"${old}"`));
        answers = { found: SECOND, brief: brief(['N1', 'N2'], 'The garden is the place for the party') };
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        expect(worthOf(note(c))[0]).toBe(`- ${NURSERY}`);
    });

    it('writes nothing when another meeting\'s note stands at its path by then', async () => {
        const { c, r, path } = await written();
        const id = /aio-meeting-id: (\S+)/.exec(note(c))?.[1] ?? '';
        expect(id).not.toBe('');
        const other = note(c).replaceAll(id, '99999999-e89b-42d3-a456-426614174999');
        answers = { found: SECOND, brief: brief(['N1', 'N2'], 'The garden is the place for the party') };
        const answer = ai.answer;
        ai.answer = (p, o) => { c.files.set(path, other); return answer(p, o); };
        expect(await r.regenerate(path)).toMatchObject({ ok: false, error: 'plaud-process-note-changed' });
        r.stop();
        expect(c.files.get(path)).toBe(other);
    });

    it('after the talk changed lets the new reading win, as before', async () => {
        const { c, r, path } = await written();
        // The brief the note was written with heard other talk (an added call transcript, a correction or notes since)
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
