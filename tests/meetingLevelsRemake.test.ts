// @vitest-environment happy-dom
/**
 * The layouts in levels through the pipeline: the first write, a remake of the same talk, the switch of kind and back (invariants 12, 13).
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
import { ACTIONS_CHANGED } from '../src/services/meetingPipeline/meetingActionsService';
import type { AIOrganiserSettings } from '../src/core/settings';
import { withAgendaPath } from '../src/services/meetingPipeline/agendaLink';
import { layoutGuard, parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { ProcessingRuntime, type NamesPort } from '../src/services/meetingPipeline/processingRuntime';
import { isOrderTwo } from '../src/services/meetingPipeline/meetingNoteOrder';
import { ACTIONS_GUIDANCE } from '../src/services/meetingPipeline/meetingNoteFormat';
import type { NamedLines } from '../src/services/meetingPipeline/people/namesForMeeting';
import type { RelabelRequest } from '../src/services/meetingPipeline/people/relabelActions';
import { CHECK_HEAD } from '../src/services/prompts/meetingCheckPrompts';
import { MEETING_BRIEF_HEAD } from '../src/services/prompts/meetingBriefPrompts';
import { LEVELS_HEAD } from '../src/services/prompts/meetingLevelsPrompts';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { computer, freeze, model, resetModel, seedMeeting, type Computer } from './helpers/meetingNamesWorld';
import { rest, modelReply as reply, isWhole, firstNote as note, annasComputer as make, agendaPorts as ports } from './helpers/wholeMeetingWorld';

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

const ON = { meetingSummaryStyle: 'sections', meetingNoteFunctions: true, meetingLevelsLayout: true } as Partial<AIOrganiserSettings>;
const lines = (text: string): unknown => parseMeetingActions(text, ['Anna'], false).lines.map((l) => [l.blockId, l.text, l.ticked]);
const ids = (text: string): unknown => parseMeetingActions(text, ['Anna'], false).lines.map((l) => l.blockId).sort();
const TOPICS = {
    kind: 'working', title: 'Garden party plan', why: {},
    in_short: [{ text: 'The party is in the garden', ids: ['D1'] }],
    topics: [
        { title: 'The pond', at: '01:10', bullets: [{ text: 'Somebody could perhaps build a pond one day', at: '01:10' }] },
        { title: 'Planning', at: '00:00', bullets: [{ text: 'The group asked whether to plan the hedge and garden party today', at: '00:00' }] },
    ],
};
let topics: object = TOPICS;

async function written(over: Partial<AIOrganiserSettings> = ON): Promise<{ c: Computer; r: ProcessingRuntime; path: string }> {
    const c = make(over);
    await seedMeeting(c, 1, LINES);
    const path = c.journal().rec1.notePath;
    const r = new ProcessingRuntime(c.plugin, ports());
    await r.start(); await rest(r);
    expect(c.journal().rec1.stage).toBe('written');
    return { c, r, path };
}

beforeEach(() => {
    resetModel(); freeze(); vi.useFakeTimers({ now: Date.parse('2026-12-15T10:00:00Z'), toFake: ['Date'] });
    ai.calls = []; topics = TOPICS;
    ai.answer = (p, o) => (o?.stablePrefix === CHECK_HEAD ? reply({ fixes: [], missed: [] }) : o?.stablePrefix === LEVELS_HEAD ? reply(topics) : isWhole(o) ? reply(FOUND) : o?.timeoutMs === 120_000 ? reply(SECTIONS) : reply(TODAY));
    model.suggest = async () => ok([{ label: 'Speaker 2', name: 'Anna', basis: 'addressed', quote: 'q', atMs: 0 }]);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a meeting note in levels', () => {
    it('asks again for the topics only while the consent still holds', async () => {
        const c = make(ON);
        await seedMeeting(c, 1, LINES);
        const usual = ai.answer;
        // The first reply ran out of room, which would be asked again; meanwhile the person withdraws the consent
        ai.answer = (p, o) => {
            if (o?.stablePrefix !== LEVELS_HEAD) return usual(p, o);
            c.plugin.settings.plaudAutoProcessConsent = null;
            return { success: true, content: '{', truncated: true };
        };
        const r = new ProcessingRuntime(c.plugin, ports());
        await r.start(); await rest(r);
        r.stop();
        expect(ai.calls.filter((x) => x.options?.stablePrefix === LEVELS_HEAD)).toHaveLength(1);
        expect(c.journal().rec1.stage).not.toBe('written');
    });
    it('is written with its sections and topics', async () => {
        const { c, r } = await written();
        r.stop();
        const text = note(c);
        expect(layoutGuard(text)).toEqual({ ok: true, value: 'levels' });
        expect(text).toMatch(/^## In short$/m);
        expect(text).toContain('The pond');
        expect(text).toContain('Planning');
    });

    it('a remake of the same talk keeps the person\'s edits, and a topic they took out stays out', async () => {
        const { c, r, path } = await written();
        const before = note(c);
        const out = before.split('\n');
        const at = out.findIndex((l) => l.startsWith('> [!') && l.includes('Planning'));
        let end = at; while (end < out.length && out[end].startsWith('>')) end++;
        out.splice(at, end - at);
        const edited = out.join('\n').replace('- The party is in the garden', '- The party is in our garden').replace('could perhaps build a pond', 'could perhaps dig a pond');
        c.files.set(path, edited);
        const again = await r.regenerate(path);
        r.stop();
        expect(again.ok).toBe(true);
        const text = note(c);
        expect(text).toContain('The party is in our garden');
        expect(text).toContain('dig a pond');
        expect(text).not.toContain('build a pond one day');
        expect(text).not.toMatch(/^> \[!\S+ Planning/m);
        expect(text.split('(00:40)')).toHaveLength(2);
        expect(text.split('(01:10)').length).toBeLessThanOrEqual(3);
    });

    it('switches to information and back with the same block ids and the ticked action kept', async () => {
        const { c, r, path } = await written();
        const before = note(c).replace(/- \[ \] (.*hedge plants)/, '- [x] $1');
        expect(before).toMatch(/- \[x\]/);
        c.files.set(path, before);
        topics = { ...TOPICS, kind: 'information' };
        expect((await r.regenerate(path, undefined, { reuse: true, kind: 'info' })).ok).toBe(true);
        const info = note(c);
        expect(layoutGuard(info)).toEqual({ ok: true, value: 'info' });
        expect(info).toMatch(/^## Asked of you$/m);
        expect(info).not.toMatch(/^## (Decided|Still open|Actions)$/m);
        expect(lines(info)).toEqual(lines(before));
        topics = TOPICS;
        expect((await r.regenerate(path, undefined, { reuse: true, kind: 'levels' })).ok).toBe(true);
        r.stop();
        const back = note(c);
        expect(layoutGuard(back)).toEqual({ ok: true, value: 'levels' });
        expect(isOrderTwo(back)).toBe(true);
        expect(back).not.toMatch(/^## Actions$/m);
        expect(ids(back)).toEqual(ids(before));
        expect(back).toMatch(/- \[x\].*hedge plants/);
    });

    it('an information note keeps its kind at a remake, and an older classic note can become one', async () => {
        topics = { ...TOPICS, kind: 'information' };
        ai.answer = ((was) => (p: string, o: any) => (isWhole(o) && o?.stablePrefix !== CHECK_HEAD && o?.stablePrefix !== LEVELS_HEAD ? reply({ ...FOUND, decisions: [], actions: [] }) : was(p, o)))(ai.answer);
        const { c, r, path } = await written({ ...ON, meetingLevelsLayout: false } as Partial<AIOrganiserSettings>);
        c.plugin.settings.meetingLevelsLayout = true;
        const first = await r.regenerate(path);
        expect(first).toMatchObject({ ok: true });
        expect(layoutGuard(note(c))).toEqual({ ok: true, value: 'info' });
        expect(note(c)).not.toMatch(/^## (Actions|Asked of you)$/m);
        const second = await r.regenerate(path);
        r.stop();
        expect(second).toMatchObject({ ok: true });
        expect(layoutGuard(note(c))).toEqual({ ok: true, value: 'info' });
    });

    it('an information note that asked nothing gets the working meeting own actions heading at the switch', async () => {
        topics = { ...TOPICS, kind: 'information' };
        const found = ai.answer;
        ai.answer = (p: string, o: any) => (isWhole(o) && o?.stablePrefix !== CHECK_HEAD && o?.stablePrefix !== LEVELS_HEAD ? reply({ ...FOUND, decisions: [], actions: [] }) : found(p, o));
        const { c, r, path } = await written();
        expect(layoutGuard(note(c))).toEqual({ ok: true, value: 'info' });
        topics = TOPICS;
        ai.answer = found;
        const again = await r.regenerate(path, undefined, { kind: 'levels' });
        r.stop();
        expect(again).toMatchObject({ ok: true });
        expect(layoutGuard(note(c))).toEqual({ ok: true, value: 'levels' });
        // Nothing to act on: order two leaves the empty parts out
        expect(note(c)).not.toMatch(/^## (Actions|Your actions|Needs an owner|Other people's actions)$/m);
        expect(note(c)).not.toContain('## Asked of you');
        // The talk is not read again for a change of kind, so the switch adds no action
        expect(note(c)).not.toContain('Order the hedge plants');
    });

    it('turns back into a classic note when the setting is off, with every action kept', async () => {
        const { c, r, path } = await written();
        // The action line itself: a topic says the same words earlier in the note
        const before = note(c).replace(/^(- \[ \] .*)Call the neighbour/m, '$1Call the neighbour on Monday');
        expect(before).not.toBe(note(c));
        c.files.set(path, before);
        c.plugin.settings.meetingLevelsLayout = false;
        const again = await r.regenerate(path);
        r.stop();
        expect(again.ok).toBe(true);
        expect(note(c)).not.toContain('aio-layout');
        expect(note(c)).not.toContain('## In short');
        expect(lines(note(c))).toEqual(lines(before));
    });
});

describe('a remake that could not be written because actions changed', () => {
    it.each([['a note in levels', ON], ['a short note that becomes one in levels', { ...ON, meetingLevelsLayout: false, meetingExecLayout: true }]] as const)('is written on the next try without asking the model again: %s', async (_name, first) => {
        const usual = ai.answer;
        ai.answer = (p, o) => (p.startsWith(MEETING_BRIEF_HEAD) ? reply({ title: 'Garden party plan', bullets: [{ kind: 'upshot', text: 'The hall stays free on the day', ids: ['D1'] }], worth: ['N1'] }) : usual(p, o));
        const { c, r, path } = await written(first);
        c.plugin.settings.meetingLevelsLayout = true;
        let refuse = 1;
        const deps = (r as unknown as { deps: { actions: () => unknown; names: () => unknown } }).deps;
        deps.actions = () => ({
            decided: async () => ok(new Set<string>()), rekeyCandidates: () => new Set<string>(), rekeyVerified: async () => new Set<string>(),
            relabel: async (_: string, edit: (d: unknown) => Promise<{ result: unknown }>) => (refuse-- > 0 ? err(ACTIONS_CHANGED) : (await edit({ ok: true, value: () => new Set<string>() })).result),
        });
        const answer = { answers: ['a1'], labels: [{ label: 'Speaker 2', name: 'Anna' }], speakersSha256: 's', lines: LINES.map((l) => (l.speaker === 'Speaker 2' ? { ...l, speaker: 'Anna' } : l)), present: [] };
        deps.names = () => ({
            on: () => true, helpsSpelling: () => false, refresh: async () => undefined, answerCounts: () => null, namesStale: () => false, notePathOf: () => null,
            decideAgain: async () => ok({ do: 'go', named: answer }), keepReceipt: async () => ok([]), keepReceiptAgain: async () => ok([]), writeEnded: async () => undefined,
            knownActions: () => ({ speakersOf: {}, filed: [], said: () => false }), keepActionNames: async () => ok(undefined),
        });
        const request = { moves: [], learned: [] };
        expect(await r.regenerate(path, request)).toEqual({ ok: false, error: ACTIONS_CHANGED });
        const asked = ai.calls.length;
        expect((await r.regenerate(path, request)).ok).toBe(true);
        r.stop();
        expect(ai.calls).toHaveLength(asked);
        expect(note(c)).toContain('The party is in the garden');
    });
});

describe('a remake with names, on a note in order two', () => {
    it('keeps one Decided, every action once and the order', async () => {
        const { c, r, path } = await written();
        const before = note(c);
        expect(isOrderTwo(before)).toBe(true);
        const deps = (r as unknown as { deps: { actions: () => unknown; names: () => unknown } }).deps;
        deps.actions = () => ({
            decided: async () => ok(new Set<string>()), rekeyCandidates: () => new Set<string>(), rekeyVerified: async () => new Set<string>(),
            relabel: async (_: string, edit: (d: unknown) => Promise<{ result: unknown }>) => (await edit({ ok: true, value: () => new Set<string>() })).result,
        });
        const answer = { answers: ['a1'], labels: [{ label: 'Speaker 2', name: 'Anna' }], speakersSha256: 's', lines: LINES.map((l) => (l.speaker === 'Speaker 2' ? { ...l, speaker: 'Anna' } : l)), present: [] };
        deps.names = () => ({
            on: () => true, helpsSpelling: () => false, refresh: async () => undefined, answerCounts: () => null, namesStale: () => false, notePathOf: () => null,
            decideAgain: async () => ok({ do: 'go', named: answer }), keepReceipt: async () => ok([]), keepReceiptAgain: async () => ok([]), writeEnded: async () => undefined,
            knownActions: () => ({ speakersOf: {}, filed: [], said: () => false }), keepActionNames: async () => ok(undefined),
        });
        const again = await r.regenerate(path, { moves: [], learned: [] });
        r.stop();
        expect(again.ok).toBe(true);
        const text = note(c);
        expect(text.match(/^## Decided$/gm)).toHaveLength(1);
        expect(layoutGuard(text)).toEqual({ ok: true, value: 'levels' });
        expect(isOrderTwo(text)).toBe(true);
        expect(ids(text)).toEqual(ids(before));
    });
});

describe('a note with reviewed actions, remade with the levels layout', () => {
    it.each([['a classic note', { meetingSummaryStyle: 'sections', meetingNoteFunctions: true, meetingLevelsLayout: false }], ['a short note', { ...ON, meetingLevelsLayout: false, meetingExecLayout: true }]] as const)('comes out in order two with everything kept: %s', async (_name, first) => {
        const usual = ai.answer;
        ai.answer = (p, o) => (p.startsWith(MEETING_BRIEF_HEAD) ? reply({ title: 'Garden party plan', bullets: [{ kind: 'upshot', text: 'The hall stays free on the day', ids: ['D1'] }], worth: ['N1'] }) : usual(p, o));
        const { c, r, path } = await written({ ...first, meetingMyNames: ['Anna'] } as Partial<AIOrganiserSettings>);
        const fresh = note(c);
        expect(fresh).not.toContain('aio-layout: levels');
        // The person ticks one, rewords one, adds a line of their own under one, and writes a section of their own at the end
        const edited = `${fresh.replace(/^(## [^\n]*\n\n)(?=### )/m, `$1${ACTIONS_GUIDANCE}\n\n`).replace(/^- \[ \] (.*Order the hedge plants.*)$/m, '- [x] $1').replace('Call the neighbour', 'Call the neighbour on Monday').replace(/^(- \[ \] .*Share the photos.*)$/m, '$1\n    - ask Ben first')}\n## My notes\n\nKeep the pond idea.\n`;
        expect(edited.match(/- \[x\]|on Monday|ask Ben first/g)).toHaveLength(3);
        c.files.set(path, edited);
        expect(edited).toContain(ACTIONS_GUIDANCE);
        const before = parseMeetingActions(edited, ['Anna'], false).lines;
        const reviewed = new Set(before.map((l) => l.blockId!));
        (r as unknown as { deps: { actions: () => unknown } }).deps.actions = () => ({
            decided: async () => ok(reviewed), rekeyCandidates: () => new Set<string>(), rekeyVerified: async () => new Set<string>(),
        });
        c.plugin.settings.meetingLevelsLayout = true;
        const again = await r.regenerate(path);
        r.stop();
        expect(again.ok).toBe(true);
        const text = note(c);
        expect(layoutGuard(text)).toEqual({ ok: true, value: 'levels' });
        expect(isOrderTwo(text)).toBe(true);
        expect(text).not.toMatch(/^## Actions$/m);
        expect(text.match(/^## Decided$/gm)).toHaveLength(1);
        const now = parseMeetingActions(text, ['Anna'], false).lines;
        const what = (l: typeof before): unknown => l.map((x) => [x.blockId, x.text, x.ticked, x.heading, x.due ?? '']).sort();
        expect(what(now)).toEqual(what(before));
        expect(text).not.toContain(ACTIONS_GUIDANCE);
        expect(text).toContain('    - ask Ben first');
        expect(text).toContain('## My notes\n\nKeep the pond idea.');
    });
});

describe('the record of written lines', () => {
    it('is taken from the text the person sees: a note open in an editor is ahead of the file', async () => {
        const c = make({ ...ON, meetingReadWhole: true });
        await seedMeeting(c, 1, LINES);
        const path = c.journal().rec1.notePath;
        const r = new ProcessingRuntime(c.plugin, ports());
        const vault = (r as unknown as { vault: { readText(p: string): Promise<{ ok: boolean; value?: string | null }>; readLive?: unknown } }).vault;
        const real = vault.readText.bind(vault);
        vault.readLive = real;
        // The file still lacks the lines the editor already shows
        vault.readText = async (p) => { const x = await real(p); return p === path && x.ok && x.value?.includes('aio:meeting-glance') ? { ok: true, value: x.value.replace(/^- \[ \].*$/gm, '') } : x; };
        await r.start(); await rest(r);
        r.stop();
        const kept = [...c.hidden].find(([p]) => p.endsWith('.written.json'));
        expect((JSON.parse(kept![1]) as { lines: unknown[] }).lines.length).toBeGreaterThan(0);
    });
});

describe('what a remake leaves out', () => {
    const WHOLE = { ...ON, meetingReadWhole: true, meetingNoteChanges: true } as Partial<AIOrganiserSettings>;

    it('one hand-added line keeps the list, and every new action is offered and can be added', async () => {
        const { c, r, path } = await written(WHOLE);
        c.files.set(path, note(c).replace(/^(- \[ \] .*hedge plants.*)$/m, '$1\n- [ ] Buy candles ^aio-candle1'));
        const more = { ...FOUND, actions: [...FOUND.actions, { text: 'Book the accordion player for the evening', owner: 'Ben', quote: 'Perhaps somebody could build a pond one day', source_timecodes: ['01:10'], state: 'agreed', serves: 'S1', weight: 'main' }] };
        const usual = ai.answer;
        ai.answer = (p, o) => (isWhole(o) ? reply(more) : usual(p, o));
        const again = await r.regenerate(path);
        expect(again.ok && again.value.leftOut).toBe(1);
        expect(note(c)).not.toContain('accordion');
        const listed = await r.leftOut(c.journal().rec1.meetingId!, note(c));
        const offered = listed.ok ? listed.value : [];
        expect(offered.map((i) => [i.text, i.person])).toEqual([['Book the accordion player for the evening', 'Ben']]);

        const { addLeftOut } = await import('../src/services/meetingPipeline/leftOut');
        const added = addLeftOut(note(c), offered, offered.map((i) => i.id), ['Anna']);
        expect(added.ok && added.value).toContain('accordion');
        expect((await r.settleLeftOut(c.journal().rec1.meetingId!, offered.map((i) => i.id), 'declined')).ok).toBe(true);
        const third = await r.regenerate(path);
        r.stop();
        expect(third.ok && third.value.leftOut).toBeUndefined();
    });
});
