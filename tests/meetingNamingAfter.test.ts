// @vitest-environment happy-dom
/**
 * A speaker named after the summary exists changes names and nothing else, through the real runtimes. All names are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ai = vi.hoisted(() => ({ calls: [] as string[], answer: (_o: any): any => ({ success: false }) }));
vi.mock('../src/services/llmFacade', () => ({
    pluginContext: () => ({}),
    summarizeText: async (_c: unknown, _p: string, options: any) => { ai.calls.push(options?.label ?? options?.stablePrefix?.slice(0, 40) ?? 'other'); return ai.answer(options); },
}));
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/utils/noticeUtils', async (orig) => ({ ...(await orig<object>()), noticeWithAction: vi.fn() }));
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: WHO, llm: WHO }) };
});

import type { AIOrganiserSettings } from '../src/core/settings';
import { speakersNamed } from '../src/services/meetingPipeline/people/renameInNote';
import { CHECK_HEAD } from '../src/services/prompts/meetingCheckPrompts';
import { LEVELS_HEAD } from '../src/services/prompts/meetingLevelsPrompts';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import type { PlaudRuntime } from '../src/services/plaudImport/plaudRuntime';
import { importer, launcher, model, resetModel, rest, review, seedMeeting, stubWindow, type Computer } from './helpers/meetingNamesWorld';
import { isWhole, modelReply as reply } from './helpers/wholeMeetingWorld';
import { idOf } from './helpers/testUtils';

vi.setConfig({ testTimeout: 30_000 });

const LINES: TranscriptLine[] = [
    { at: 0, speaker: 'Speaker 1', text: 'Shall we plan the hedge and the garden party today?' },
    { at: 20, speaker: 'Speaker 2', text: 'The nursery has forty hedge plants in stock until Friday.' },
    { at: 40, speaker: 'Speaker 1', text: 'Good, then the party is in the garden and not in the hall.' },
];
const FOUND = {
    understanding: { purpose: 'Plan the garden party', subjects: [] }, metadata: { title: 'Garden' }, participants: [], agenda: [], risks: [], notable_points: [], open_questions: [], deferred_items: [], actions: [],
    decisions: [{ text: 'The party is in the garden', quote: 'then the party is in the garden', source_timecodes: ['00:40'], state: 'agreed' }],
};
const TOPICS = {
    kind: 'working', title: 'Garden party plan', why: {}, in_short: [{ text: 'The party is in the garden', ids: ['D1'] }],
    topics: [{ title: 'Plants', at: '00:20', bullets: [{ lead: '', text: 'A speaker said the nursery has forty hedge plants in stock', at: '00:20' }] }],
};
/** A later reading words the same decision otherwise */
let reading: typeof FOUND = FOUND;

const running: PlaudRuntime[] = [];
const go = launcher(running);
const pathOf = (c: Computer): string => [...c.files].find(([p, t]) => !p.includes('transcript') && t.includes(`aio-meeting-id: ${idOf(1)}`))![0];
const note = (c: Computer): string => c.files.get(pathOf(c))!;

async function namedAfter(change: Partial<AIOrganiserSettings> = {}): Promise<{ c: Computer; was: string }> {
    const c = importer({ meetingNamesFirst: false, meetingSummaryStyle: 'sections', meetingNoteFunctions: true, meetingReadWhole: true, meetingLevelsLayout: true, serviceType: 'cloud', cloudServiceType: 'azure-claude', cloudModel: 'claude-sonnet-5-5' } as Partial<AIOrganiserSettings>);
    await seedMeeting(c, 1, LINES);
    const r = await go(c);
    await rest(r);
    const was = note(c);
    expect(was).toContain('A speaker said the nursery has forty hedge plants');
    Object.assign(c.settings, { meetingNamesFirst: true }, change);
    reading = { ...FOUND, decisions: [{ ...FOUND.decisions[0], text: 'The garden hosts the party' }] };
    ai.calls.length = 0;
    const v = await r.names.open(idOf(1));
    if (!v.ok) throw new Error(v.error);
    const a = await r.names.answer(idOf(1), 'named', { present: [], labels: [{ label: 'Speaker 2', person: { name: 'Rosa Vale' } }] }, v.value.basis);
    if (!a.ok) throw new Error(a.error);
    const done = await r.names.rewrite(idOf(1));
    if (!done.ok) throw new Error(done.error);
    await rest(r);
    return { c, was };
}

beforeEach(() => {
    resetModel(); review.answer = 'accept'; stubWindow(); reading = FOUND; ai.calls.length = 0;
    ai.answer = (o) => (o?.stablePrefix === CHECK_HEAD ? reply({ fixes: [], missed: [] }) : o?.stablePrefix === LEVELS_HEAD ? reply(TOPICS) : isWhole(o) ? reply(reading) : reply({ title: 'Garden', subtitle: '', sections: [] }));
    model.suggest = async () => ({ ok: true, value: [] }) as never;
});
afterEach(() => { for (const r of running.splice(0)) r.stop(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('a speaker named after the summary exists', () => {
    it('is named where the note said "a speaker" about their words', async () => {
        const { c } = await namedAfter();
        expect(note(c)).toContain('Rosa Vale said the nursery has forty hedge plants');
        expect(note(c)).not.toMatch(/A speaker said/);
    });
    it('does not have the meeting read again, so no decision stands twice', async () => {
        const { c } = await namedAfter();
        expect(ai.calls).toEqual([]);
        expect(note(c)).not.toContain('The garden hosts the party');
    });
    it('keeps the layout of the note, whatever the setting says now', async () => {
        const { c } = await namedAfter({ meetingLevelsLayout: false });
        expect(note(c)).toContain('aio-layout: levels');
    });
});

describe('"a speaker" that cannot be told', () => {
    const brief = (text: string, at: string) => ({ bottom: [{ text, at }] }) as never;
    const renames = [{ from: 'Speaker 2', to: 'Rosa Vale' }];
    const said = [{ at: 20, speaker: 'Speaker 2' }, { at: 40, speaker: 'Speaker 1' }];
    it.each([['A speaker asked a speaker to wait', '0:20'], ['A speaker asked to wait', '0:40'], ['A speaker asked to wait', '0:55']])('keeps the words: %s at %s', (text, at) => {
        expect(speakersNamed(brief(text, at), said, renames)).toEqual([]);
    });
    it.each(['We need a speaker for the hall', 'Buy a speaker system', 'Tom asked a speaker to send the list'])('keeps the words where "a speaker" is not who told the line: %s', (text) => {
        expect(speakersNamed(brief(text, '0:20'), said, renames)).toEqual([]);
    });
    it('keeps the words that also open a longer line', () => {
        const two = { bottom: [{ text: 'A speaker agreed', at: '0:20' }, { text: 'A speaker agreed to pay', at: '0:40' }] } as never;
        expect(speakersNamed(two, said, renames)).toEqual([]);
    });
    it('keeps the words when the same sentence stands for another speaker too', () => {
        const two = { bottom: [{ text: 'A speaker asked to wait', at: '0:20' }, { text: 'A speaker asked to wait', at: '0:40' }] } as never;
        expect(speakersNamed(two, said, renames)).toEqual([]);
    });
});
