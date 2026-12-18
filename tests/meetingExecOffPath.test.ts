// @vitest-environment happy-dom
/**
 * The brief layout for meeting notes (`meetingExecLayout`) is opt-in. With it off, a meeting note, every request the pipeline makes for
 * it and every reading of its Actions section are what they were before the layout existed. The fixture was written by the code of
 * 0babc4ee (main at 5cb63c17 plus this test), before any change for the layout, in a detached worktree of that commit with this file
 * copied in: `GOLDEN=write GOLDEN_PRE_LAYOUT_BASE=<sha> npx vitest run tests/meetingExecOffPath.test.ts`. The write refuses a checkout
 * that has the layout's code, so the oracle can never be re-recorded from the code it judges. The meeting is invented.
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
/** A source of the brief layout: present in every checkout that has the layout's code. */
const LAYOUT_SOURCE = resolve(__dirname, '../src/services/meetingPipeline/meetingNoteFormat.ts');
/**
 * Whether this run may record the golden: only with `GOLDEN=write`, an explicit pre-layout base (`GOLDEN_PRE_LAYOUT_BASE=<sha>`, kept in
 * the fixture), and a checkout without the layout's code. Anything else that asks to write throws.
 */
export function goldenWriteAllowed(env: Record<string, string | undefined>, source: string): string | null {
    if (env.GOLDEN !== 'write') return null;
    const base = env.GOLDEN_PRE_LAYOUT_BASE ?? '';
    if (!/^[0-9a-f]{7,40}$/.test(base)) throw new Error('GOLDEN=write needs GOLDEN_PRE_LAYOUT_BASE=<the sha of the pre-layout commit checked out>');
    if (source.includes('NEXT_STEPS_HEADING')) throw new Error('GOLDEN=write refused: this checkout has the brief layout; record only on a base without it');
    return base;
}
const writeBase = goldenWriteAllowed(process.env, readFileSync(LAYOUT_SOURCE, 'utf8'));
function golden(name: string, value: unknown, write = true): void {
    const now = JSON.parse(JSON.stringify(value)) as unknown;
    if (writeBase !== null && write) { recorded._base = writeBase; recorded[name] = now; writeFileSync(FIXTURE, `${JSON.stringify(recorded, null, 1)}\n`); }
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

/** The lines of the last write as the pipeline kept them (`<meeting>.written.json`): what the remake's untouched check compares with. */
function writtenOf(c: Computer): Array<{ person: string; line: string }> {
    const kept = [...c.hidden.entries()].filter(([p]) => p.endsWith('.written.json'));
    expect(kept).toHaveLength(1);
    return (JSON.parse(kept[0][1]) as { lines: Array<{ person: string; line: string }> }).lines.map((l) => ({ person: l.person, line: l.line }));
}

/** What each reader of the Actions heading makes of a note: the sites the layout's heading seam replaces. */
function readings(text: string, written: Array<{ person: string; line: string }>): unknown {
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
        // The real lines as written, so the untouched-or-kept decision of the remake is part of the oracle
        writtenLines: written.length,
        untouched: hash(untouchedActions(text, ['Anna'], new Set(), written) ?? 'null'),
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

/** name, settings, and the recorded case it must equal (a case with the layout wanted but a prerequisite off is never recorded itself) */
const CASES: Array<[string, Partial<AIOrganiserSettings>, string?]> = [
    ['functions on, sections', { meetingSummaryStyle: 'sections', meetingNoteFunctions: true }],
    ['functions on, classic', { meetingSummaryStyle: 'classic', meetingNoteFunctions: true }],
    ['functions off, sections', { meetingSummaryStyle: 'sections', meetingNoteFunctions: false }],
    ['layout on, functions off', { meetingSummaryStyle: 'sections', meetingNoteFunctions: false, meetingExecLayout: true } as Partial<AIOrganiserSettings>, 'functions off, sections'],
];

describe('the golden is recorded only from code without the layout', () => {
    it('refuses to write without an explicit pre-layout base, or from a checkout with the layout', () => {
        expect(goldenWriteAllowed({}, '')).toBeNull();
        expect(() => goldenWriteAllowed({ GOLDEN: 'write' }, '')).toThrow(/GOLDEN_PRE_LAYOUT_BASE/);
        expect(() => goldenWriteAllowed({ GOLDEN: 'write', GOLDEN_PRE_LAYOUT_BASE: 'main' }, '')).toThrow(/GOLDEN_PRE_LAYOUT_BASE/);
        expect(() => goldenWriteAllowed({ GOLDEN: 'write', GOLDEN_PRE_LAYOUT_BASE: '0babc4ee' }, readFileSync(LAYOUT_SOURCE, 'utf8'))).toThrow(/refused/);
        expect(goldenWriteAllowed({ GOLDEN: 'write', GOLDEN_PRE_LAYOUT_BASE: '0babc4ee' }, 'export const ACTIONS_HEADING = 1;')).toBe('0babc4ee');
        expect(recorded._base).toMatch(/^[0-9a-f]{7,40}$/);
    });
});

describe('brief layout off: notes, requests and the Actions readers are as before', () => {
    for (const [name, over, as] of CASES) {
        const key = as ?? name;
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
            golden(`${key}: first write`, { note: first, requests: requests(), readings: readings(first, writtenOf(c)) }, as === undefined);

            // A remake of the untouched note takes the new list
            ai.calls = [];
            const again = await r.regenerate(path);
            expect(again.ok).toBe(true);
            const remade = note(c);
            golden(`${key}: remake untouched`, { note: remade, requests: requests(), readings: readings(remade, writtenOf(c)) }, as === undefined);

            // A remake of a note the person changed keeps the section
            c.files.set(path, remade.replace('Call the neighbour', 'Call the neighbour on Monday'));
            ai.calls = [];
            const kept = await r.regenerate(path);
            r.stop();
            expect(kept.ok).toBe(true);
            const edited = note(c);
            golden(`${key}: remake edited`, { note: edited, requests: requests(), readings: readings(edited, writtenOf(c)) }, as === undefined);
        });
    }
});
