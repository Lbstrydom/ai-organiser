// @vitest-environment happy-dom
/**
 * The note made again after a picture was made its agenda: the reading gets the topics from the picture's own file, the person's tick and
 * their own line stay, and a picture's file read as context gives the note no Documents line of its own. Invented content.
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

import { ok } from '../src/core/result';
import type { AIOrganiserSettings } from '../src/core/settings';
import { withAgendaPath } from '../src/services/meetingPipeline/agendaLink';
import { documentFileText } from '../src/services/meetingPipeline/meetingDocs/agendaCheck';
import { agendaPointsOf } from '../src/services/meetingPipeline/meetingDocs/agenda';
import { pictureDocument, pictureFile } from '../src/services/meetingPipeline/meetingDocs/pictureFile';
import { ProcessingRuntime, type ProcessingDeps } from '../src/services/meetingPipeline/processingRuntime';
import { MEETING_BRIEF_HEAD } from '../src/services/prompts/meetingBriefPrompts';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { freeze, resetModel, seedMeeting } from './helpers/meetingNamesWorld';
import { rest, modelReply as reply, isWhole, firstNote as note, annasComputer as make, agendaPorts } from './helpers/wholeMeetingWorld';

const LINES: TranscriptLine[] = [
    { at: 0, speaker: 'Speaker 1', text: 'Shall we plan the cider press repair and the spring planting today?' },
    { at: 20, speaker: 'Speaker 2', text: "I'll order the press parts from the foundry this week." },
    { at: 40, speaker: 'Speaker 1', text: 'Good, then the planting is on the east slope and not by the barn.' },
];
const READING = {
    metadata: { title: 'Orchard' }, participants: [], agenda: [], notable_points: [], open_questions: [], deferred_items: [], risks: [],
    understanding: { purpose: 'Plan the orchard work', subjects: [{ id: 'S1', title: 'Press' }] },
    decisions: [{ text: 'The planting is on the east slope', quote: 'then the planting is on the east slope', source_timecodes: ['00:40'], state: 'agreed', made: 'here', agenda_item_ref: 2 }],
    actions: [{ text: 'Order the press parts', owner: 'Anna', quote: "I'll order the press parts from the foundry", source_timecodes: ['00:20'], state: 'agreed', serves: 'S1', result: 'Parts are ordered', weight: 'main', agenda_item_ref: 1 }],
};
const OWN = 'Transcripts/Orchard meeting agenda (abcdef).md';
const ownFile = documentFileText('11111111-2222-4333-8444-555555555555', 'abcdef', 'Orchard meeting agenda',
    ['Read by AI from the picture.', '', '- 1 \\| Cider press repair \\| Kim', '- 2 \\| Spring planting \\| Robin', '- 3 \\| Insurance renewal \\| Alex']);
const ON = { meetingSummaryStyle: 'sections', meetingNoteFunctions: true, meetingExecLayout: true, meetingDocuments: true } as Partial<AIOrganiserSettings>;

beforeEach(() => {
    resetModel(); freeze(); vi.useFakeTimers({ now: Date.parse('2026-12-15T10:00:00Z'), toFake: ['Date'] });
    ai.calls = [];
    ai.answer = (p, o) => (isWhole(o) ? reply(READING) : p.startsWith(MEETING_BRIEF_HEAD) ? reply({ title: 'Orchard work', bullets: [], worth: [] }) : reply({ title: 'Orchard', subtitle: 'The press is repaired first.', sections: [] }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a picture read with the meeting', () => {
    it('gives the note no pointer and no Documents line of its own', async () => {
        const BOARD = 'Transcripts/Picture 2 (fedcba).md';
        const c = make(ON);
        await seedMeeting(c, 1, LINES);
        const path = c.journal().rec1.notePath;
        const r = new ProcessingRuntime(c.plugin, { ...agendaPorts(), documentRead: async () => ok(pictureDocument('cider press parts from the foundry\nplanting on the east slope by the barn')) });
        await r.start(); await rest(r);
        c.files.set(BOARD, ownFile);
        c.files.set(path, note(c).replace('---\n', `---\naio-documents: ["[[${BOARD}]]"]\n`));
        expect(await r.regenerate(path)).toMatchObject({ ok: true });
        r.stop();
        expect(note(c)).not.toContain('**Documents:**');
        expect(note(c)).not.toMatch(/page 1\b|slide 1\b/i);
    });
});

describe('the remake after a picture was made the agenda', () => {
    it('reads the topics from the picture\'s own file and keeps the tick and the person\'s own line', async () => {
        const points: string[][] = [];
        const ports: ProcessingDeps = {
            ...agendaPorts(),
            agendaPoints: async (path) => {
                const own = pictureFile(c.files.get(path) ?? '');
                const got = agendaPointsOf(pictureDocument(own?.text ?? ''));
                if (got.ok) points.push(got.value);
                return got.ok ? ok(got.value) : got;
            },
            documentRead: async (path) => ok(pictureDocument(pictureFile(c.files.get(path) ?? '')?.text ?? '')),
        };
        const c = make(ON);
        await seedMeeting(c, 1, LINES);
        const path = c.journal().rec1.notePath;
        const r = new ProcessingRuntime(c.plugin, ports);
        await r.start(); await rest(r);
        const ticked = note(c).replace('- [ ] Order the press parts', '- [x] Order the press parts') + '\nMy own line about the ladders.\n';
        c.files.set(OWN, ownFile);
        c.files.set(path, withAgendaPath(ticked, OWN)!);
        expect(await r.regenerate(path)).toMatchObject({ ok: true });
        r.stop();
        expect(points.at(-1)).toEqual(['Cider press repair', 'Spring planting', 'Insurance renewal']);
        expect(note(c)).toContain('- [x] Order the press parts');
        expect(note(c)).toContain('My own line about the ladders.');
        expect(ai.calls.filter((x) => isWhole(x.options)).at(-1)?.prompt).toContain('Insurance renewal');
    });
});
