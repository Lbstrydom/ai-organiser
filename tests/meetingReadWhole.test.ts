// @vitest-environment happy-dom
/**
 * "Read the whole meeting at once" in the meeting pipeline, with the real minutes service: only the model is a fake. Off, nothing of it
 * happens. The meeting is invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '../src/i18n/en';
import { upToDateText } from '../src/services/meetingPipeline/people/meetingNamesService';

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

import { err, ok } from '../src/core/result';
import { DEFAULT_SETTINGS, migrateOldSettings, type AIOrganiserSettings } from '../src/core/settings';
import { apartSections } from '../src/services/meetingPipeline/apartSections';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { withAgendaPath, withDocumentPaths } from '../src/services/meetingPipeline/agendaLink';
import { confirmedSpeakers } from '../src/services/meetingPipeline/speakerLabels';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';
import { logger } from '../src/utils/logger';
import { computer, freeze, model, resetModel, seedMeeting, type Computer } from './helpers/meetingNamesWorld';
import { rest, modelReply as reply, isWhole, isGlance, firstNote as note, wholeComputer as make, startRuntime as start } from './helpers/wholeMeetingWorld';

const LINES: TranscriptLine[] = [
    { at: 0, speaker: 'Speaker 1', text: 'Shall we plan the hedge and the garden party today?' },
    { at: 20, speaker: 'Speaker 2', text: "I'll order the hedge plants from the nursery this week." },
    { at: 40, speaker: 'Speaker 1', text: 'Good, then the party is in the garden and not in the hall.' },
    { at: 70, speaker: 'Speaker 1', text: 'Perhaps somebody could build a pond one day.' },
    { at: 90, speaker: 'Speaker 2', text: 'I can share the photos of last year with the group.' },
];
const REST = { metadata: { title: 'Garden' }, participants: [], agenda: [], risks: [], notable_points: [{ id: 'N1', text: 'The nursery is open on Saturday' }], open_questions: [], deferred_items: [] };
const ASKED = { open_questions: [{ id: 'Q1', text: 'Where is the party?', quote: 'the party is in the garden and not', source_timecodes: ['00:40'] }], deferred_items: [{ id: 'P1', text: 'The fence', reason: 'next month' }] };
const FOUND = {
    understanding: { purpose: 'Plan the garden party', subjects: [{ id: 'S1', title: 'Hedge' }] }, ...REST,
    decisions: [{ text: 'The party is in the garden', quote: 'then the party is in the garden', source_timecodes: ['00:40'], state: 'agreed' }],
    actions: [
        { text: 'Order the hedge plants', owner: 'Anna', due_date: '2026-12-18', quote: "I'll order the hedge plants from the nursery", source_timecodes: ['00:20'], state: 'agreed', serves: 'S1', result: 'Plants are ordered', weight: 'main' },
        { text: 'Call the neighbour', owner: 'Anna', quote: 'words that nobody ever said', source_timecodes: ['00:30'], state: 'agreed', serves: 'S1', weight: 'main' },
        { text: 'Share the photos', owner: 'Anna', quote: 'I can share the photos of last year', source_timecodes: ['01:30'], state: 'agreed', serves: '', weight: 'small' },
        { text: 'Build a pond', owner: 'TBC', quote: 'somebody could build a pond one day', source_timecodes: ['01:10'], state: 'proposed' },
    ],
};
const TODAY = { ...REST, decisions: [], actions: [{ id: 'A1', text: "From today's way", owner: 'Anna', due_date: 'TBC', confidence: 'high' }] };
const GLANCE = { title: 'Garden party', purpose: 'Plan it', core_issue: 'Plants', key_facts: [], options: [], next_steps: [] };

const usual = (_p: string, o: any) => (isWhole(o) ? reply(FOUND) : isGlance(o) ? reply(GLANCE) : reply(TODAY));
const count = (which: (o: any) => boolean): number => ai.calls.filter((c) => which(c.options)).length;

const DIR = '.obsidian/plugins/x/plaud-processing';
const ID = '00000001-1111-4111-8111-111111111111';
const RECORD = `${DIR}/${ID}.record.json`;
const own = (c: Computer, kind: 'record' | 'written'): any => { const t = c.hidden.get(`${DIR}/${ID}.${kind}.json`); return t === undefined ? undefined : JSON.parse(t); };

async function run(c: Computer): Promise<ProcessingRuntime> { const r = start(c); await r.start(); await rest(r); return r; }

beforeEach(() => {
    resetModel(); freeze(); vi.useFakeTimers({ now: Date.parse('2026-12-15T10:00:00Z'), toFake: ['Date'] });
    ai.calls = []; ai.answer = usual;
    model.suggest = async () => ok([{ label: 'Speaker 2', name: 'Anna', basis: 'addressed', quote: 'q', atMs: 0 }]);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a meeting read at once', () => {
    it('gives a note with proven times, and lists apart what is not an action', async () => {
        const c = make();
        await seedMeeting(c, 1, LINES);
        (await run(c)).stop();
        expect(c.journal().rec1.stage).toBe('written');
        expect([count(isWhole), count(isGlance), ai.calls.length]).toEqual([1, 1, 2]);
        const text = note(c);
        expect(text).toMatch(/### Anna\n- \[ \] Order the hedge plants \[due:: 2026-12-18\] \[at:: 00:20\] \^aio-\w{6}\n- \[ \] Call the neighbour \^aio-\w{6}\n/);
        expect(text).toContain('The party is in the garden (00:40)');
        expect(text.slice(text.indexOf('### Smaller follow-ups'))).toBe([
            '### Smaller follow-ups', '- Anna: Share the photos (01:30)', '', '### Proposed, not agreed', '- Build a pond (01:10)', '',
            '### Check these', 'The words behind these actions were not found in the transcript:', '', '- Anna: Call the neighbour', '<!-- /aio:meeting-minutes -->', '',
        ].join('\n'));
        // What reads the actions sees the two main ones only
        expect(parseMeetingActions(text, ['Louis'], false).lines.map((l) => l.text)).toEqual(['Order the hedge plants', 'Call the neighbour']);
    });

    it('a matter stands once, whichever summary; another minutes style keeps its own layout', async () => {
        const sections = { title: 'Garden party', subtitle: 'The party is in the garden.', sections: [{ kind: 'decision', heading: 'Where', at: '00:40', points: ['D1'] }] };
        ai.answer = (p, o) => (isWhole(o) || !isGlance(o) ? usual(p, o) : reply(sections));
        const noted = async (over: Partial<AIOrganiserSettings>): Promise<string> => {
            const c = make({ meetingSummaryStyle: 'sections', ...over });
            await seedMeeting(c, 1, LINES);
            (await run(c)).stop();
            expect(c.journal().rec1.stage).toBe('written');
            return note(c);
        };
        const text = await noted({});
        expect(text).toContain('> - The party is in the garden (00:40)');
        expect(text.match(/The party is in the garden \(/g)).toHaveLength(1);
        expect(text).not.toMatch(/### Decisions|TBC|Confidentiality|Ticks mark done/);
        expect(ai.calls.find((x) => isGlance(x.options))!.prompt).toContain('D1: The party is in the garden');
        const brief = await noted({ minutesStyle: 'smart-brevity' });
        expect(brief).toContain('Ticks mark done');
        ai.answer = usual;
        expect(await noted({ meetingSummaryStyle: 'classic' as never })).toContain('### Decisions\n- The party is in the garden (00:40)');
    });

    it('keeps the words behind each action with the line as it was written, and closes the record', async () => {
        const c = make();
        await seedMeeting(c, 1, LINES);
        (await run(c)).stop();
        const written = own(c, 'written');
        const ids = [...note(c).matchAll(/\^(aio-\w{6})/g)].map((m) => m[1]);
        expect(written.lines.map((l: any) => l.id)).toEqual(ids);
        for (const l of written.lines) expect(note(c).split('\n')).toContain(l.line);
        // A model suggested the name, so the promise is no ground
        expect(written.lines[0]).toMatchObject({ person: 'Anna', text: 'Order the hedge plants', due: '2026-12-18', at: '00:20', evidence: { state: 'agreed', ownerGround: 'unclear', quote: "I'll order the hedge plants from the nursery", speaker: 'Anna (Speaker 2)', speakerConfirmed: false, subject: 'S1', result: 'Plants are ordered' } });
        expect(written.lines[1].evidence).toEqual({ state: 'agreed', ownerGround: 'unclear', subject: 'S1' });
        expect(own(c, 'record').state).toBe('done');
        expect([...c.hidden.keys()].filter((k) => k.endsWith('.new'))).toEqual([]);
        // The words themselves are not in the note
        expect(note(c)).not.toContain('from the nursery');
    });

    it('a name the meeting platform gave makes a promise a ground', async () => {
        const c = make();
        await seedMeeting(c, 1, LINES.map((l) => ({ ...l, speaker: l.speaker === 'Speaker 2' ? 'Anna' : 'Ben' })), { source: { kind: 'transcript', platform: 'teams', format: 'vtt', title: 'Garden', recorded: '2026-12-01' } });
        (await run(c)).stop();
        expect(own(c, 'written').lines[0].evidence).toMatchObject({ ownerGround: 'promised', speaker: 'Anna', speakerConfirmed: true });
    });

    it('off, or with an odd value: no such call, no file of it, the old note', async () => {
        for (const value of [false, undefined, 'yes', 1]) {
            ai.calls = [];
            const c = make({ meetingReadWhole: value as never });
            await seedMeeting(c, 1, LINES);
            (await run(c)).stop();
            expect(count(isWhole)).toBe(0);
            expect([...c.hidden.keys()].filter((p) => !p.endsWith('.lines.json'))).toEqual([`${DIR}/${ID}.json`]);
            expect(c.hidden.get(`${DIR}/${ID}.json`)).not.toContain('evidence');
            expect(note(c)).toContain("From today's way");
            expect(note(c)).not.toMatch(/Smaller follow-ups|Check these/);
        }
        expect(DEFAULT_SETTINGS.meetingReadWhole).toBe(false);
        for (const [stored, want] of [[undefined, false], ['true', false], [1, false], [true, true]] as const) {
            const o = { meetingReadWhole: stored } as unknown as Parameters<typeof migrateOldSettings>[0];
            migrateOldSettings(o);
            expect((o as unknown as AIOrganiserSettings).meetingReadWhole).toBe(want);
        }
    });

    it('a failed reading gives the note of today, without a record', async () => {
        ai.answer = (p, o) => (isWhole(o) ? { success: false, error: 'http-500' } : usual(p, o));
        const c = make();
        await seedMeeting(c, 1, LINES);
        (await run(c)).stop();
        expect(note(c)).toContain("From today's way");
        expect(note(c)).not.toContain('Check these');
        expect([own(c, 'record'), own(c, 'written')]).toEqual([undefined, undefined]);
    });
});

describe('nothing that was promised or asked is left out', () => {
    const read = async (found: object, over: Partial<AIOrganiserSettings> = {}): Promise<string> => {
        ai.answer = (p, o) => (isWhole(o) ? reply({ ...FOUND, ...found }) : usual(p, o));
        const c = make(over);
        await seedMeeting(c, 1, LINES);
        (await run(c)).stop();
        return note(c);
    };

    it('my own task stays an action with a checkbox, however small it is called', async () => {
        const text = await read({}, { meetingMyNames: ['Anna'] });
        expect(text).toMatch(/- \[ \] Share the photos \[at:: 01:30\] \^aio-\w{6}/);
        expect(text).not.toContain('Smaller follow-ups');
    });

    it('the model gets a calendar of the days after the meeting', async () => {
        await read({});
        const { prompt } = ai.calls.find((x) => isWhole(x.options))!;
        const [, day, date] = /The meeting was on (\w+) (\d{4}-\d{2}-\d{2})\./.exec(prompt)!;
        expect(day).toBe(new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }));
    });

    it('shows the open questions and what was put off; the detailed style has them already', async () => {
        const text = await read(ASKED);
        expect(text).toContain('### Open questions\n- Where is the party? (00:40)\n\n### Put off to later\n- The fence: next month\n');
        const detailed = await read(ASKED, { minutesStyle: 'detailed' });
        expect(detailed).not.toContain('### Open questions');
        expect(detailed.split('Where is the party?')).toHaveLength(2);
    });
});

describe('the record of a meeting', () => {
    const failOnce = async (c: Computer): Promise<ProcessingRuntime> => {
        ai.answer = (p, o) => (isGlance(o) ? { success: false } : usual(p, o));
        await seedMeeting(c, 1, LINES);
        const r = await run(c);
        expect(note(c)).not.toContain('## Actions');
        expect(own(c, 'record').state).toBe('open');
        ai.answer = usual;
        return r;
    };
    const again = async (r: ProcessingRuntime): Promise<void> => { ai.calls = []; await r.retry('rec1'); await rest(r); };

    it('when the summary fails, the next try does not read the meeting again and gives the same actions', async () => {
        const c = make();
        const r = await failOnce(c);
        await again(r);
        r.stop();
        expect([count(isWhole), ai.calls.length]).toEqual([0, 1]);
        expect(note(c)).toContain('Order the hedge plants [due:: 2026-12-18] [at:: 00:20]');
        expect(note(c)).toContain('- Anna: Share the photos (01:30)');
        expect(own(c, 'record').state).toBe('done');
    });

    it.each<[string, (c: Computer) => void]>([
        ['a corrected spelling', (c) => { c.settings.meetingTranscriptCorrections = ['nursery -> Nursery']; }],
        ['another name', () => { model.suggest = async () => ok([{ label: 'Speaker 2', name: 'Petra', basis: 'addressed', quote: 'q', atMs: 0 }]); }],
        ['another model', (c) => { c.settings.cloudModel = 'claude-opus-5-5'; }],
        ['another style', (c) => { c.settings.minutesStyle = 'detailed'; }],
        ['a changed record', (c) => { c.hidden.set(RECORD, c.hidden.get(RECORD)!.replace('Order the hedge plants', 'Order something else')); }],
        ['half a record', (c) => { c.hidden.set(RECORD, c.hidden.get(RECORD)!.slice(0, 200)); }],
    ])('%s: the meeting is read anew', async (_what, change) => {
        const c = make();
        const r = await failOnce(c);
        change(c);
        await again(r);
        r.stop();
        expect(count(isWhole)).toBe(1);
        expect(c.journal().rec1.stage).toBe('written');
        expect(note(c)).toContain('Order the hedge plants');
    });

    it('files that cannot be saved change nothing in the note', async () => {
        const good = make();
        await seedMeeting(good, 1, LINES);
        (await run(good)).stop();
        const c = make();
        c.failWrites.when = (p) => /\.(record|written)\.json/.test(p);
        await seedMeeting(c, 1, LINES);
        (await run(c)).stop();
        const plain = (t: string): string => t.replace(/aio-\w{6}/g, 'aio-').replace(/write=\S+/g, '');
        expect(plain(note(c))).toBe(plain(note(good)));
        expect([own(c, 'record'), own(c, 'written')]).toEqual([undefined, undefined]);
    });

    it('Regenerate reads anew, keeps the action lines and says that the lists are from the new reading', async () => {
        const c = make();
        await seedMeeting(c, 1, LINES);
        const r = await run(c);
        const path = c.journal().rec1.notePath;
        const mine = note(c).replace('Call the neighbour', 'Call the neighbour on Monday');
        c.files.set(path, mine);
        const kept = own(c, 'written');
        // Even a record that could not be closed does not stand in for the new reading
        c.hidden.set(RECORD, JSON.stringify({ ...own(c, 'record'), state: 'open' }));
        ai.calls = [];
        const done = await r.regenerate(path);
        r.stop();
        expect(done.ok).toBe(true);
        expect(count(isWhole)).toBe(1);
        const section = (t: string): string => t.slice(t.indexOf('## Actions'), t.indexOf('<!-- aio:meeting-minutes'));
        expect(section(note(c))).toBe(section(mine));
        expect(note(c)).toContain('### From the new reading\nThe actions above were not changed, so some may appear twice.\n\n### Smaller follow-ups');
        expect(note(c)).not.toContain('Check these');
        expect(own(c, 'written')).toEqual(kept);
    });

    it('Regenerate gives an untouched note the new list, so the minutes repeat none of it', async () => {
        const c = make();
        await seedMeeting(c, 1, LINES);
        const r = await run(c);
        const path = c.journal().rec1.notePath;
        // A note written before the lean layout still has the guidance line, and the record holds its lines
        const before = note(c).replace('## Actions\n\n', '## Actions\n\nTicks mark done. Send from Review meeting actions.\n\n');
        c.files.set(path, before);
        const ids = (t: string): string[] => t.match(/\^aio-\w+/g) ?? [];
        expect(ids(before).length).toBeGreaterThan(0);
        const done = await r.regenerate(path);
        expect(done.ok && done.value.newActions).toBe(0);
        const after = note(c);
        expect(after).not.toContain('From the new reading');
        expect(after).not.toContain('Ticks mark done');
        expect(ids(after).length).toBe(ids(before).length);
        expect(ids(after).some((id) => ids(before).includes(id))).toBe(false);
        // The new lines are on record, all of them and in order, so a later remake can tell whether they were touched
        const section = after.slice(after.indexOf('## Actions'), after.indexOf('<!-- aio:meeting-minutes'));
        const lines = section.split('\n').filter((l) => l.startsWith('- [ ] '));
        expect((own(c, 'written') as { lines: Array<{ line: string }> }).lines.map((l) => l.line)).toEqual(lines);
        // The minutes say none of the actions again; only "Check these" names an action, on purpose, to ask about it
        const minutes = after.slice(after.indexOf('<!-- aio:meeting-minutes')).split('### Check these')[0];
        for (const l of lines) expect(minutes).not.toContain(l.replace(/^- \[ \] /, '').replace(/ \[(?:due|at)::.*$/, '').replace(/ \^aio-\w+$/, ''));
        // And a remake of the remade, still untouched note renews the list again
        const second = await r.regenerate(path);
        expect(second.ok).toBe(true);
        expect(note(c)).not.toContain('From the new reading');
        r.stop();
    });

    /** A runtime whose meeting has saved speaker names, as on a remake from the menu after the names were given. */
    const startNamed = (c: Computer): ProcessingRuntime => {
        const names = {
            refresh: async () => undefined, answerCounts: () => null, keepReceiptAgain: async () => ok(undefined), writeEnded: async () => undefined, knownActions: () => ({ speakersOf: {}, filed: [] }),
            decideAgain: async (_e: unknown, lines: TranscriptLine[]) => ok({ do: 'go', named: { lines: [...lines], answers: ['a1'], labels: [], present: ['Anna'] } }),
        };
        return new ProcessingRuntime(c.plugin, {
            actions: () => ({ rekeyCandidates: () => new Set<string>(), rekeyVerified: async () => new Set<string>(), rekeyNow: async () => ({ ok: true }), decided: async () => ({ ok: true, value: new Set<string>() }), relabel: async (_: string, edit: (d: unknown) => Promise<{ moved: string; result: unknown }>) => (await edit({ ok: true, value: () => new Set<string>() })).result }) as never, plaudLedger: () => ({ v: 1, entries: {}, pending: {} }) as never, sidecarFolder: () => 'AI-Organiser/Transcripts/Plaud', importFolder: () => '0 Inbox', ownsImport: () => true, emit: () => undefined,
            names: () => names as never,
        });
    };

    it('Regenerate with saved speaker names also gives an untouched note the new list, and keeps it on record', async () => {
        const c = make();
        await seedMeeting(c, 1, LINES);
        (await run(c)).stop();
        const r = startNamed(c);
        await r.start(); await rest(r);
        const path = c.journal().rec1.notePath;
        const before = note(c);
        const ids = (t: string): string[] => t.match(/\^aio-\w+/g) ?? [];
        const actionsOf = (t: string): string => t.slice(t.indexOf('## Actions'), t.indexOf('<!-- aio:meeting-minutes'));
        expect(actionsOf(before)).toContain('Order the hedge plants');
        // The new reading words an action differently: the remade list is the new reading's, not the old one with new ids
        ai.answer = (pr: string, o: any) => (isWhole(o) ? reply({ ...FOUND, actions: FOUND.actions.map((x) => (x.text === 'Order the hedge plants' ? { ...x, text: 'Buy the hedge plants' } : x)) }) : usual(pr, o));
        const done = await r.regenerate(path);
        expect(done.ok && done.value.newActions).toBe(0);
        const after = note(c);
        expect(after).not.toContain('From the new reading');
        const section = actionsOf(after);
        expect(section).toContain('Buy the hedge plants');
        expect(section).not.toContain('Order the hedge plants');
        expect(ids(section).some((id) => ids(actionsOf(before)).includes(id))).toBe(false);
        expect((own(c, 'written') as { lines: Array<{ line: string }> }).lines.map((l) => l.line)).toEqual(section.split('\n').filter((l) => l.startsWith('- [ ] ')));
        r.stop();
    });

    it('a remake that renews an untouched list with the same words says the note is already up to date, not that actions were reviewed', async () => {
        const c = make();
        await seedMeeting(c, 1, LINES);
        (await run(c)).stop();
        const r = startNamed(c);
        await r.start(); await rest(r);
        const path = c.journal().rec1.notePath;
        const before = note(c);
        const done = await r.regenerate(path);
        r.stop();
        // The list was renewed (new block ids), so it is the swap path; nothing else a person can see changed
        expect(note(c).match(/\^aio-\w+/g)).not.toEqual(before.match(/\^aio-\w+/g));
        expect(done.ok && done.value.unchanged).toBe('swapped');
        const t = en.meetingNames;
        expect(upToDateText(t, 'swapped')).toBe('The note is already up to date.');
        expect(upToDateText(t, 'kept')).toBe('The note is up to date. Its actions were already reviewed, so they were kept as they are.');
    });

    it('Regenerate with saved speaker names keeps a list the person ticked', async () => {
        const c = make();
        await seedMeeting(c, 1, LINES);
        (await run(c)).stop();
        const r = startNamed(c);
        await r.start(); await rest(r);
        const path = c.journal().rec1.notePath;
        const ticked = note(c).replace('- [ ] ', '- [x] ');
        c.files.set(path, ticked);
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        const section = (t: string): string => t.slice(t.indexOf('## Actions'), t.indexOf('<!-- aio:meeting-minutes'));
        expect(section(note(c))).toBe(section(ticked));
    });

    it('Regenerate keeps a list the person ticked, without the guidance line', async () => {
        const c = make();
        await seedMeeting(c, 1, LINES);
        const r = await run(c);
        const path = c.journal().rec1.notePath;
        const ticked = note(c).replace('## Actions\n\n', '## Actions\n\nTicks mark done. Send from Review meeting actions.\n\n').replace('- [ ] ', '- [x] ');
        c.files.set(path, ticked);
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        const section = (t: string): string => t.slice(t.indexOf('## Actions'), t.indexOf('<!-- aio:meeting-minutes'));
        expect(section(note(c))).toBe(section(ticked).replace('Ticks mark done. Send from Review meeting actions.\n\n', ''));
        expect(note(c)).toContain('From the new reading');
    });

    it('Regenerate leaves actions that were moved and deleted as they are', async () => {
        const c = make();
        await seedMeeting(c, 1, LINES);
        const r = await run(c);
        const path = c.journal().rec1.notePath;
        const lines = note(c).split('\n');
        const tasks = lines.filter((l) => l.startsWith('- [ ]'));
        expect(tasks.length).toBeGreaterThan(1);
        const rest = lines.filter((l) => !tasks.includes(l));
        rest.splice(rest.indexOf('## Actions') + 1, 0, '', '### Somebody else', tasks[0]);
        const mine = rest.join('\n');
        c.files.set(path, mine);
        const kept = own(c, 'written');
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        const section = (t: string): string => t.slice(t.indexOf('## Actions'), t.indexOf('<!-- aio:meeting-minutes'));
        expect(section(note(c))).toBe(section(mine));
        expect(note(c).match(/\^aio-/g)).toHaveLength(1);
        expect(own(c, 'written')).toEqual(kept);
    });

    it('no log line holds words of the meeting', async () => {
        const said: string[] = [];
        for (const level of ['debug', 'warn', 'error'] as const) vi.spyOn(logger, level).mockImplementation((...a: unknown[]) => { said.push(a.map((x) => (x instanceof Error ? x.message : JSON.stringify(x))).join(' ')); });
        const c = make();
        c.failWrites.when = (p) => p.includes('.written.json');
        const r = await failOnce(c);
        c.hidden.set(RECORD, '{"hedge plants": half');
        await again(r);
        r.stop();
        expect(said.length).toBeGreaterThan(0);
        expect(said.join('\n')).not.toMatch(/hedge|neighbour|photos|pond|nursery/i);
    });
});

describe('old files at the start', () => {
    const GONE = JSON.stringify({ v: 1, goneSince: '2026-10-01T00:00:00Z' });
    const WRITTEN = `${DIR}/${ID}.written.json`;
    const opened = async (prepare: (c: Computer) => void): Promise<any> => {
        const c = make({ meetingReadWhole: false });
        c.files.set('Some other note.md', 'text');
        c.hidden.set(WRITTEN, GONE);
        prepare(c);
        (await run(c)).stop();
        return own(c, 'written');
    };
    it('go when the note has been gone long enough, also with the setting off', async () => {
        expect(await opened(() => undefined)).toBeUndefined();
    });
    it('stay when the note was moved, wherever it is', async () => {
        expect(await opened((c) => { c.files.set('Archive/2026/Garden.md', `---\naio-meeting-id: ${ID}\n---\ntext`); })).toEqual({ v: 1 });
    });
    it('stay while the vault is loading or a note was not looked at yet', async () => {
        expect(await opened((c) => { (c.plugin.app.workspace as { layoutReady: boolean }).layoutReady = false; })).toEqual(JSON.parse(GONE));
        expect(await opened((c) => { (c.plugin.app.metadataCache as unknown as { getFileCache: () => null }).getFileCache = () => null; })).toEqual(JSON.parse(GONE));
    });
});

describe('whose name is sure', () => {
    const lines: TranscriptLine[] = [{ at: 0, speaker: 'Anna (Speaker 2)', text: 'a' }, { at: 1, speaker: 'Speaker 1', text: 'b' }, { at: 2, speaker: 'Maria Lind', text: 'c' }, { at: 3, text: 'd' }];
    it('what the person answered, and what a meeting platform supplied', () => {
        expect([...confirmedSpeakers(lines, { answered: true, platform: false })]).toEqual(['Anna (Speaker 2)']);
        expect([...confirmedSpeakers(lines, { answered: false, platform: true })]).toEqual(['Maria Lind']);
        expect([...confirmedSpeakers(lines, { answered: false, platform: false })]).toEqual([]);
    });
});

describe('the lists below the minutes', () => {
    const settle = (o: object) => settleEvidence({ ...REST, decisions: [], actions: [], ...o }, LINES);
    it('nothing to list gives nothing', () => {
        for (const again of [true, false]) expect(apartSections(settle({}), { myNames: [], again })).toBe('');
    });
    it('a text that looks like an action, a heading or a block stays one plain line', () => {
        const out = apartSections(settle({ actions: [{ text: '- [ ] Buy <!-- aio:x --> seeds ^aio-abc123\n## Actions', owner: 'Speaker 2', state: 'withdrawn' }] }), { myNames: [], again: false });
        expect(out.split('\n')).toHaveLength(2);
        expect(out).toMatch(/^### Dropped during the meeting\n- Buy/);
        expect(out).not.toMatch(/\^aio-|<!--|\[ \]|Speaker 2/);
    });
    it('names what was listed without a clear yes, actions and decisions', () => {
        const s = settle({ decisions: [{ text: 'The party is in the garden', quote: 'then the party is in the garden', state: 'odd' }], actions: [{ text: 'Order the hedge plants', owner: 'Anna', quote: "I'll order the hedge plants from the nursery" }] });
        expect(apartSections(s, { myNames: [], again: false })).toBe('### Check these\nIt is not clear whether these were agreed:\n\n- Anna: Order the hedge plants\n- The party is in the garden');
        expect(apartSections({ ...s, unstated: [], ownerOpen: ['A1'] }, { myNames: [], again: false })).toBe('### Check these\nIt is not clear who does these:\n\n- Anna: Order the hedge plants');
    });
});

describe('the minutes by what the meeting did', () => {
    const sections = { title: 'Garden party', subtitle: 'The party is in the garden.', sections: [] };
    const withAgenda = async (on: boolean | Partial<AIOrganiserSettings>, points: (path: string) => ReturnType<NonNullable<ConstructorParameters<typeof ProcessingRuntime>[1]['agendaPoints']>>, docs?: Record<string, unknown>) => {
        const linked = { ...FOUND, decisions: FOUND.decisions.map((d) => ({ ...d, ...(docs ? { text: 'The party is in the garden, with 15% of the budget' } : {}), made: 'here', agenda_item_ref: 2 })), actions: FOUND.actions.map((a, i) => (i === 0 ? { ...a, agenda_item_ref: 1 } : a)) };
        ai.answer = (p, o) => (isWhole(o) ? reply(linked) : !isGlance(o) ? usual(p, o) : reply(sections));
        const c = make({ meetingSummaryStyle: 'sections', ...(typeof on === 'boolean' ? { meetingNoteFunctions: on } : { meetingNoteFunctions: true, ...on }) });
        await seedMeeting(c, 1, LINES);
        const path = c.journal().rec1?.notePath;
        if (path !== undefined && c.files.has(path)) c.files.set(path, withAgendaPath(c.files.get(path)!, 'Agendas/garden.md')!);
        if (docs && path !== undefined && c.files.has(path)) {
            const note = c.files.get(path)!;
            c.files.set(path, withDocumentPaths(note, Object.keys(docs)) ?? note.replace('---\n', `---\naio-documents: [${Object.keys(docs).map((d) => `"[[${d}]]"`).join(', ')}]\n`));
        }
        const read: string[] = [];
        const asked: string[] = [];
        const told: string[] = [];
        const r = new ProcessingRuntime(c.plugin, {
            ...({ actions: () => ({ decided: async () => ({ ok: true, value: new Set<string>() }), relabel: async (_: string, edit: (d: unknown) => Promise<{ result: unknown }>) => (await edit({ ok: true, value: () => new Set<string>() })).result }) as never, plaudLedger: () => ({ v: 1, entries: {}, pending: {} }) as never, sidecarFolder: () => 'AI-Organiser/Transcripts/Plaud', importFolder: () => '0 Inbox', ownsImport: () => true, emit: () => undefined }),
            agendaPoints: (p) => { asked.push(p); return points(p); },
            agendaProblem: (_n, code) => { told.push(code); },
            ...(docs ? { documentRead: async (d: string) => { read.push(d); const doc = docs[d]; if (doc === 'throw') throw new Error('gone'); if (doc === 'kept') return err('meeting-docs-kept-out'); return doc === 'fail' || doc === undefined ? err('meeting-docs-unreadable') : ok(doc as never); } } : {}),
        });
        await r.start(); await rest(r); r.stop();
        return { c, asked, told, read, runtime: r, whole: ai.calls.find((x) => isWhole(x.options)) };
    };
    it('orders the body by function and adds the agenda line from the file the note names', async () => {
        const { c, asked, whole } = await withAgenda(true, async () => ok(['Hedge', 'Party place', 'Parking']));
        expect(c.journal().rec1.stage).toBe('written');
        const text = note(c);
        expect(whole!.prompt + JSON.stringify(whole!.options)).toContain('WHAT THE MEETING DID');
        expect(text).toContain('**Agenda:** Hedge: action (00:20) · Party place: decided (00:40) · Parking: no record\n');
        // One decision, one proposal (asked, so Consulted), one point, one small follow-up: a tie, so the default order
        const order = ['### Decided', '### Consulted', '### Informed', '### Follow-up'].map((h) => text.indexOf(h));
        expect(order.every((i) => i > 0)).toBe(true);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(text).not.toMatch(/### (Decisions|Smaller follow-ups|Proposed, not agreed)\n/);
        // Nothing promised or asked is lost: the small follow-up and the proposal are still in the body
        expect(text).toContain('Share the photos');
        expect(text).toContain('Proposed, not agreed: Build a pond');
        expect(asked).toEqual(['Agendas/garden.md']);
    });
    it('is made without the agenda line, and says why, when the agenda gives none', async () => {
        const cases: Array<[() => Promise<unknown>, string]> = [
            [async () => err('meeting-docs-unreadable'), 'meeting-agenda-unreadable'], [async () => { throw new Error('gone'); }, 'meeting-agenda-unreadable'],
            [async () => err('meeting-docs-too-much'), 'meeting-agenda-too-long'], [async () => ok([]), 'meeting-agenda-empty'],
        ];
        for (const [read, code] of cases) {
            const { c, told, runtime } = await withAgenda(true, read as never);
            expect(c.journal().rec1.stage).toBe('written');
            expect(note(c)).not.toContain('**Agenda:**');
            expect(told).toEqual([code]);
            expect(runtime.agendaProblemOf(c.journal().rec1.notePath)).toBe(code);
        }
    });
    it('does not read the agenda or ask the new fields while off', async () => {
        const { c, asked, whole } = await withAgenda(false, async () => ok(['Hedge']));
        expect(asked).toEqual([]);
        expect(whole!.prompt + JSON.stringify(whole!.options)).not.toContain('WHAT THE MEETING DID');
        expect(note(c)).toContain('### Smaller follow-ups');
    });
    it('opens the classic glance with the agenda line too', async () => {
        const { c } = await withAgenda({ meetingSummaryStyle: 'classic' as never }, async () => ok(['Hedge', 'Party place', 'Parking']));
        expect(c.journal().rec1.stage).toBe('written');
        expect(note(c)).toContain('## At a glance\n\n**Agenda:** Hedge: action (00:20)');
    });
    const DECK = {
        kind: 'pptx', pictures: [], hasNotes: false, counts: { total: 2, empty: 0, hidden: 0, shortened: 0, charts: 0, unread: 0 },
        places: [
            { n: 1, title: 'Pond design', parts: [{ kind: 'text', text: 'Koi, liner and pump from Greenwood Aquatics' }] },
            { n: 2, title: 'Party venue', parts: [{ kind: 'text', text: 'Garden versus village hall, 50% of the budget' }] },
        ],
    };
    it('reads the documents named with the meeting as context: spelling words, slide pointers and a check of figures', async () => {
        const { c, whole, read, told } = await withAgenda({ meetingDocuments: true }, async () => ok(['Hedge', 'Party place', 'Parking']), { 'Decks/party.pptx': DECK });
        expect(c.journal().rec1.stage).toBe('written');
        expect(read).toEqual(['Decks/party.pptx']);
        expect(told).toEqual([]);
        // The words help spell what was said; they come after the cached part, and never as a source
        expect(whole!.prompt).toContain('<document_words>');
        expect(whole!.prompt).toContain('- Greenwood Aquatics');
        expect(whole!.prompt).toContain('- 50%');
        expect((whole!.options as { stablePrefix: string }).stablePrefix).not.toContain('document_words');
        const text = note(c);
        expect(text).toContain('The party is in the garden, with 15% of the budget (00:40, slide 2)');
        expect(text).toContain('These figures differ from the documents:\n\n- Said 15%, slide 2 shows 50% (00:40)');
        expect(text).toContain('**Documents:** [[Agendas/garden.md|garden]] · [[Decks/party.pptx|party]]');
        // Nothing is copied from the deck into the minutes
        expect(text).not.toContain('Koi, liner');
        expect(text).not.toContain('village hall');
    });
    it('reads no document, and the digest holds none, while documents are off', async () => {
        const { c, whole, read, told, runtime } = await withAgenda(true, async () => ok(['Hedge', 'Party place', 'Parking']), { 'Decks/party.pptx': DECK });
        expect(c.journal().rec1.stage).toBe('written');
        expect(read).toEqual([]);
        expect(told).toEqual([]);
        expect(whole!.prompt).not.toContain('<document_words>');
        expect(note(c)).not.toContain('party.pptx|');
        expect(runtime).toBeDefined();
    });
    it('makes the note without a document that cannot be read, and says so', async () => {
        for (const bad of ['fail', 'throw']) {
            const { c, whole, told } = await withAgenda({ meetingDocuments: true }, async () => ok(['Hedge']), { 'Decks/party.pptx': bad });
            expect(c.journal().rec1.stage).toBe('written');
            expect(told).toEqual(['meeting-documents-unreadable']);
            expect(whole!.prompt).not.toContain('<document_words>');
            expect(note(c)).not.toContain('Decks/party.pptx|');
        }
    });
    it('keeps out a document the keep-out rules now cover, and says so', async () => {
        const { c, whole, told } = await withAgenda({ meetingDocuments: true }, async () => err('meeting-docs-kept-out'), { 'Decks/party.pptx': 'kept' });
        expect(c.journal().rec1.stage).toBe('written');
        expect(told).toEqual(['meeting-docs-kept-out', 'meeting-docs-kept-out']);
        expect(whole!.prompt).not.toContain('<document_words>');
    });
    it('says so when the list of documents in the note is wrong, and reads none of it', async () => {
        const { c, read, told } = await withAgenda({ meetingDocuments: true }, async () => ok(['Hedge']), { '../escape.pdf': DECK });
        expect(c.journal().rec1.stage).toBe('written');
        expect(read).toEqual([]);
        expect(told).toEqual(['meeting-documents-list-invalid']);
    });
    it('reads no documents while off', async () => {
        const { read, whole } = await withAgenda(false, async () => ok(['Hedge']), { 'Decks/party.pptx': DECK });
        expect(read).toEqual([]);
        expect(whole!.prompt).not.toContain('<document_words>');
    });
    it('is off in a minutes style that keeps its own layout', async () => {
        const { asked, whole } = await withAgenda({ minutesStyle: 'smart-brevity' }, async () => ok(['Hedge']));
        expect(asked).toEqual([]);
        expect(whole!.prompt + JSON.stringify(whole!.options)).not.toContain('WHAT THE MEETING DID');
    });
});
