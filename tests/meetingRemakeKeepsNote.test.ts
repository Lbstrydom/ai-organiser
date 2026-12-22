/**
 * A remake of the same talk never loses or changes what the note already says: every earlier line of Decided and Still open stays, its kind
 * and its words, and only a row of the new reading that adds a detail stands beside it. Each case is a failure seen on a real remake,
 * rebuilt with an invented garden-club meeting.
 */
import { describe, expect, it } from 'vitest';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';
import { minutesRows } from '../src/services/meetingPipeline/leanMinutes';
import { addsDetail, talkNamesOf, carryForward, type PriorMatter } from '../src/services/meetingPipeline/priorMatters';
import { figureSaid } from '../src/services/meetingPipeline/execBrief';
import { keepSettledBefore, listedBefore, meetingAgendaPoints } from '../src/services/meetingPipeline/meetingDocs/agendaCheck';
import { assemblePart, partLinesOf } from '../src/services/meetingPipeline/meetingDocs/documentBlock';

const LINES = [
    { at: 0, speaker: 'Anna', text: 'Welcome, the marquee and the plant stall first.' },
    { at: 60, speaker: 'Ben', text: 'The marquee goes on the south lawn this year, not the north lawn.' },
    { at: 120, speaker: 'Cleo', text: 'How we lay out the marquee, single, twin or a north lawn marquee, I would think about first.' },
    { at: 200, speaker: 'Ben', text: 'The plant stall will only be staffed on a best effort basis, the club may be away until March.' },
    { at: 300, speaker: 'Anna', text: 'Let us look at the pond pump again once the water drops to 60 or 70 cm.' },
    { at: 400, speaker: 'Cleo', text: 'The raffle prizes are paid by members, each member gives one prize.' },
];
const RAW = {
    metadata: { title: 'Garden club', date: '2026-12-16' },
    participants: [{ name: 'Anna' }, { name: 'Ben' }, { name: 'Cleo' }],
    agenda: [], decisions: [], risks: [], notable_points: [], open_questions: [], deferred_items: [], actions: [],
};
const reading = (raw: object = {}) => settleEvidence({ ...RAW, ...raw }, LINES, { day: '2026-12-16' });
const decision = (text: string, at: string, extra: object = {}) => ({ text, quote: text, source_timecodes: [at], state: 'agreed', made: 'here', ...extra });
const top = (out: ReturnType<typeof carryForward>) => minutesRows(out.settled).filter((r) => ['decision', 'announced', 'question', 'risk', 'proposed', 'later'].includes(r.kind)).map((r) => [r.kind, r.text]);

const SOUTH: PriorMatter = { kind: 'decision', text: 'The marquee will not be placed on the north lawn.' };
const LAYOUT: PriorMatter = { kind: 'later', text: 'Marquee layout (single marquee, twin marquee, north lawn marquee) (Cleo asked to think it over first)' };
const PUMP: PriorMatter = { kind: 'later', text: 'Look at the pond pump again once the water nears 60-70 cm (Anna proposed it)' };
const STALL: PriorMatter = { kind: 'risk', text: 'The plant stall is staffed on a best-effort basis only, and the club may be away until March.' };
const RAFFLE: PriorMatter = { kind: 'decision', text: 'Members pay for the raffle prizes.' };

describe('a remake of the same talk', () => {
    it('keeps two lines of one note that share words: an earlier line is matched only against the new reading, never another earlier line', () => {
        const out = carryForward(reading(), [SOUTH, LAYOUT], LINES);
        expect(out.carried).toEqual([SOUTH, LAYOUT]);
        expect(top(out)).toEqual(expect.arrayContaining([['decision', SOUTH.text], ['later', LAYOUT.text]]));
    });

    it('keeps an earlier line as it was written, its kind too, when the new reading tells the same matter as another kind', () => {
        const fresh = reading({ decisions: [decision('Check the pond pump in a month and talk about it once the water reaches 60 to 70 cm.', '05:00', { state: 'proposed' })] });
        expect(minutesRows(fresh).some((r) => r.kind === 'proposed')).toBe(true);
        const out = carryForward(fresh, [PUMP], LINES);
        expect(out.carried).toEqual([PUMP]);
        expect(top(out)).toEqual([['later', PUMP.text]]);
        expect(out.replaced).toBe(1);
    });

    it('keeps the earlier words of a matter the new reading words otherwise, and a detail only the earlier words had stays', () => {
        const fresh = reading({ risks: [{ text: 'The plant stall gets best-effort staffing only, and the club may not be around.' }] });
        const out = carryForward(fresh, [STALL], LINES);
        expect(top(out)).toEqual([['risk', STALL.text]]);
        expect(top(out).some(([, t]) => t.includes('March'))).toBe(true);
    });

    it('shows a row of the new reading that adds a detail beside the kept line, never in place of it and never dropped', () => {
        const fresh = reading({ risks: [{ text: 'The plant stall is staffed on a best-effort basis only, and the RHS permit is unconfirmed.' }] });
        const out = carryForward(fresh, [STALL], LINES);
        expect(top(out).map(([, t]) => t)).toEqual(expect.arrayContaining([STALL.text, 'The plant stall is staffed on a best-effort basis only, and the RHS permit is unconfirmed.']));
        expect(out.replaced).toBe(0);
    });

    it('gives the kept line the agenda point and the time of the row it stands for', () => {
        const fresh = reading({ decisions: [decision('Each member pays for one raffle prize.', '06:40', { agenda_item_ref: 2 })] });
        const out = carryForward(fresh, [RAFFLE], LINES);
        const row = minutesRows(out.settled).find((r) => r.text === RAFFLE.text);
        expect(row).toMatchObject({ kind: 'decision', agenda: 2, at: '06:40' });
        expect(minutesRows(out.settled).some((r) => r.text.startsWith('Each member'))).toBe(false);
    });

    it('ties a carried decision to the one agenda point whose words it says in full', () => {
        const out = carryForward(reading(), [RAFFLE], LINES, { agenda: ['Marquee', 'Raffle prizes', 'Plant stall staffing rota'] });
        expect(out.settled.json.decisions.find((d) => d.text === RAFFLE.text)?.agenda_item_ref).toBe(2);
    });

    it('still lets the new reading win after the talk changed', () => {
        const fresh = reading({ risks: [{ text: 'The plant stall is only staffed on a best-effort basis, and nobody may be there to help over the holidays.' }] });
        const out = carryForward(fresh, [STALL], LINES, { talkChanged: true });
        expect(out.carried).toEqual([]);
        expect(top(out)).toEqual([['risk', 'The plant stall is only staffed on a best-effort basis, and nobody may be there to help over the holidays.']]);
    });
});

describe('what counts as a detail the kept line lacks', () => {
    const kept = ['The marquee will not be placed on the north lawn.'];
    it.each([
        ['a number', 'The marquee will not be placed on the north lawn, which takes 40 people.'],
        ['a month', 'The marquee will not be placed on the north lawn before June.'],
        ['a name', 'The marquee will not be placed on the north lawn; Greenfield Hire agreed.'],
        ['a new clause of its own', 'The marquee will not be placed on the north lawn, and the bunting stays folded in storage.'],
    ])('%s', (_what, row) => expect(addsDetail(row, kept, kept)).toBe(true));
    it('the same matter in other words is no detail', () => {
        expect(addsDetail('The marquee goes somewhere other than the north lawn.', kept, kept)).toBe(false);
    });
    it('a name that opens the row counts when the talk names it; a word that only opens sentences does not', () => {
        const names = talkNamesOf([{ text: 'We asked Hilltop about the marquee and the lawn.' }, { text: 'Check the lawn first.' }]);
        expect(addsDetail('Hilltop will not place the marquee on the north lawn.', kept, kept, names)).toBe(true);
        expect(addsDetail('Check that the marquee is not placed on the north lawn.', kept, kept, names)).toBe(false);
        expect(addsDetail('Hilltop will not place the marquee on the north lawn.', kept, kept)).toBe(false);
    });
    it('a clause most of whose words are new counts, though one of them stands in the kept line', () => {
        expect(addsDetail('The marquee will not be placed on the north lawn; the lawn drainage needs a council permit.', kept, kept)).toBe(true);
    });
});

describe('a figure the brief would show twice', () => {
    it('is said by a line with its value and its subject, the words that only join the label left out', () => {
        expect(figureSaid({ label: 'Pond level at which to call the plumber', values: ['60 or 70 cm'] }, ['Call the plumber once the pond gets to 60 or 70 cm.'])).toBe(true);
    });
    it('a range is said by a line that holds all its numbers and half of its subject', () => {
        expect(figureSaid({ label: 'Pond level at which to call the plumber', values: ['60 or 70 cm'] }, ['Call in help once the pond nears 60-70 cm.'])).toBe(true);
        expect(figureSaid({ label: 'Pond level at which to call the plumber', values: ['60 or 70 cm'] }, ['Call in help once the pond nears 60 cm.'])).toBe(false);
    });
});

describe('the Agenda check of a remake', () => {
    const agenda = ['Marquee', 'Raffle prizes', 'Parking'];
    const said = [{ point: 2, discussed: true, at: '06:40' }, { point: 3, discussed: true, at: '07:00' }];
    const earlier = (lines: string[]) => `# Garden club\n\n<!-- aio:meeting-docs -->\n## Agenda check\n\n${assemblePart('aaaaaaaaaaaa', 'bbbbbbbbbbbb', lines)}\n<!-- /aio:meeting-docs -->\n`;
    it('keeps settled a point the earlier check counted as settled, when the new reading only says it was talked about', () => {
        const points = meetingAgendaPoints(agenda, [{ kind: 'decision', agenda: 1 }], said);
        expect(points.map((p) => p.state)).toEqual(['settled', 'discussed', 'discussed']);
        const before = partLinesOf(earlier(['2 of 3 agenda points settled', '- Parking: discussed, nothing recorded (07:00)']), 'aaaaaaaaaaaa');
        expect(before).not.toBeNull();
        const kept = keepSettledBefore(points, listedBefore(before ?? []), []);
        expect(kept.map((p) => p.state)).toEqual(['settled', 'settled', 'discussed']);
    });
    it('leaves a point as the new reading says when there is no earlier check of this agenda, or Still open says it', () => {
        const points = meetingAgendaPoints(agenda, [], said);
        expect(keepSettledBefore(points, null, []).map((p) => p.state)).toEqual(points.map((p) => p.state));
        expect(keepSettledBefore(points, [], ['- Raffle prizes']).map((p) => p.state)).toEqual(['unsure', 'discussed', 'settled']);
    });
});
