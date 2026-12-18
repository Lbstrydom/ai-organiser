// @vitest-environment happy-dom
/**
 * The brief layout for meeting notes (`meetingExecLayout`) is opt-in. With it off, a meeting note, every request the pipeline makes for
 * it and every reading of its Actions section are what they were before the layout existed. The fixture was written by the code of
 * c05d54dc (fix/notes-remake-placement), before any change for the layout: `GOLDEN=write npx vitest run tests/meetingExecOffPath.test.ts`.
 * Capture again ONLY on a base without the layout's changes. The meeting is invented.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
import { actionsHeadingLine, actionsSection, moveActions, parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { lintMeetingNote } from '../src/services/meetingPipeline/meetingNoteFormat';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { swapActions, untouchedActions, withoutGuidance } from '../src/services/meetingPipeline/remakeActions';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { linesAsWritten } from '../src/services/meetingPipeline/writtenActions';
import { reviewButtonLine } from '../src/ui/meetingActionsButton';
import { computer, freeze, model, resetModel, seedMeeting, type Computer } from './helpers/meetingNamesWorld';

const FIXTURE = resolve(__dirname, 'fixtures/meetingExecOffPath.golden.json');
const recorded = (existsSync(FIXTURE) ? JSON.parse(readFileSync(FIXTURE, 'utf8')) : {}) as Record<string, unknown>;
function golden(name: string, value: unknown): void {
    const now = JSON.parse(JSON.stringify(value)) as unknown;
    if (process.env.GOLDEN === 'write') { recorded[name] = now; writeFileSync(FIXTURE, `${JSON.stringify(recorded, null, 1)}\n`); }
    expect(now).toEqual(recorded[name]);
}
const hash = (s: string): string => createHash('sha256').update(s).digest('hex');

const LINES: TranscriptLine[] = [
    { at: 0, speaker: 'Speaker 1', text: 'Shall we plan the hedge and the garden party today?' },
    { at: 20, speaker: 'Speaker 2', text: "I'll order the hedge plants from the nursery this week." },
    { at: 40, speaker: 'Speaker 1', text: 'Good, then the party is in the garden and not in the hall.' },
    { at: 70, speaker: 'Speaker 1', text: 'Perhaps somebody could build a pond one day.' },
    { at: 90, speaker: 'Speaker 2', text: 'I can share the photos of last year with the group.' },
];
const REST = { metadata: { title: 'Garden' }, participants: [], agenda: [], risks: [], notable_points: [{ id: 'N1', text: 'The nursery is open on Saturday' }], open_questions: [], deferred_items: [] };
const FOUND = {
    understanding: { purpose: 'Plan the garden party', subjects: [{ id: 'S1', title: 'Hedge' }] }, ...REST,
    decisions: [{ text: 'The party is in the garden', quote: 'then the party is in the garden', source_timecodes: ['00:40'], state: 'agreed', made: 'here', agenda_item_ref: 2 }],
    actions: [
        { text: 'Order the hedge plants', owner: 'Anna', due_date: '2026-12-18', quote: "I'll order the hedge plants from the nursery", source_timecodes: ['00:20'], state: 'agreed', serves: 'S1', result: 'Plants are ordered', weight: 'main', agenda_item_ref: 1 },
        { text: 'Call the neighbour', owner: 'Ben', quote: 'words that nobody ever said', source_timecodes: ['00:30'], state: 'agreed', serves: 'S1', weight: 'main' },
        { text: 'Share the photos', owner: 'Anna', quote: 'I can share the photos of last year', source_timecodes: ['01:30'], state: 'agreed', serves: '', weight: 'small' },
        { text: 'Build a pond', owner: 'TBC', quote: 'somebody could build a pond one day', source_timecodes: ['01:10'], state: 'proposed' },
    ],
};
const TODAY = { ...REST, decisions: [], actions: [{ id: 'A1', text: "From today's way", owner: 'Anna', due_date: 'TBC', confidence: 'high' }] };
const GLANCE = { title: 'Garden party', purpose: 'Plan it', core_issue: 'Plants', key_facts: [], options: [], next_steps: [] };
const SECTIONS = { title: 'Garden party', subtitle: 'The party is in the garden.', sections: [] };

const isWhole = (o: any): boolean => o?.label === 'minutes-whole';
const isGlance = (o: any): boolean => o?.timeoutMs === 120_000;
const reply = (v: unknown) => ({ success: true, content: JSON.stringify(v) });

const note = (c: Computer): string => c.files.get(c.journal().rec1.notePath)!;
const make = (over: Partial<AIOrganiserSettings>): Computer => computer('alpha', { serviceType: 'cloud', cloudServiceType: 'azure-claude', cloudModel: 'claude-sonnet-5-5', meetingNameSpeakers: true, meetingReadWhole: true, meetingMyNames: ['Anna'], ...over } as Partial<AIOrganiserSettings>);
const ports = () => ({
    actions: () => ({ decided: async () => ({ ok: true, value: new Set<string>() }), relabel: async (_: string, edit: (d: unknown) => Promise<{ result: unknown }>) => (await edit({ ok: true, value: () => new Set<string>() })).result }) as never,
    plaudLedger: () => ({ v: 1, entries: {}, pending: {} }) as never, sidecarFolder: () => 'AI-Organiser/Transcripts/Plaud', importFolder: () => '0 Inbox', ownsImport: () => true, emit: () => undefined,
    agendaPoints: async () => ok(['Hedge', 'Party place', 'Parking']),
});
async function rest(r: ProcessingRuntime): Promise<void> { for (let i = 0; i < 12; i++) { await r.whenIdle(); await new Promise((f) => setTimeout(f, 0)); } }

/** Every request, as hashes of what is sent and the options without the abort signal. */
const requests = (): unknown[] => ai.calls.map(({ prompt, options }) => {
    const { signal: _s, stablePrefix, ...o } = (options ?? {}) as Record<string, unknown>;
    return { prompt: hash(prompt), chars: prompt.length, prefix: hash(String(stablePrefix ?? '')), options: o };
});

/** What each reader of the Actions heading makes of a note: the sites the layout's heading seam replaces. */
function readings(text: string): unknown {
    const section = actionsSection(text);
    const parsed = parseMeetingActions(text, ['Anna'], false);
    const owned = section === null ? null : text.slice(text.indexOf('## Actions'), text.indexOf('<!-- aio:meeting-minutes'));
    const firstId = parsed.lines.find((l) => l.blockId)?.blockId;
    return {
        section: section === null ? null : { first: section.first, lines: section.lines.length },
        parsed: { lines: parsed.lines, duplicateIds: [...parsed.duplicateIds] },
        headingLine: actionsHeadingLine(text),
        buttonLine: reviewButtonLine(text),
        lint: lintMeetingNote(text),
        guidanceKept: withoutGuidance(text) === text,
        swapSelf: owned === null ? null : hash(swapActions(text, owned, text) ?? 'null'),
        untouched: hash(untouchedActions(text, ['Anna'], new Set(), parsed.lines.map((l) => ({ person: l.heading, line: '' }))) ?? 'null'),
        moved: firstId === undefined ? null : hash(moveActions(text, new Map([[firstId, 'Ben']]), 'Anna') ?? 'null'),
        written: linesAsWritten(text, [{ text: 'Order the hedge plants', owner: 'Anna', due: '2026-12-18', at: '00:20', evidence: { state: 'agreed', ownerGround: 'promised' } as never }], ['Anna']),
    };
}

beforeEach(() => {
    resetModel(); freeze(); vi.useFakeTimers({ now: Date.parse('2026-12-15T10:00:00Z'), toFake: ['Date'] });
    ai.calls = [];
    ai.answer = (_p, o) => (isWhole(o) ? reply(FOUND) : isGlance(o) ? reply(SECTIONS) : reply(TODAY));
    model.suggest = async () => ok([{ label: 'Speaker 2', name: 'Anna', basis: 'addressed', quote: 'q', atMs: 0 }]);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const CASES: Array<[string, Partial<AIOrganiserSettings>]> = [
    ['functions on, sections', { meetingSummaryStyle: 'sections', meetingNoteFunctions: true }],
    ['functions on, classic', { meetingSummaryStyle: 'classic', meetingNoteFunctions: true }],
    ['functions off, sections', { meetingSummaryStyle: 'sections', meetingNoteFunctions: false }],
];

describe('brief layout off: notes, requests and the Actions readers are as before', () => {
    for (const [name, over] of CASES) {
        it(`writes, remakes and reads a note as before: ${name}`, async () => {
            if (over.meetingSummaryStyle === 'classic') ai.answer = (_p, o) => (isWhole(o) ? reply(FOUND) : isGlance(o) ? reply(GLANCE) : reply(TODAY));
            const c = make(over);
            await seedMeeting(c, 1, LINES);
            const path = c.journal().rec1.notePath;
            c.files.set(path, withAgendaPath(c.files.get(path)!, 'Agendas/garden.md')!);
            const r = new ProcessingRuntime(c.plugin, ports());
            await r.start(); await rest(r);
            expect(c.journal().rec1.stage).toBe('written');
            const first = note(c);
            golden(`${name}: first write`, { note: first, requests: requests(), readings: readings(first) });

            // A remake of the untouched note takes the new list
            ai.calls = [];
            const again = await r.regenerate(path);
            expect(again.ok).toBe(true);
            const remade = note(c);
            golden(`${name}: remake untouched`, { note: remade, requests: requests(), readings: readings(remade) });

            // A remake of a note the person changed keeps the section
            c.files.set(path, remade.replace('Call the neighbour', 'Call the neighbour on Monday'));
            ai.calls = [];
            const kept = await r.regenerate(path);
            r.stop();
            expect(kept.ok).toBe(true);
            const edited = note(c);
            golden(`${name}: remake edited`, { note: edited, requests: requests(), readings: readings(edited) });
        });
    }
});
