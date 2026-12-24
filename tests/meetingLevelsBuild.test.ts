/** What the topics call writes is taken only where the talk bears it out (invariants 6, 8, 9, 11 and A2, A5, A8, A10, A12). Invented. */
import { describe, expect, it, vi } from 'vitest';
import { buildLevels, type LevelsInput } from '../src/services/meetingPipeline/levelsBuild';
import { renderLevelsBody, lintLevels } from '../src/services/meetingPipeline/levelsRender';
import { generateMeetingContent, type GenerateMeetingPorts } from '../src/services/meetingPipeline/generateMeetingContent';
import type { BriefInput, Row } from '../src/services/meetingPipeline/execBrief';
import type { MeetingAction } from '../src/services/meetingPipeline/meetingNoteFormat';
import { err, ok } from '../src/core/result';

const LINES = [
    { at: 60, speaker: 'Anna Berg', text: 'The hedge will be planted in spring because the old wall keeps flooding the path.' },
    { at: 120, speaker: 'Ben', text: 'The nursery quoted 450 euros for forty plants and Carla thinks that is fair.' },
    { at: 200, speaker: 'Anna Berg', text: 'Who pays for the water is something we have not settled yet.' },
    { at: 300, speaker: 'Ben', text: 'Everyone please send your gardening hours to the club secretary before Friday.' },
    { at: 400, speaker: 'Anna Berg', text: 'We meet again on the twelfth of January in the village hall.' },
];
const ROWS: Row[] = [
    { id: 'D1', kind: 'decision', text: 'The hedge is planted in spring', at: '01:00' },
    { id: 'Q1', kind: 'question', text: 'Who pays for the water', at: '03:20' },
    { id: 'P1', kind: 'inform-point', text: 'The nursery quoted 450 euros for forty plants', at: '02:00' },
    { id: 'A1', kind: 'action', text: 'Order the hedge plants', owner: 'Ben', at: '02:00' },
];
const ACTIONS: MeetingAction[] = [{ text: 'Order the hedge plants', owner: 'Ben', at: '02:00', evidence: { state: 'agreed', ownerGround: 'promised', quote: 'the nursery quoted', at: '02:00' } }];
const INPUT: BriefInput = { rows: ROWS, later: [], agenda: [], header: { attendees: ['Anna Berg', 'Ben'], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Anna Berg'] };
const source = { actionIds: ['A1'], unsure: [], briefParts: [] };
const x = (over: Partial<LevelsInput> = {}): LevelsInput => ({ input: INPUT, source, actions: ACTIONS, lines: LINES, day: '2026-12-10', ...over });
const made = (reply: Record<string, unknown> | null, over: Partial<LevelsInput> = {}) => {
    const r = buildLevels(x(over), reply);
    if (!r.ok) throw new Error(r.error);
    return r.value;
};
const topic = (bullets: unknown[], title = 'The hedge') => ({ title, at: '1:00', bullets });
const bullet = (text: string, at = '2:00', lead = 'Carla') => ({ lead, text, at });

describe('the topics of a working meeting', () => {
    it('keeps a bullet the talk bears out, and drops invented numbers and words; a wrong time alone costs only the time', () => {
        const got = made({ topics: [topic([
            bullet('Carla thinks the nursery price of 450 euros for forty plants is fair.'),
            bullet('The nursery asked 900 euros for the plants.'),
            bullet('Members argued about a swimming pool behind the clubhouse.'),
            bullet('The wall keeps flooding the path.', '30:00'),
        ])] });
        expect(got.brief.levels!.topics).toEqual([{ title: 'The hedge', at: '01:00', bullets: [{ lead: 'Carla', text: 'Carla thinks the nursery price of 450 euros for forty plants is fair.', at: '02:00' }, { lead: 'Carla', text: 'The wall keeps flooding the path.' }] }]);
        expect(got.dropped).toBe(2);
    });
    it('drops a bullet that says a shown line, a lead nobody said, and a topic left empty', () => {
        const got = made({ topics: [
            topic([bullet('The hedge is planted in spring.', '1:00', '')], 'Said above'),
            topic([bullet('The old wall keeps flooding the path.', '1:00', 'Zelda')], 'The wall'),
        ] });
        expect(got.brief.levels!.topics).toEqual([{ title: 'The wall', at: '01:00', bullets: [{ text: 'The old wall keeps flooding the path.', at: '01:00' }] }]);
    });
    it('drops one invented bullet that stands alone', () => {
        const got = made({ topics: [topic([bullet('Members argued about a swimming pool behind the clubhouse.')])] });
        expect(got.brief.levels!.topics).toEqual([]);
        expect(got.dropped).toBe(1);
    });
    it('drops every unsupported bullet of a reply that is mostly unsupported: failed support is never read as a translation', () => {
        const got = made({ topics: [topic([
            bullet('Members argued about a swimming pool behind the clubhouse.'),
            bullet('The treasurer resigned after a quarrel over parking permits.'),
            bullet('Carla thinks the nursery price is fair.'),
        ])] });
        expect(got.brief.levels!.topics[0].bullets.map((b) => b.text)).toEqual(['Carla thinks the nursery price is fair.']);
    });
    it('keeps a translated reply when the note is set to another language than the talk, still checking its numbers', () => {
        const got = made({ topics: [topic([
            bullet('Die Baumschule verlangt 450 Euro, das findet Carla angemessen.'),
            bullet('Die Baumschule verlangt 900 Euro.'),
        ])] }, { noteLanguage: 'de' });
        expect(got.brief.levels!.topics[0].bullets.map((b) => b.text)).toEqual(['Die Baumschule verlangt 450 Euro, das findet Carla angemessen.']);
    });
    it('a row a topic tells has no second line under "Also said"; an untold one keeps it', () => {
        const told = made({ topics: [topic([bullet('The nursery quoted 450 euros for forty plants and Carla thinks that is fair.')])] });
        expect(told.brief.levels!.also.map((l) => l.id)).not.toContain('P1');
        expect(made(null).brief.levels!.also.map((l) => l.id)).toContain('P1');
    });
    it('a part told in brief is one callout with none of its topics', () => {
        const got = made({ topics: [topic([bullet('Carla thinks 450 euros is fair.')])] },
            { source: { ...source, briefParts: [{ title: 'Plants', brief: 'The price of the plants was discussed.', spans: [[0, 180]] }] } });
        expect(got.brief.levels!.topics).toEqual([{ title: 'Plants', bullets: [{ text: 'The price of the plants was discussed.' }] }]);
    });
});

describe('why, In short and the next meeting', () => {
    it('gives an action and a decision their why only as the talk said it', () => {
        const got = made({ why: { D1: 'The old wall keeps flooding the path.', A1: 'It saves 3000 euros a year.' } });
        expect(got.brief.sections.decided[0].under).toEqual([{ label: 'Why', text: 'The old wall keeps flooding the path.' }]);
        expect(got.actions[0].why).toBeUndefined();
        expect(made({ why: { A1: 'Carla thinks the price is fair.' } }).actions[0].why).toBe('Carla thinks the price is fair.');
    });
    it('takes a short bullet only with numbers that were said, else the counts line stays', () => {
        expect(made({ in_short: [{ text: 'The hedge goes in this spring.', ids: ['D1'] }] }).brief.bottom).toEqual([{ text: 'The hedge goes in this spring.', ids: ['D1'], by: 'model' }]);
        expect(made({ in_short: [{ text: 'The hedge costs 9000 euros.', ids: ['D1'] }] }).brief.bottom[0].by).toBe('code');
        expect(made({ in_short: [{ text: 'The nursery price is fair.', ids: [] }] }).brief.bottom[0]).toMatchObject({ by: 'model', ids: [] });
    });
    it('takes the next meeting only with words that stand and speak of a day', () => {
        const next = (quote: string) => made({ next_meeting: { day: '2027-01-12', quote, at: '6:40' } }).brief.levels!.next;
        expect(next('meet again on the twelfth of January')).toBe('2027-01-12');
        expect(next('we will meet again on 12 January for sure')).toBeUndefined();
        expect(next('again in the village hall')).toBeUndefined();
    });
});

describe('an information meeting', () => {
    const rows = ROWS.filter((r) => r.id !== 'A1');
    const info = { input: { ...INPUT, rows }, actions: [], source: { actionIds: [], unsure: [], briefParts: [] } };
    const ask = { text: 'Send your gardening hours to the secretary', who: 'everyone', by: 'Friday', quote: 'send your gardening hours to the club secretary', at: '5:00' };

    it('stays information, and code takes it back to working where two decisions were made', () => {
        expect(made({ kind: 'information' }, info).brief.levels!.kind).toBe('info');
        const two = [...rows, { id: 'D2', kind: 'decision' as const, text: 'The path is paved', at: '01:00' }];
        expect(made({ kind: 'information' }, { ...info, input: { ...INPUT, rows: two } }).brief.levels!.kind).toBe('levels');
        expect(made({ kind: 'information' }, { kind: 'levels' }).brief.levels!.kind).toBe('levels');
    });
    it('asks of the reader only what has words that stand', () => {
        expect(made({ kind: 'information', asks: [ask] }, info).actions).toEqual([{ text: 'Send your gardening hours to the secretary (by Friday)', owner: 'Anna Berg', at: '05:00' }]);
        expect(made({ kind: 'information', asks: [{ ...ask, quote: 'please keep up the good work everyone here' }] }, info).actions).toEqual([]);
    });
    it('an answered question of the reading stands under Questions and answers only; an unanswered one stays open', () => {
        const answered = made({ kind: 'information', questions: [{ question: 'Water money?', answer: 'It is not settled who pays for the water.', open: true, at: '3:20', id: 'Q1' }] }, info);
        expect(answered.brief.sections.open).toEqual([]);
        expect(answered.brief.levels!.questions).toEqual([{ id: 'Q1', q: 'Who pays for the water', a: 'It is not settled who pays for the water.', at: '03:20' }]);
        const open = made({ kind: 'information', questions: [{ question: 'Who pays for the water', answer: '', at: '3:20' }] }, info);
        expect(open.brief.sections.open.map((l) => l.id)).toEqual(['Q1']);
        expect(open.brief.levels!.questions).toBeUndefined();
    });
    it('a row told under "What is new or changing" is not said again under "Also said"', () => {
        const change = { what: 'The nursery quoted 450 euros for forty plants', at: '2:00' };
        expect(made({ kind: 'information' }, info).brief.levels!.also.map((l) => l.id)).toContain('P1');
        const told = made({ kind: 'information', changes: [change] }, info);
        expect(told.brief.levels!.changes).toHaveLength(1);
        expect(told.brief.levels!.also.map((l) => l.id)).not.toContain('P1');
    });
    it('renders with no list of decisions, no owner gaps and no empty section', () => {
        const got = made({ kind: 'information', changes: [{ what: 'The hedge is planted in spring', from: 'spring', at: '1:00', id: 'D1' }], terms: [{ term: 'nursery', text: 'Where the forty plants are quoted.', at: '2:00' }] }, info);
        const md = renderLevelsBody({ layout: 'info', brief: got.brief, actions: got.actions }, { writeId: 'w1', myNames: ['Anna Berg'] });
        expect(md).toContain('## What is new or changing');
        for (const absent of ['## Decided', '## Still open\n', '## Actions', '## Asked of you', 'needed', 'No owner yet']) expect(md, absent).not.toContain(absent);
        expect(lintLevels(md, 'info')).toEqual([]);
    });
});

describe('when the topics call fails (invariant 10)', () => {
    const run = async (reply: ReturnType<typeof ok> | ReturnType<typeof err>, over: Partial<GenerateMeetingPorts> = {}) => {
        const topics = vi.fn(async () => reply as never);
        const ports: GenerateMeetingPorts = {
            callLlm: async () => err('plaud-process-generate-failed'), spokenTasks: () => [], language: 'English', inputBudgetChars: 60_000, log: () => undefined,
            minutes: async () => ok({ actions: ACTIONS, markdown: '', brief: INPUT, levels: source }), layout: 'levels', topics, ...over,
        };
        return { result: await generateMeetingContent(LINES, ports, new AbortController().signal), topics };
    };

    it('a failed call is an error the queue tries again; its last try gives the note code makes, never the classic one', async () => {
        const first = await run(err('plaud-process-generate-failed'));
        expect(first.result).toEqual({ ok: false, error: 'plaud-process-generate-failed' });
        const last = await run(err('plaud-process-generate-failed'), { briefLastTry: true });
        expect(last.result.ok && last.result.value).toMatchObject({ layout: 'levels', brief: { bottom: [{ by: 'code' }] } });
    });
    it.each(['too-long', 'cut-off', 'unreadable'])('a reply that is %s gives the note code makes at once', async (why) => {
        const r = await run(err(why));
        expect(r.result.ok && r.result.value).toMatchObject({ layout: 'levels', brief: { levels: { topics: [] } } });
    });
    it('sends the reading and the whole transcript behind a head that never changes', async () => {
        const a = await run(ok({ topics: [] }));
        const [system, user] = a.topics.mock.calls[0] as unknown as [string, string];
        expect(system).not.toContain('hedge');
        expect(user).toContain('D1 |  | The hedge is planted in spring');
        expect(user).toContain('We meet again');
    });
});

describe('what a real meeting showed', () => {
    it('keeps a two-clause In short bullet whole', () => {
        const text = `The hedge is planted in spring because the old wall keeps flooding the path, ${'and the nursery price is fair, '.repeat(4)}which Carla agrees with.`;
        expect(text.length).toBeGreaterThan(160);
        expect(made({ in_short: [{ text, ids: [] }] }).brief.bottom[0].text).toBe(text);
    });
    it('drops a bullet that only says "it" once its lead is not taken', () => {
        const got = made({ topics: [topic([bullet('It keeps flooding the path.', '1:00', 'Zelda'), bullet('The old wall keeps flooding the path.', '1:00', 'Zelda')])] });
        expect(got.brief.levels!.topics[0].bullets.map((b) => b.text)).toEqual(['The old wall keeps flooding the path.']);
    });
});

describe('a reason that stands on no action line', () => {
    const reason = 'The nursery quoted before the frost.';
    const why = { A1: reason };
    const other = { input: { ...INPUT, reader: ['Carla'] } };
    it('stays on the action line when no bullet tells the action, never loose in a topic that only ran then', () => {
        const got = made({ why, topics: [topic([bullet('The hedge plants are wanted from the nursery.', '2:00'), bullet('The hedge plants go in by the wall.', '2:00')])] }, other);
        expect(got.brief.levels!.topics.flatMap((t) => t.bullets).filter((b) => b.lead === 'Why')).toEqual([]);
    });
    it('follows the bullet that tells the action', () => {
        const got = made({ why, topics: [topic([{ ...bullet('Ben takes the hedge plants on.'), ids: ['A1'] }, bullet('The old wall keeps flooding the path.', '1:00')])] }, other);
        const leads = got.brief.levels!.topics[0]?.bullets.map((b) => b.lead);
        expect(leads?.[leads.indexOf('Carla') + 1]).toBe('Why');
    });
});
