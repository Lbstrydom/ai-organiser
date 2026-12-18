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

import { ok } from '../src/core/result';
import type { AIOrganiserSettings } from '../src/core/settings';
import { withAgendaPath } from '../src/services/meetingPipeline/agendaLink';
import { layoutGuard, parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { refreshYourMove } from '../src/services/meetingPipeline/execBriefFinish';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { MEETING_BRIEF_HEAD } from '../src/services/prompts/meetingBriefPrompts';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { computer, freeze, model, resetModel, seedMeeting, type Computer } from './helpers/meetingNamesWorld';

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
const BRIEF = { title: 'Garden party plan', bullets: [{ kind: 'upshot', text: 'The party is in the garden', ids: ['D1'] }], worth: ['N1'] };

const isWhole = (o: any): boolean => o?.label === 'minutes-whole';
const reply = (v: unknown) => ({ success: true, content: JSON.stringify(v) });
const hash = (s: string): string => createHash('sha256').update(s).digest('hex');
const recorded = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/meetingExecOffPath.golden.json'), 'utf8')) as Record<string, { requests: Array<{ prompt: string }> }>;

const note = (c: Computer): string => c.files.get(c.journal().rec1.notePath)!;
const ON = { meetingSummaryStyle: 'sections', meetingNoteFunctions: true, meetingExecLayout: true } as Partial<AIOrganiserSettings>;
const make = (over: Partial<AIOrganiserSettings>): Computer => computer('alpha', { serviceType: 'cloud', cloudServiceType: 'azure-claude', cloudModel: 'claude-sonnet-5-5', meetingNameSpeakers: true, meetingReadWhole: true, meetingMyNames: ['Anna'], ...over } as Partial<AIOrganiserSettings>);
const ports = () => ({
    actions: () => ({ decided: async () => ({ ok: true, value: new Set<string>() }), relabel: async (_: string, edit: (d: unknown) => Promise<{ result: unknown }>) => (await edit({ ok: true, value: () => new Set<string>() })).result }) as never,
    plaudLedger: () => ({ v: 1, entries: {}, pending: {} }) as never, sidecarFolder: () => 'AI-Organiser/Transcripts/Plaud', importFolder: () => '0 Inbox', ownsImport: () => true, emit: () => undefined,
    agendaPoints: async () => ok(['Hedge', 'Party place', 'Parking']),
});
async function rest(r: ProcessingRuntime): Promise<void> { for (let i = 0; i < 12; i++) { await r.whenIdle(); await new Promise((f) => setTimeout(f, 0)); } }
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
        expect(text).toContain('- The party is in the garden\n');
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

describe('debt C3: actions moved without a remake', () => {
    const bottom = (text: string): string => /## Bottom line\n([\s\S]*?)(?=\n## |<!-- \/aio:meeting-glance)/.exec(text)![1];
    it('make "Your move" again from the lines as they now stand, and keep the rest of the Bottom line', async () => {
        const { c, r, path } = await written();
        const before = note(c);
        expect(bottom(before)).toMatch(/^- Your move: /m);
        const mine = parseMeetingActions(before, ['Anna'], false).lines.filter((l) => l.ownerKind === 'mine' && !l.ticked);
        expect(mine.length).toBeGreaterThan(0);
        // Every one of the reader's actions moves to Ben, through the very write a relabel without a remake makes
        const names = { knownActions: () => ({}), answerCounts: () => null } as never;
        const answer = { labels: [{ label: 'Speaker 9', name: 'Ben' }], present: [] } as never;
        const request = { moves: mine.map((l) => ({ id: l.blockId!, label: 'Speaker 9', from: l.heading, to: 'Ben' })), learned: [] };
        const done = await (r as unknown as { writeNamed(...a: unknown[]): Promise<{ ok: boolean }> }).writeNamed(names, answer, c.journal().rec1.meetingId, { notePath: path, baseline: before, request });
        r.stop();
        expect(done.ok).toBe(true);
        const after = note(c);
        expect(parseMeetingActions(after, ['Anna'], false).lines.filter((l) => l.ownerKind === 'mine')).toHaveLength(0);
        // The reader owns nothing now: no "Your move" naming an action that moved away; the model's bullet stays
        expect(bottom(after)).not.toMatch(/Your move/);
        expect(bottom(after)).toContain('- The party is in the garden');
        expect(bottom(after)).toBe(bottom(before).replace(/^- Your move: .*\n/m, ''));
        // Made again with the reader's names: the line comes back; a note as it stands is left byte for byte
        const back = refreshYourMove(after, ['Ben']);
        expect(back.ok && bottom(back.value)).toMatch(/^- Your move: /m);
        expect(refreshYourMove(before, ['Anna'])).toEqual({ ok: true, value: before });
        expect(refreshYourMove(before.replace('<!-- /aio:meeting-glance -->', ''), ['Anna'])).toEqual({ ok: false, error: 'plaud-process-render-invalid' });
    });
    // Audit C r1 H1/M3: the refresh renders the section like every brief write; a fenced "Your move" is code, never the brief's line
    for (const fence of ['```', '~~~']) {
        it(`a ${fence} fenced "- Your move:" line is neither kept as the reader's line nor taken as a bullet of the brief`, async () => {
            const { c, r } = await written();
            r.stop();
            const before = note(c).replace(/\r\n/g, '\n');
            const fenced = before.replace(/^(- Your move: .*)$/m, `$1\n${fence}\n- Your move: Send the proposal\n- An example bullet\n${fence}`);
            for (const names of [['Anna'], ['Nobody']]) {
                const done = refreshYourMove(fenced, names);
                const plain = refreshYourMove(before, names);
                if (!done.ok || !plain.ok) throw new Error('render-invalid');
                const b = bottom(done.value);
                expect(b).not.toContain(fence);
                expect(b).not.toContain('Send the proposal');
                expect(b).not.toContain('An example bullet');
                expect(b).toBe(bottom(plain.value));
                expect((b.match(/^- Your move: /gm) ?? []).length).toBe(names[0] === 'Anna' ? 1 : 0);
            }
        });
    }
    it('a Bottom line left with no bullet of the brief is refused, not written', async () => {
        const { c, r } = await written();
        r.stop();
        const emptied = note(c).replace(/\r\n/g, '\n').replace(/(## Bottom line\n)[\s\S]*?(\n## )/, '$1\nHand-written words\n$2');
        expect(refreshYourMove(emptied, ['Anna'])).toEqual({ ok: false, error: 'plaud-process-render-invalid' });
    });
});
