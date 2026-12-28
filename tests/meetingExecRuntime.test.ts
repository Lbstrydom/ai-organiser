// @vitest-environment happy-dom
/**
 * The brief layout through the pipeline (plan meeting-note-exec-layout, phase 5): the first write, the reading it is made from, the
 * remake in both directions and its refusals. The same invented meeting as `meetingExecOffPath.test.ts`.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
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

import { err, ok, type Result } from '../src/core/result';
import type { AIOrganiserSettings } from '../src/core/settings';
import { withAgendaPath } from '../src/services/meetingPipeline/agendaLink';
import { layoutGuard, parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { BRIEF_STORE_UNREADABLE, refreshFromStore, refreshYourMove, type ExecBriefStoreV1 } from '../src/services/meetingPipeline/execBriefFinish';
import { ProcessingRuntime, type NamesPort } from '../src/services/meetingPipeline/processingRuntime';
import type { NamedLines } from '../src/services/meetingPipeline/people/namesForMeeting';
import type { RelabelRequest } from '../src/services/meetingPipeline/people/relabelActions';
import { MEETING_BRIEF_HEAD } from '../src/services/prompts/meetingBriefPrompts';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { computer, freeze, model, resetModel, seedMeeting, type Computer } from './helpers/meetingNamesWorld';
import { rest, modelReply as reply, isWhole, firstNote as note, annasComputer as make, agendaPorts as ports } from './helpers/wholeMeetingWorld';
import { sha256Of as hash } from './helpers/testUtils';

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
const SECTIONS = { title: 'Garden party', subtitle: 'The party is in the garden.', sections: [] };
const BRIEF = { title: 'Garden party plan', bullets: [{ kind: 'upshot', text: 'The hall stays free on the day', ids: ['D1'] }], worth: ['N1'] };

const recorded = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/meetingExecOffPath.golden.json'), 'utf8')) as Record<string, { requests: Array<{ prompt: string }> }>;

const ON = { meetingSummaryStyle: 'sections', meetingNoteFunctions: true, meetingExecLayout: true } as Partial<AIOrganiserSettings>;
const actionSet = (text: string): unknown => parseMeetingActions(text, ['Anna'], false).lines.map((l) => [l.blockId, l.text, l.ticked]);

async function written(over: Partial<AIOrganiserSettings> = ON): Promise<{ c: Computer; r: ProcessingRuntime; path: string }> {
    const c = make(over);
    await seedMeeting(c, 1, LINES);
    const path = c.journal().rec1.notePath;
    c.files.set(path, withAgendaPath(c.files.get(path)!, 'Agendas/garden.md')!);
    const r = new ProcessingRuntime(c.plugin, ports());
    await r.start(); await rest(r);
    expect(c.journal().rec1.stage).toBe('written');
    return { c, r, path };
}

beforeEach(() => {
    resetModel(); freeze(); vi.useFakeTimers({ now: Date.parse('2026-12-15T10:00:00Z'), toFake: ['Date'] });
    ai.calls = [];
    ai.answer = (p, o) => (isWhole(o) ? reply(FOUND) : p.startsWith(MEETING_BRIEF_HEAD) ? reply(BRIEF) : o?.timeoutMs === 120_000 ? reply(SECTIONS) : reply(TODAY));
    model.suggest = async () => ok([{ label: 'Speaker 2', name: 'Anna', basis: 'addressed', quote: 'q', atMs: 0 }]);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a brief meeting note', () => {
    it('is written with its property, its marker and Next steps, from the very reading the functions make', async () => {
        const { c, r } = await written();
        r.stop();
        const text = note(c);
        expect(text).toContain('aio-layout: brief');
        expect(text).toMatch(/<!-- aio:meeting-glance layout=brief write=\S+ -->/);
        expect(text).toMatch(/^## Bottom line$/m);
        expect(text).toContain('- The hall stays free on the day\n');
        expect(text).toMatch(/^## Next steps$/m);
        expect(text).not.toMatch(/^## Actions$/m);
        expect(layoutGuard(text)).toEqual({ ok: true, value: 'brief' });
        expect(parseMeetingActions(text, ['Anna'], false).lines.map((l) => l.text)).toEqual(expect.arrayContaining(['Order the hedge plants']));
        // The reading request is the one the functions make without the layout; the glance call is replaced by the brief call
        const whole = ai.calls.filter((x) => isWhole(x.options)).map((x) => hash(x.prompt));
        const before = recorded['functions on, sections: first write'].requests.map((x) => x.prompt);
        expect(whole.length).toBeGreaterThan(0);
        for (const h of whole) expect(before).toContain(h);
        expect(ai.calls.filter((x) => x.prompt.startsWith(MEETING_BRIEF_HEAD))).toHaveLength(1);
    });
    it('stays brief on a remake, with the person\'s actions kept', async () => {
        const { c, r, path } = await written();
        const edited = note(c).replace('Call the neighbour', 'Call the neighbour on Monday');
        c.files.set(path, edited);
        const again = await r.regenerate(path);
        r.stop();
        expect(again.ok).toBe(true);
        expect(layoutGuard(note(c))).toEqual({ ok: true, value: 'brief' });
        expect(actionSet(note(c))).toEqual(actionSet(edited));
    });
    it('turns back into a classic note when the layout is turned off, with every action kept', async () => {
        const { c, r, path } = await written();
        const before = note(c).replace('Call the neighbour', 'Call the neighbour on Monday');
        c.files.set(path, before);
        c.plugin.settings.meetingExecLayout = false;
        const again = await r.regenerate(path);
        r.stop();
        expect(again.ok).toBe(true);
        const text = note(c);
        expect(text).not.toContain('aio-layout');
        expect(text).toMatch(/^## Actions$/m);
        expect(text).not.toMatch(/^## Next steps$/m);
        expect(text).not.toContain('layout=brief');
        expect(actionSet(text)).toEqual(actionSet(before));
    });
    it('a classic note becomes brief on a remake once the layout is on', async () => {
        const { c, r, path } = await written({ ...ON, meetingExecLayout: false } as Partial<AIOrganiserSettings>);
        const before = note(c).replace('Call the neighbour', 'Call the neighbour on Monday');
        c.files.set(path, before);
        expect(before).toMatch(/^## Actions$/m);
        c.plugin.settings.meetingExecLayout = true;
        const again = await r.regenerate(path);
        r.stop();
        expect(again.ok).toBe(true);
        expect(layoutGuard(note(c))).toEqual({ ok: true, value: 'brief' });
        expect(actionSet(note(c))).toEqual(actionSet(before));
    });
    it('leaves a voice note a voice note: a remake renews its summary and keeps its actions', async () => {
        const said = (summary: string) => reply({ title: 'Garden thoughts', summary, ideas: ['Plant a hedge'], actions: [{ text: 'Order the hedge plants', at: '00:20' }] });
        ai.answer = () => said('The first summary.');
        const c = make(ON);
        const { notePath } = await seedMeeting(c, 1, LINES, { kind: 'voice' });
        c.files.set(notePath, c.files.get(notePath)!.replace('aio-note-type: meeting', 'aio-note-type: voice'));
        const r = new ProcessingRuntime(c.plugin, ports());
        await r.start(); await rest(r);
        expect(c.journal().rec1.stage).toBe('written');
        const before = note(c);
        expect(before).toContain('The first summary.');
        ai.answer = () => said('The second summary.');
        const again = await r.regenerate(c.journal().rec1.notePath);
        r.stop();
        expect(again.ok).toBe(true);
        const text = note(c);
        expect(text).toContain('The second summary.');
        expect(text).not.toContain('The first summary.');
        expect(text).not.toContain('aio-layout');
        expect(text).toMatch(/^## Actions$/m);
        expect(actionSet(text)).toEqual(actionSet(before));
    });
    it('is not remade without the reading it needs, nor when its layout is unclear', async () => {
        const { c, r, path } = await written();
        const text = note(c);
        c.plugin.settings.meetingNoteFunctions = false;
        ai.calls = [];
        expect(await r.regenerate(path)).toEqual({ ok: false, error: 'meeting-brief-needs-reading' });
        c.plugin.settings.meetingNoteFunctions = true;
        c.files.set(path, text.replace('aio-layout: brief\n', ''));
        expect(await r.regenerate(path)).toEqual({ ok: false, error: 'meeting-note-layout-unclear' });
        r.stop();
        expect(ai.calls).toHaveLength(0);
        expect(note(c)).toBe(text.replace('aio-layout: brief\n', ''));
    });
});

describe('a brief call that fails (251 C4)', () => {
    const FAILED = { success: false, error: '503' };
    const briefCalls = (): number => ai.calls.filter((x) => x.prompt.startsWith(MEETING_BRIEF_HEAD)).length;
    const readings = (): number => ai.calls.filter((x) => isWhole(x.options)).length;
    /** The brief call fails this many times, then answers */
    const failing = (times: number): void => {
        const was = ai.answer;
        let left = times;
        ai.answer = (p, o) => (p.startsWith(MEETING_BRIEF_HEAD) && left-- > 0 ? FAILED : was(p, o));
    };
    it('is tried again by the queue with the reading on file, and the note gets the model\'s Bottom line', async () => {
        failing(1);
        const { c, r } = await written();
        r.stop();
        expect([briefCalls(), readings()]).toEqual([2, 1]);
        expect(note(c)).toContain('- The hall stays free on the day\n');
    });
    it('that never works ends in the note code makes alone after the queue\'s three tries, with one reading paid for', async () => {
        failing(Infinity);
        const { c, r } = await written();
        r.stop();
        expect([briefCalls(), readings()]).toEqual([3, 1]);
        expect(note(c)).toMatch(/^- 1 decided/m);
        expect(layoutGuard(note(c))).toEqual({ ok: true, value: 'brief' });
    });
    it('on a remake leaves the note as it is, and the next remake uses the reading already paid for, once', async () => {
        const { c, r, path } = await written();
        const before = note(c);
        ai.calls = [];
        failing(1);
        expect(await r.regenerate(path)).toEqual({ ok: false, error: 'plaud-process-generate-failed' });
        expect(note(c)).toBe(before);
        expect((await r.regenerate(path)).ok).toBe(true);
        expect([briefCalls(), readings()]).toEqual([2, 1]);
        // Used: a remake after that reads the meeting anew, as ever
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        expect([briefCalls(), readings()]).toEqual([3, 2]);
    });
});

describe('gate C6: a brief target needs the reading', () => {
    it('refuses, with nothing sent, when the layout is off but the conversion was refused and the reading is off', async () => {
        const { c, r, path } = await written();
        // The heading edited: the conversion back to classic is refused, so the target stays brief
        const edited = note(c).replace(/^## Next steps$/m, '## Next steps for us');
        c.files.set(path, edited);
        c.plugin.settings.meetingExecLayout = false;
        c.plugin.settings.meetingNoteFunctions = false;
        ai.calls = [];
        expect(await r.regenerate(path)).toEqual({ ok: false, error: 'meeting-brief-needs-reading' });
        r.stop();
        expect(ai.calls).toHaveLength(0);
        expect(note(c)).toBe(edited);
    });
    it('still turns back into classic when the layout is off, the conversion possible and the reading off', async () => {
        const { c, r, path } = await written();
        c.plugin.settings.meetingExecLayout = false;
        c.plugin.settings.meetingNoteFunctions = false;
        const again = await r.regenerate(path);
        r.stop();
        expect(again.ok).toBe(true);
        expect(note(c)).not.toContain('aio-layout');
    });
});

describe('the stored content of a brief note', () => {
    it('is reused only when the brief passes its validator, without fields of the classic content', async () => {
        const { isNoteContent } = await import('../src/services/meetingPipeline/processingRuntime');
        const { codeOnlyBrief } = await import('../src/services/meetingPipeline/execBrief');
        const made = codeOnlyBrief({ rows: [{ id: 'D1', kind: 'decision', text: 'The party is in the garden' }], later: [], agenda: [], header: { attendees: [], apologies: [], documents: [] }, checks: '', shape: '', reader: [] });
        if (!made.ok) throw new Error(made.error);
        const good = { kind: 'meeting', layout: 'brief', brief: made.value, actions: [{ text: 'x', owner: 'Anna' }] };
        expect(isNoteContent(JSON.parse(JSON.stringify(good)))).toBe(true);
        expect(isNoteContent({ ...good, brief: { ...made.value, v: 2 } })).toBe(false);
        expect(isNoteContent({ ...good, minutes: 'm' })).toBe(false);
        expect(isNoteContent({ ...good, layout: 'wide' })).toBe(false);
    });
});

describe('debt C3 and audit C r2: "Your move" after actions change without a remake, from the stored brief', () => {
    const bottom = (text: string): string => /## Bottom line\n([\s\S]*?)(?=\n## |<!-- \/aio:meeting-glance)/.exec(text.replace(/\r\n/g, '\n'))![1];
    const STORE = '.obsidian/plugins/x/plaud-processing';
    const unused = (): never => { throw new Error('not used when only actions move'); };
    /** The names service as the pipeline sees it, for one answer that counts: Speaker 9 is Ben */
    const ANSWER: NamedLines = { answers: ['a1'], labels: [{ label: 'Speaker 9', name: 'Ben' }], speakersSha256: 's', lines: LINES, present: [] };
    const NAMES: NamesPort = {
        on: () => false, helpsSpelling: () => false, refresh: async () => undefined, answerCounts: () => null, namesStale: () => false, notePathOf: () => null, confirmedLabels: () => [], presentAt: () => [],
        decideAgain: async () => ok({ do: 'go', named: ANSWER }), knownActions: () => ({ speakersOf: {}, filed: [], said: () => false }), keepActionNames: async () => ok(undefined),
        plan: unused, phrasePeople: unused, namesOf: unused, holdStarted: unused, decide: unused, keepReceipt: unused, keepReceiptAgain: unused, writeEnded: unused,
    };
    /** Every one of the reader's actions moved to Ben, as the names window asks for it: `moveActions`, the whole way */
    async function moveAway(c: Computer, path: string, before: string): Promise<Result<{ bottomKept?: string }>> {
        const mine = parseMeetingActions(before, ['Anna'], false).lines.filter((l) => l.ownerKind === 'mine' && !l.ticked);
        expect(mine.length).toBeGreaterThan(0);
        const request: RelabelRequest = { moves: mine.map((l) => ({ id: l.blockId!, label: 'Speaker 9', from: l.heading, to: 'Ben' })), learned: [] };
        const r = new ProcessingRuntime(c.plugin, { ...ports(), names: () => NAMES });
        await r.start(); await rest(r);
        try { return await r.moveActions(path, request); } finally { r.stop(); }
    }
    const storeOf = (s: Result<ExecBriefStoreV1 | null>): ExecBriefStoreV1 => { if (!s.ok || s.value === null) throw new Error('no store'); return s.value; };
    const mineLeft = (text: string): number => parseMeetingActions(text, ['Anna'], false).lines.filter((l) => l.ownerKind === 'mine').length;

    it('putting names in changes only names: a "Your move" line that no longer matches what is open stays', async () => {
        const { c, r, path } = await written();
        r.stop();
        expect(bottom(note(c))).toMatch(/^- Your move: /m);
        // Done since the note was written, so the line made again from the stored brief would say something else
        const before = note(c).replace('- [ ] Order the hedge plants', '- [x] Order the hedge plants').replace('Call the neighbour', 'Call Speaker 9');
        expect(before).toContain('Call Speaker 9');
        c.files.set(path, before);
        const named: NamesPort = { ...NAMES, confirmedLabels: () => [{ label: 'Speaker 9', name: 'Ben' }] };
        const world = ports();
        const actions = { ...(world.actions() as object), rekeyCandidates: () => new Set<string>(), rekeyVerified: async () => new Set<string>() } as never;
        const p = new ProcessingRuntime(c.plugin, { ...world, actions: () => actions, names: () => named });
        await p.start(); await rest(p);
        try { expect(await p.putNames(path)).toEqual({ ok: true, value: {} }); } finally { p.stop(); }
        expect(note(c)).toBe(before.replace('Call Speaker 9', 'Call Ben'));
    });

    it('the first write keeps the brief it rendered, under the write id its glance block carries', async () => {
        const { c, r } = await written();
        r.stop();
        const store = storeOf(await r.briefStore(c.journal().rec1.meetingId));
        const writeId = /aio:meeting-glance layout=brief write=(\S+)/.exec(note(c))![1];
        expect(store.briefs.map((b) => b.writeId)).toEqual([writeId]);
        expect(bottom(note(c))).toBe(`\n${store.briefs[0].brief.bottom.map((b) => `- ${b.text}\n`).join('')}${bottom(note(c)).match(/^- Your move: .*\n/m)![0]}`);
    });

    it('an untouched Bottom line is rendered again from the stored brief: no "Your move" naming an action that moved away', async () => {
        const { c, r, path } = await written();
        const before = note(c);
        expect(bottom(before)).toMatch(/^- Your move: /m);
        const done = await moveAway(c, path, before);
        r.stop();
        expect(done).toEqual({ ok: true, value: {} });
        const after = note(c);
        expect(mineLeft(after)).toBe(0);
        expect(bottom(after)).toBe(bottom(before).replace(/^- Your move: .*\n/m, ''));
    });

    // The person's own words in the Bottom line, in any form: left exactly as written, the actions still move, and the window says so
    for (const [what, edit] of [
        ['a reworded bullet', (b: string) => b.replace('- The hall stays free on the day', '- The hall stays free on the day, weather allowing')],
        ['a bullet wrapped in a comment', (b: string) => b.replace('- The hall stays free on the day', '<!-- - The hall stays free on the day -->')],
        ['an inline comment', (b: string) => b.replace('- The hall stays free on the day', '- The hall stays free on the day <!-- check -->')],
        ['a fence holding a "Your move" line', (b: string) => b.replace(/^(- Your move: .*)$/m, '$1\n```\n- Your move: Send the proposal\n```')],
    ] as const) {
        it(`${what}: a hand edit, left byte for byte, with the notice`, async () => {
            const { c, r, path } = await written();
            const edited = note(c).replace(/\r\n/g, '\n').replace(bottom(note(c)), (b) => edit(b));
            expect(edited).not.toBe(note(c).replace(/\r\n/g, '\n'));
            c.files.set(path, edited);
            const done = await moveAway(c, path, edited);
            r.stop();
            expect(done).toEqual({ ok: true, value: { bottomKept: 'edited' } });
            expect(mineLeft(note(c))).toBe(0);
            expect(bottom(note(c))).toBe(bottom(edited));
        });
    }

    it('a stored brief of another write (stale) or none at all: the Bottom line is left as it is, unchecked; the actions still move', async () => {
        const { c, r, path } = await written();
        const before = note(c);
        const id = c.journal().rec1.meetingId;
        const store = storeOf(await r.briefStore(id));
        c.hidden.set(`${STORE}/${id}.briefs.json`, JSON.stringify({ ...store, briefs: store.briefs.map((b) => ({ ...b, writeId: 'another-write' })) }));
        const stale = await moveAway(c, path, before);
        expect(stale).toEqual({ ok: true, value: { bottomKept: 'unchecked' } });
        expect(bottom(note(c))).toBe(bottom(before));
        expect(mineLeft(note(c))).toBe(0);
        // Pure: no store, an invalid one, and a block that is not whole
        expect(refreshYourMove(before, null, ['Ben'])).toEqual({ text: before, kept: 'unchecked' });
        expect(refreshYourMove(before, { ...store, briefs: store.briefs.map((b) => ({ ...b, writeId: 'x' })) }, ['Ben'])).toEqual({ text: before, kept: 'unchecked' });
        // A store that cannot be read or is not valid: the reader says so (err), and that is "unchecked" too, never a guess
        expect(refreshFromStore(before, err(BRIEF_STORE_UNREADABLE), ['Ben'])).toEqual({ text: before, kept: 'unchecked' });
        c.hidden.set(`${STORE}/${id}.briefs.json`, '{"v":1,"meetingId":"');
        expect(await r.briefStore(id)).toEqual(err(BRIEF_STORE_UNREADABLE));
        // One brief that is not valid is left out alone: the store still reads, without it
        c.hidden.set(`${STORE}/${id}.briefs.json`, JSON.stringify({ v: 1, meetingId: id, briefs: [{ writeId: 'x', brief: { v: 9 } }] }));
        expect(await r.briefStore(id)).toEqual(ok({ v: 1, meetingId: id, briefs: [] }));
        c.hidden.set(`${STORE}/${id}.briefs.json`, JSON.stringify({ v: 2, meetingId: id, briefs: [] }));
        expect(await r.briefStore(id)).toEqual(err(BRIEF_STORE_UNREADABLE));
        c.hidden.delete(`${STORE}/${id}.briefs.json`);
        expect(await r.briefStore(id)).toEqual(ok(null));
        // A classic note never gets a notice, whatever the store
        expect(refreshFromStore('# A classic note\n', err(BRIEF_STORE_UNREADABLE), ['Ben'])).toEqual({ text: '# A classic note\n' });
        const broken = before.replace('<!-- /aio:meeting-glance -->', '');
        expect(refreshYourMove(broken, store, ['Anna'])).toEqual({ text: broken, kept: 'unchecked' });
        r.stop();
    });

    it('audit C r3 M1: a fenced example glance marker before the real block is not taken for the note\'s write id', async () => {
        const { c, r, path } = await written();
        const before = note(c).replace(/\r\n/g, '\n');
        // An example block in a fence, above the real one, naming another write
        const example = '```\n<!-- aio:meeting-glance layout=brief write=example-write -->\n```\n';
        const withExample = before.replace(/^(# .*\n)/m, `$1${example}`);
        expect(withExample).not.toBe(before);
        c.files.set(path, withExample);
        const done = await moveAway(c, path, withExample);
        r.stop();
        // The real block's write id finds the stored brief: rebuilt, not "unchecked"
        expect(done).toEqual({ ok: true, value: {} });
        expect(bottom(note(c))).toBe(bottom(withExample).replace(/^- Your move: .*\n/m, ''));
        expect(note(c)).toContain(example);
    });

    it('a remake of the same talk keeps a hand-edited Bottom line (owner decision 2026-12-22), and keeps that brief for the new write', async () => {
        const { c, r, path } = await written();
        const edited = note(c).replace(/\r\n/g, '\n').replace('- The hall stays free on the day\n', '- My own words\n');
        // The edit is in the Bottom line, where a write that moves actions would leave it alone
        expect(bottom(edited)).toContain('- My own words\n');
        c.files.set(path, edited);
        const again = await r.regenerate(path);
        r.stop();
        expect(again.ok).toBe(true);
        const remade = note(c);
        expect(bottom(remade)).toContain('- My own words\n');
        const writeId = /aio:meeting-glance layout=brief write=(\S+)/.exec(remade)![1];
        const store = storeOf(await r.briefStore(c.journal().rec1.meetingId));
        expect(store.briefs[0].writeId).toBe(writeId);
        expect(store.briefs).toHaveLength(2);
        // Exactly the stored bullets and the app's own line, nothing else
        expect(store.briefs[0].brief.bottom.map((b) => b.text)).toEqual(['My own words']);
        expect(bottom(remade)).toBe('\n- My own words\n- Your move: 2 actions, the first due 18 Dec\n');
    });
});
