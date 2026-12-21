// @vitest-environment happy-dom
/**
 * Two remake defects through the pipeline, with an invented garden meeting: the agenda named with the meeting goes into the Agenda check
 * (one place, no section of its own), and a remake whose reading passes over an earlier risk keeps it when the transcript holds its words
 * and drops one it does not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ai = vi.hoisted(() => ({ calls: [] as Array<{ prompt: string; options: any }>, answer: (_p: string, _o: any): any => ({ success: false }) }));
vi.mock('../src/services/llmFacade', () => ({
    pluginContext: () => ({}),
    summarizeText: async (_c: unknown, prompt: string, options: any) => { ai.calls.push({ prompt, options }); return ai.answer(prompt, options); },
}));
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import { err, ok, type Result } from '../src/core/result';
import type { AIOrganiserSettings } from '../src/core/settings';
import { withAgendaPath } from '../src/services/meetingPipeline/agendaLink';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import type { AgendaPoint } from '../src/services/meetingPipeline/meetingDocs/agenda';
import { MEETING_BRIEF_HEAD } from '../src/services/prompts/meetingBriefPrompts';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { freeze, model, resetModel, seedMeeting } from './helpers/meetingNamesWorld';
import { rest, modelReply as reply, isWhole, firstNote as note, annasComputer as make, agendaPorts } from './helpers/wholeMeetingWorld';

const LINES: TranscriptLine[] = [
    { at: 0, speaker: 'Speaker 1', text: 'Shall we plan the hedge and the garden party today?' },
    { at: 20, speaker: 'Speaker 2', text: "I'll order the hedge plants from the nursery this week." },
    { at: 40, speaker: 'Speaker 1', text: 'Good, then the party is in the garden and not in the hall.' },
    { at: 200, speaker: 'Speaker 2', text: 'The rental marquee might arrive damaged after the storm last night.' },
];
const REST = { metadata: { title: 'Garden' }, participants: [], agenda: [], notable_points: [], open_questions: [], deferred_items: [] };
const ACTION = { text: 'Order the hedge plants', owner: 'Anna', due_date: '2026-12-18', quote: "I'll order the hedge plants from the nursery", source_timecodes: ['00:20'], state: 'agreed', serves: 'S1', result: 'Plants are ordered', weight: 'main', agenda_item_ref: 1 };
const DECISION = { text: 'The party is in the garden', quote: 'then the party is in the garden', source_timecodes: ['00:40'], state: 'agreed', made: 'here', agenda_item_ref: 2 };
const MARQUEE = 'The rental marquee might arrive damaged after the storm';
const CATERER = 'The caterer cancelled the booking yesterday evening';
const FIRST = { understanding: { purpose: 'Plan the garden party', subjects: [{ id: 'S1', title: 'Hedge' }] }, ...REST, decisions: [DECISION], actions: [ACTION], risks: [{ text: MARQUEE }, { text: CATERER }] };
const SECOND = { ...FIRST, risks: [] };
const BRIEF = { title: 'Garden party plan', bullets: [], worth: [] };
const ON = { meetingSummaryStyle: 'sections', meetingNoteFunctions: true, meetingExecLayout: true, meetingDocuments: true } as Partial<AIOrganiserSettings>;

let found: object = FIRST;
beforeEach(() => {
    resetModel(); freeze(); vi.useFakeTimers({ now: Date.parse('2026-12-15T10:00:00Z'), toFake: ['Date'] });
    ai.calls = [];
    found = FIRST;
    ai.answer = (p, o) => (isWhole(o) ? reply(found) : p.startsWith(MEETING_BRIEF_HEAD) ? reply(BRIEF) : reply({ title: 'Garden party', subtitle: '', sections: [] }));
    model.suggest = async () => ok([{ label: 'Speaker 2', name: 'Anna', basis: 'addressed', quote: 'q', atMs: 0 }]);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function written(agendaCheck?: (notePath: string, path: string, points: readonly AgendaPoint[]) => Promise<Result<void>>) {
    const c = make(ON);
    await seedMeeting(c, 1, LINES);
    const path = c.journal().rec1.notePath;
    c.files.set(path, withAgendaPath(c.files.get(path)!, 'Agendas/garden.md')!);
    const r = new ProcessingRuntime(c.plugin, { ...agendaPorts(), ...(agendaCheck ? { agendaCheck } : {}) });
    await r.start(); await rest(r);
    expect(c.journal().rec1.stage).toBe('written');
    return { c, r, path };
}

describe('a remake of a note with an agenda named with the meeting', () => {
    it('writes what became of each point into the Agenda check, and the note has no agenda section of its own', async () => {
        const asked: Array<{ path: string; points: readonly AgendaPoint[] }> = [];
        const { c, r, path } = await written(async (_note, agendaPath, points) => { asked.push({ path: agendaPath, points }); return ok(undefined); });
        expect(await r.regenerate(path)).toMatchObject({ ok: true });
        r.stop();
        expect(asked).toEqual([{ path: 'Agendas/garden.md', points: [
            { words: 'Hedge', state: 'taken-on' }, { words: 'Party place', state: 'settled' }, { words: 'Parking', state: 'unsure' },
        ] }]);
        const text = note(c);
        expect(text).not.toMatch(/^## Agenda$/m);
        expect(text).not.toContain('Agenda by point');
        expect(text.split('\n---\n')[1]).not.toContain('Agendas/garden.md');
        expect(r.agendaProblemOf(path)).toBeNull();
        // The reading still got the points, so it could tie its items to them
        expect(ai.calls.filter((x) => isWhole(x.options)).at(-1)?.prompt).toContain('Party place');
    });
    it('tells the person when the Agenda check could not take it, and the remake stays written', async () => {
        const { r, path } = await written(async () => err('meeting-docs-block-changed'));
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        expect(r.agendaProblemOf(path)).toBe('meeting-docs-block-changed');
    });
    it('keeps the agenda section as before while the documents are off', async () => {
        const asked: string[] = [];
        const { c, r, path } = await written(async (_n, p) => { asked.push(p); return ok(undefined); });
        c.plugin.settings.meetingDocuments = false;
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        expect(asked).toEqual([]);
        expect(note(c)).toMatch(/^## Agenda$/m);
        expect(note(c).split('\n---\n')[1]).toContain('Agendas/garden.md');
    });
});

describe('a remake whose reading passes over an earlier risk', () => {
    it('keeps the risk the transcript holds and drops the one it does not', async () => {
        const { c, r, path } = await written();
        expect(note(c)).toContain(`Risk: ${MARQUEE}`);
        expect(note(c)).toContain(`Risk: ${CATERER}`);
        found = SECOND;
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        const text = note(c);
        expect(text).toContain(`Risk: ${MARQUEE}`);
        expect(text).not.toContain('caterer');
        expect(text.split(MARQUEE)).toHaveLength(2);
    });
    it('does not bring back a line the person took out of the note', async () => {
        const { c, r, path } = await written();
        c.files.set(path, note(c).replace(`- Risk: ${MARQUEE}\n`, ''));
        found = SECOND;
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        expect(note(c)).not.toContain(MARQUEE);
    });
});
