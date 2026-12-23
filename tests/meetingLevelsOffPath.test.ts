// @vitest-environment happy-dom
/**
 * The levels layout (`meetingLevelsLayout`) is opt-in. With it off, the classic note, the brief note and Full or brief by part make what
 * they made before it existed: the note, every request, every kept file (the reading record, the written lines, the stored briefs, the
 * journal), the digest of the inputs, the review rows, the team copy and the Word file. The fixture was recorded from c415e18e, before
 * any change for the layout: `GOLDEN=write GOLDEN_PRE_LAYOUT_BASE=<sha> npx vitest run tests/meetingLevelsOffPath.test.ts`, which
 * refuses a checkout that has the layout's code. The meeting is invented.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import JSZip from 'jszip';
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
import { en } from '../src/i18n/en';
import { generateMeetingDocx, type MeetingDocxLabels } from '../src/services/export/meetingDocxGenerator';
import { withAgendaPath } from '../src/services/meetingPipeline/agendaLink';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { emptyLedger } from '../src/services/meetingPipeline/meetingActionsLedger';
import { parseMeetingDocument } from '../src/services/meetingPipeline/meetingDocument';
import { withParts, type StoredPart } from '../src/services/meetingPipeline/meetingParts';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { buildReviewModel } from '../src/services/meetingPipeline/reviewModel';
import { buildTeamCopy } from '../src/services/meetingPipeline/teamCopy';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { MEETING_BRIEF_HEAD } from '../src/services/prompts/meetingBriefPrompts';
import { freeze, model, resetModel, seedMeeting, type Computer } from './helpers/meetingNamesWorld';
import { rest, modelReply as reply, isWhole, isGlance, firstNote as note, annasComputer as make, agendaPorts as ports } from './helpers/wholeMeetingWorld';
import { sha256Of as hash } from './helpers/testUtils';

const FIXTURE = resolve(__dirname, 'fixtures/meetingLevelsOffPath.golden.json');
const recorded = (existsSync(FIXTURE) ? JSON.parse(readFileSync(FIXTURE, 'utf8')) : {}) as Record<string, unknown>;
const SOURCE = readFileSync(resolve(__dirname, '../src/services/meetingPipeline/meetingNoteFormat.ts'), 'utf8');

export function goldenWriteAllowed(env: Record<string, string | undefined>, source: string): string | null {
    if (env.GOLDEN !== 'write') return null;
    const base = env.GOLDEN_PRE_LAYOUT_BASE ?? '';
    if (!/^[0-9a-f]{7,40}$/.test(base)) throw new Error('GOLDEN=write needs GOLDEN_PRE_LAYOUT_BASE=<the sha of the pre-layout commit checked out>');
    if (source.includes("'levels'")) throw new Error('GOLDEN=write refused: this checkout has the levels layout; record only on a base without it');
    return base;
}
const writeBase = goldenWriteAllowed(process.env, SOURCE);
function golden(name: string, value: unknown): void {
    const now = JSON.parse(JSON.stringify(value)) as unknown;
    if (writeBase !== null) { recorded._base = writeBase; recorded[name] = now; writeFileSync(FIXTURE, `${JSON.stringify(recorded, null, 1)}\n`); }
    expect(now).toEqual(recorded[name]);
}

const LINES: TranscriptLine[] = [
    { at: 0, speaker: 'Speaker 1', text: 'Shall we plan the hedge and the garden party today?' },
    { at: 20, speaker: 'Speaker 2', text: "I'll order the hedge plants from the nursery this week." },
    { at: 40, speaker: 'Speaker 1', text: 'Good, then the party is in the garden and not in the hall.' },
    { at: 70, speaker: 'Speaker 1', text: 'Perhaps somebody could build a pond one day.' },
    { at: 90, speaker: 'Speaker 2', text: 'I can share the photos of last year with the group.' },
];
const PARTS = [
    { id: 'T1', title: 'The hedge', spans: [['00:00', '00:40']], brief: 'New hedge plants are ordered.' },
    { id: 'T2', title: 'The party', spans: [['00:40', '01:40']], brief: 'The party is in the garden.' },
];
const FOUND = {
    understanding: { purpose: 'Plan the garden party', subjects: [{ id: 'S1', title: 'Hedge' }, { id: 'S2', title: 'Party' }] },
    metadata: { title: 'Garden' }, participants: [], agenda: [], risks: [{ text: 'Rain on the day', part: 'T2' }],
    notable_points: [{ id: 'N1', text: 'The nursery is open on Saturday', part: 'T1' }], open_questions: [], deferred_items: [],
    decisions: [{ text: 'The party is in the garden', quote: 'then the party is in the garden', source_timecodes: ['00:40'], state: 'agreed', made: 'here', agenda_item_ref: 2, part: 'T2' }],
    actions: [
        { text: 'Order the hedge plants', owner: 'Anna', due_date: '2026-12-18', quote: "I'll order the hedge plants from the nursery", source_timecodes: ['00:20'], state: 'agreed', serves: 'S1', result: 'Plants are ordered', weight: 'main', agenda_item_ref: 1, part: 'T1' },
        { text: 'Call the neighbour', owner: 'Ben', quote: 'words that nobody ever said', source_timecodes: ['00:30'], state: 'agreed', serves: 'S1', weight: 'main', part: 'T1' },
        { text: 'Share the photos', owner: 'Anna', quote: 'I can share the photos of last year', source_timecodes: ['01:30'], state: 'agreed', serves: '', weight: 'small', part: 'T2' },
        { text: 'Build a pond', owner: 'TBC', quote: 'somebody could build a pond one day', source_timecodes: ['01:10'], state: 'proposed', part: 'T2' },
    ],
};
const TODAY = { metadata: { title: 'Garden' }, participants: [], agenda: [], risks: [], notable_points: [], open_questions: [], deferred_items: [], decisions: [], actions: [{ id: 'A1', text: "From today's way", owner: 'Anna', due_date: 'TBC', confidence: 'high' }] };
const SECTIONS = { title: 'Garden party', subtitle: 'The party is in the garden.', sections: [] };
const BRIEF = { title: 'Garden party plan', bullets: [{ kind: 'upshot', text: 'The hall stays free on the day', ids: ['D1'] }], worth: ['N1'] };
const KEPT: StoredPart[] = [{ id: 'T1', choice: 'full', title: 'The hedge', spans: [[0, 40]] }, { id: 'T2', choice: 'brief', title: 'The party', spans: [[40, 100]] }];

const t = en.meetingPipeline;
const LABELS: MeetingDocxLabels = {
    sections: {
        glance: t.wordGlance, actions: t.wordActions, minutes: t.wordMinutes, summary: t.wordSummary, ideas: t.wordIdeas,
        bottom: t.wordBottomLine, decided: t.wordDecided, open: t.wordStillOpen, next: t.wordNextSteps, agenda: t.wordAgenda, worth: t.wordWorthKnowing, added: t.wordAddedSince,
        inShort: t.wordInShort, changes: t.wordChanges, topics: t.wordTopics, questions: t.wordQuestions, asked: t.wordAsked, meaning: t.wordMeaning, terms: t.wordTerms,
    },
    action: t.wordAction, owner: t.wordOwner, due: t.wordDue, status: t.wordStatus, done: t.wordDone, open: t.wordOpen, unassigned: t.wordUnassigned, why: t.wordWhy, dateNeeded: t.wordDateNeeded,
    formatDate: (iso) => `<${iso}>`,
};

/** What the readers of a written note give: review rows, team copy and the Word file */
async function readers(text: string): Promise<unknown> {
    const parsed = parseMeetingActions(text, ['Anna'], false);
    const review = await buildReviewModel([{ notePath: 'n.md', title: 'Garden', recorded: '2026-12-15', meetingId: 'm1', voice: false, parsed }], emptyLedger(), []);
    const doc = parseMeetingDocument(text, { kind: 'meeting', basename: 'Garden', myNames: ['Anna'] });
    let word = '';
    if (doc.ok) {
        const file = await generateMeetingDocx(doc.value, { labels: LABELS });
        if (file.ok) word = hash(await (await JSZip.loadAsync(file.value)).file('word/document.xml')!.async('string'));
    }
    return { review, copy: buildTeamCopy(text, ['Anna'], false), doc, word };
}

/** One step of a case: the note, what was sent, every file kept, the digest and the readers */
async function step(c: Computer, r: ProcessingRuntime, target: 'classic' | 'brief'): Promise<unknown> {
    const text = note(c);
    const calls = ai.calls.map(({ prompt, options }) => {
        const { signal: _s, stablePrefix, ...o } = (options ?? {}) as Record<string, unknown>;
        return { prompt: hash(prompt), prefix: hash(String(stablePrefix ?? '')), options: o };
    });
    ai.calls = [];
    // Which lines the app wrote is kept for every layout since the result window exists, so it says nothing about this setting.
    const kept = Object.fromEntries([...c.hidden.entries()].filter(([p]) => !p.endsWith('.lines.json')).sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, v]) => [p, hash(v)]));
    const digest = await (r as unknown as { inputsDigest(e: unknown, s: AbortSignal, n: string, l: string): Promise<string> }).inputsDigest(c.journal().rec1, new AbortController().signal, text, target);
    return { note: text, calls, kept, digest, ...(await readers(text) as object) };
}

beforeEach(() => {
    resetModel(); freeze(); vi.useFakeTimers({ now: Date.parse('2026-12-15T10:00:00Z'), toFake: ['Date'] });
    ai.calls = [];
    ai.answer = (p, o) => (isWhole(o) ? reply({ ...FOUND, parts: PARTS }) : p.startsWith(MEETING_BRIEF_HEAD) ? reply(BRIEF) : isGlance(o) ? reply(SECTIONS) : reply(TODAY));
    model.suggest = async () => ok([{ label: 'Speaker 2', name: 'Anna', basis: 'addressed', quote: 'q', atMs: 0 }]);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const BASE = { meetingSummaryStyle: 'sections', meetingNoteFunctions: true } as Partial<AIOrganiserSettings>;
const CASES: Array<[string, Partial<AIOrganiserSettings>, boolean]> = [
    ['classic', BASE, false],
    ['brief', { ...BASE, meetingExecLayout: true }, false],
    ['classic with parts', { ...BASE, meetingNoteChanges: true, meetingPartCoverage: true }, true],
    ['brief with parts', { ...BASE, meetingNoteChanges: true, meetingPartCoverage: true, meetingExecLayout: true }, true],
];

describe('the golden is recorded only from code without the layout', () => {
    it('refuses to write without an explicit pre-layout base, or from a checkout with the layout', () => {
        expect(goldenWriteAllowed({}, '')).toBeNull();
        expect(() => goldenWriteAllowed({ GOLDEN: 'write' }, '')).toThrow(/GOLDEN_PRE_LAYOUT_BASE/);
        expect(() => goldenWriteAllowed({ GOLDEN: 'write', GOLDEN_PRE_LAYOUT_BASE: 'c415e18e' }, "type Layout = 'levels'")).toThrow(/refused/);
        expect(recorded._base).toMatch(/^[0-9a-f]{7,40}$/);
    });
});

describe('levels layout off: notes, requests, kept files and readers are as before', () => {
    for (const [name, over, parts] of CASES) {
        it(`writes and remakes as before: ${name}`, async () => {
            const c = make(over);
            await seedMeeting(c, 1, LINES);
            const path = c.journal().rec1.notePath;
            c.files.set(path, withAgendaPath(c.files.get(path)!, 'Agendas/garden.md')!);
            const r = new ProcessingRuntime(c.plugin, ports());
            await r.start(); await rest(r);
            expect(c.journal().rec1.stage).toBe('written');
            const target = over.meetingExecLayout ? 'brief' as const : 'classic' as const;
            golden(`${name}: first write`, await step(c, r, target));

            if (parts) c.files.set(path, withParts(note(c), KEPT));
            expect((await r.regenerate(path)).ok).toBe(true);
            golden(`${name}: remake untouched`, await step(c, r, target));

            c.files.set(path, note(c).replace('Call the neighbour', 'Call the neighbour on Monday'));
            expect((await r.regenerate(path)).ok).toBe(true);
            golden(`${name}: remake edited`, await step(c, r, target));

            if (target === 'brief') {
                c.plugin.settings.meetingExecLayout = false;
                expect((await r.regenerate(path)).ok).toBe(true);
                golden(`${name}: back to classic`, await step(c, r, 'classic'));
            }
            r.stop();
        });
    }
});
