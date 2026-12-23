// @vitest-environment happy-dom
/**
 * Full or brief by part in the meeting pipeline, with the real minutes service: only the model is a fake. Off, nothing of it happens and
 * a note that holds kept parts is remade as before; on, the note's choices are applied by code and no model hears them. Invented meeting.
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
import { DEFAULT_SETTINGS, migrateOldSettings, type AIOrganiserSettings } from '../src/core/settings';
import { partsOf, withParts, type StoredPart } from '../src/services/meetingPipeline/meetingParts';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { freeze, model, resetModel, seedMeeting, type Computer } from './helpers/meetingNamesWorld';
import { rest, modelReply as reply, isWhole, isGlance, firstNote as note, wholeComputer, startRuntime as start } from './helpers/wholeMeetingWorld';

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
    notable_points: [{ id: 'N1', text: 'The nursery is open on Saturday', part: 'T1' }, { id: 'N2', text: 'Last year had a band', part: 'T2' }],
    open_questions: [], deferred_items: [],
    decisions: [{ text: 'The party is in the garden', quote: 'then the party is in the garden', source_timecodes: ['00:40'], state: 'agreed', part: 'T2' }],
    actions: [
        { text: 'Order the hedge plants', owner: 'Anna', due_date: '2026-12-18', quote: "I'll order the hedge plants from the nursery", source_timecodes: ['00:20'], state: 'agreed', serves: 'S1', weight: 'main', part: 'T1' },
        { text: 'Share the photos', owner: 'Anna', quote: 'I can share the photos of last year', source_timecodes: ['01:30'], state: 'agreed', serves: '', weight: 'small', part: 'T2' },
        { text: 'Build a pond', owner: 'TBC', quote: 'somebody could build a pond one day', source_timecodes: ['01:10'], state: 'proposed', part: 'T2' },
    ],
};
const GLANCE = { title: 'Garden party', purpose: 'Plan it', core_issue: 'Plants', key_facts: [], options: [], next_steps: [] };
const TODAY = { metadata: { title: 'Garden' }, participants: [], agenda: [], risks: [], notable_points: [], open_questions: [], deferred_items: [], decisions: [], actions: [{ id: 'A1', text: "From today's way", owner: 'Anna', due_date: 'TBC', confidence: 'high' }] };

let found: object = { ...FOUND, parts: PARTS };
const usual = (_p: string, o: any) => (isWhole(o) ? reply(found) : isGlance(o) ? reply(GLANCE) : reply(TODAY));
const count = (which: (o: any) => boolean): number => ai.calls.filter((c) => which(c.options)).length;
const wholePrompts = (): string[] => ai.calls.filter((c) => isWhole(c.options)).map((c) => `${c.options?.stablePrefix ?? ''}\n${c.prompt}`);

const ON: Partial<AIOrganiserSettings> = { meetingNoteChanges: true, meetingPartCoverage: true };
const make = (over: Partial<AIOrganiserSettings> = {}): Computer => wholeComputer({ meetingNoteChanges: true, ...over });
async function run(c: Computer): Promise<ProcessingRuntime> { const r = start(c); await r.start(); await rest(r); return r; }
const plain = (t: string): string => t.replace(/aio-\w{6}/g, 'aio-').replace(/write=\S+/g, '').replace(/^aio-parts:\n(?: {2}- .*\n)*/m, '');
const choose = (c: Computer, parts: StoredPart[]): void => { const path = c.journal().rec1.notePath; c.files.set(path, withParts(note(c), parts)); };
const KEPT: StoredPart[] = [{ id: 'T1', choice: 'full', title: 'The hedge', spans: [[0, 40]] }, { id: 'T2', choice: 'brief', title: 'The party', spans: [[40, 100]] }];

beforeEach(() => {
    resetModel(); freeze(); vi.useFakeTimers({ now: Date.parse('2026-12-15T10:00:00Z'), toFake: ['Date'] });
    ai.calls = []; ai.answer = usual; found = { ...FOUND, parts: PARTS };
    model.suggest = async () => ok([{ label: 'Speaker 2', name: 'Anna', basis: 'addressed', quote: 'q', atMs: 0 }]);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('off', () => {
    it('is off by default and only true turns it on', () => {
        expect(DEFAULT_SETTINGS.meetingPartCoverage).toBe(false);
        for (const [stored, want] of [[undefined, false], ['true', false], [1, false], [true, true]] as const) {
            const o = { meetingPartCoverage: stored } as unknown as Parameters<typeof migrateOldSettings>[0];
            migrateOldSettings(o);
            expect((o as unknown as AIOrganiserSettings).meetingPartCoverage).toBe(want);
        }
    });

    it('asks for no parts, and a note that keeps parts is remade exactly as one that does not', async () => {
        for (const over of [{ meetingPartCoverage: false }, { ...ON, meetingNoteChanges: false }, { ...ON, minutesStyle: 'smart-brevity' as const }]) {
            const remade = async (withKept: boolean): Promise<string> => {
                ai.calls = [];
                const c = make(over);
                await seedMeeting(c, 1, LINES);
                const r = await run(c);
                if (withKept) choose(c, KEPT);
                const done = await r.regenerate(c.journal().rec1.notePath);
                r.stop();
                expect(done.ok).toBe(true);
                for (const p of wholePrompts()) expect(p).not.toMatch(/THE PARTS OF THE MEETING|"parts"|aio-parts|T2 brief/);
                if (withKept) expect(partsOf(note(c))).toEqual({ kind: 'valid', parts: KEPT });
                return note(c);
            };
            expect(plain(await remade(true))).toBe(plain(await remade(false)));
        }
    });

    it('adding the setting changed no digest of a note made without it', async () => {
        const c = make();
        const r = start(c);
        const digest = (): Promise<string> => (r as unknown as { digestOf: (a: unknown, w: unknown, n: unknown) => Promise<string> }).digestOf([], [], []);
        const settings = c.plugin.settings as unknown as Record<string, unknown>;
        delete settings.meetingPartCoverage;
        const before = await digest();
        settings.meetingPartCoverage = false;
        expect(await digest()).toBe(before);
        settings.meetingPartCoverage = true;
        expect(await digest()).not.toBe(before);
    });
});

describe('on', () => {
    it('asks for the parts; with nothing chosen the note is the note of a reading that never asked', async () => {
        const off = make();
        await seedMeeting(off, 1, LINES);
        (await run(off)).stop();
        const offPrompt = wholePrompts()[0];
        ai.calls = [];
        const on = make(ON);
        await seedMeeting(on, 1, LINES);
        (await run(on)).stop();
        expect(wholePrompts()[0]).toContain('THE PARTS OF THE MEETING');
        expect(offPrompt).not.toContain('THE PARTS OF THE MEETING');
        expect(plain(note(on))).toBe(plain(note(off)));
        expect(note(on)).not.toContain('aio-parts');
    });

    it('a remake with choices takes the last reading, tells the brief part in a line and keeps its commitments and decision', async () => {
        const c = make(ON);
        await seedMeeting(c, 1, LINES);
        const r = await run(c);
        const full = note(c);
        expect(full).toContain('Build a pond');
        choose(c, KEPT);
        ai.calls = [];
        const done = await r.regenerate(c.journal().rec1.notePath, undefined, { reuse: true });
        expect(done.ok).toBe(true);
        expect(count(isWhole)).toBe(0);
        const text = note(c);
        expect(text).toContain('**The party** — The party is in the garden.');
        expect(text).toContain('Order the hedge plants');
        expect(text).toContain('The nursery is open on Saturday');
        expect(text).toMatch(/The party is in the garden \(00:40\)/);
        expect(text).not.toMatch(/Last year had a band|Rain on the day|Build a pond|Share the photos/);
        // The note does not explain itself, and the kept choices stay as they were
        expect(text).not.toMatch(/[Bb]rief(?:ly)? (?:part|version)|told in (?:full|brief)/);
        expect(partsOf(text)).toEqual({ kind: 'valid', parts: KEPT });
        // Back to all full: the full note again, from the same reading
        choose(c, KEPT.map((p) => ({ ...p, choice: 'full' as const })));
        expect((await r.regenerate(c.journal().rec1.notePath, undefined, { reuse: true })).ok).toBe(true);
        r.stop();
        expect(count(isWhole)).toBe(0);
        expect(plain(note(c))).toBe(plain(full));
    });

    it('a remake that reads anew sends no choice to the model and writes the parts back against the new reading', async () => {
        const c = make(ON);
        await seedMeeting(c, 1, LINES);
        const r = await run(c);
        choose(c, KEPT);
        ai.calls = [];
        // The new reading names the parts the other way round, with its items, and moves a boundary by five seconds
        const swap = (x: { part?: string }): object => ({ ...x, part: x.part === 'T1' ? 'T2' : 'T1' });
        found = {
            ...FOUND, parts: [{ ...PARTS[1], id: 'T1', spans: [['00:45', '01:40']] }, { ...PARTS[0], id: 'T2', spans: [['00:00', '00:45']] }],
            actions: FOUND.actions.map(swap), decisions: FOUND.decisions.map(swap), risks: FOUND.risks.map(swap), notable_points: FOUND.notable_points.map(swap),
        };
        const done = await r.regenerate(c.journal().rec1.notePath);
        r.stop();
        expect(done.ok).toBe(true);
        expect(count(isWhole)).toBe(1);
        for (const p of ai.calls.map((x) => `${x.options?.stablePrefix ?? ''}\n${x.prompt}`)) expect(p).not.toMatch(/aio-parts|T2 brief|"choice"/);
        expect(partsOf(note(c))).toEqual({ kind: 'valid', parts: [
            { id: 'T2', choice: 'brief', title: 'The party', spans: [[45, 100]] },
            { id: 'T1', choice: 'full', title: 'The hedge', spans: [[0, 45]] },
        ] });
        // The party is still the part told in brief, whatever this reading calls it
        expect(note(c)).toContain('**The party** — The party is in the garden.');
        expect(note(c)).toContain('Order the hedge plants');
        expect(note(c)).toContain('The nursery is open on Saturday');
        expect(note(c)).not.toMatch(/Last year had a band|Rain on the day|Build a pond|Share the photos/);
    });

    it('a kept list that is not valid is never rewritten, and the note is told in full', async () => {
        const c = make(ON);
        await seedMeeting(c, 1, LINES);
        const r = await run(c);
        const path = c.journal().rec1.notePath;
        c.files.set(path, note(c).replace(/^---\n/, '---\naio-parts:\n  - "T1 sometimes 00:00-00:40 The hedge"\n'));
        const done = await r.regenerate(path, undefined, { reuse: true });
        r.stop();
        expect(done.ok).toBe(true);
        expect(note(c)).toContain('  - "T1 sometimes 00:00-00:40 The hedge"');
        expect(note(c)).toContain('Build a pond');
    });

    it('a failed reading keeps the choices as they were', async () => {
        const c = make(ON);
        await seedMeeting(c, 1, LINES);
        const r = await run(c);
        choose(c, KEPT);
        ai.answer = (p, o) => (isWhole(o) ? { success: false, error: 'http-500' } : usual(p, o));
        await r.regenerate(c.journal().rec1.notePath);
        r.stop();
        expect(partsOf(note(c))).toEqual({ kind: 'valid', parts: KEPT });
    });
});

describe('two remakes of one meeting at once', () => {
    it('each writes back the parts of its own reading', async () => {
        const c = make(ON);
        await seedMeeting(c, 1, LINES);
        const r = await run(c);
        choose(c, KEPT);
        const reading = (title: string) => ({ ...FOUND, parts: [{ ...PARTS[0], title }, PARTS[1]], risks: [{ text: `Rain on the day, ${title}`, part: 'T1' }] });
        const inner = r as unknown as { generate(...a: unknown[]): Promise<unknown> };
        const real = inner.generate.bind(r);
        let started = 0;
        let release = (): void => undefined;
        const secondMade = new Promise<void>((done) => { release = done; });
        let one: Promise<unknown> = Promise.resolve();
        // The first remake goes on only after the second made its text, and writes first
        inner.generate = async (...a: unknown[]) => {
            const first = ++started === 1;
            const out = await real(...a);
            if (first) await secondMade; else { release(); await one.catch(() => undefined); }
            return out;
        };
        found = reading('The hedge row');
        one = r.regenerate(c.journal().rec1.notePath);
        await vi.waitFor(() => expect(count(isWhole)).toBe(2));
        found = reading('The boundary');
        const two = r.regenerate(c.journal().rec1.notePath);
        await Promise.all([one, two]);
        r.stop();
        const text = note(c);
        expect(text).toContain('Rain on the day, The hedge row');
        expect(text).toContain('00:00-00:40 The hedge row"');
    });
});
