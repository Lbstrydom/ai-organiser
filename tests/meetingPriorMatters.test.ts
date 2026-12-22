/**
 * A remake accounts for the matters the note it replaces showed: one the new reading passed over comes back as the note said it; only when
 * the talk changed since the note was made must the transcript hold the whole line, every clause of it, or it is dropped; and one the new
 * reading tells in other words is never added twice. Invented content.
 */
import { describe, expect, it } from 'vitest';
import { settleEvidence, type SettledMinutes } from '../src/services/minutes/minutesEvidence';
import { minutesRows } from '../src/services/meetingPipeline/leanMinutes';
import { carryForward, priorMattersOf, type PriorMatter } from '../src/services/meetingPipeline/priorMatters';
import { heldAt } from '../src/services/meetingPipeline/heldTalk';
import { briefInputOf } from '../src/services/meetingPipeline/execBrief';
import type { ExecBriefV1 } from '../src/services/meetingPipeline/execBriefShape';

const LINES = [
    { at: 0, speaker: 'Anna', text: 'Shall we start with the garden fence and the tent?' },
    { at: 20, speaker: 'Ben', text: 'The rental marquee might arrive damaged after the storm last night.' },
    { at: 120, speaker: 'Anna', text: 'We keep the summer party in the orchard, agreed.' },
    { at: 220, speaker: 'Ben', text: 'Should the neighbours contribute towards the hedge trimming costs?' },
    { at: 320, speaker: 'Cleo', text: 'Let us postpone the lantern purchase until spring.' },
    { at: 335, speaker: 'Cleo', text: 'The hardware budget for decorations is exhausted already.' },
    { at: 420, speaker: 'Anna', text: 'I will phone the florist tomorrow morning.' },
    { at: 520, speaker: 'Ben', text: 'The pond repair waits for next year.' },
    { at: 3900, speaker: 'Cleo', text: 'The treasurer refused to sign the invoices for the stage.' },
];
const RAW = {
    metadata: { title: 'Garden', date: '2026-12-16' },
    participants: [{ name: 'Anna' }, { name: 'Ben' }, { name: 'Cleo' }],
    agenda: [], decisions: [], risks: [], notable_points: [], open_questions: [], deferred_items: [],
    actions: [{ text: 'Phone the florist.', owner: 'Anna', due_date: '2026-12-17', quote: 'I will phone the florist tomorrow', source_timecodes: ['07:00'], state: 'agreed', weight: 'main' }],
};
const reading = (raw: object = {}) => settleEvidence({ ...RAW, ...raw }, LINES, { day: '2026-12-16' });

const MARQUEE: PriorMatter = { kind: 'risk', text: 'The rental marquee might arrive damaged after the storm' };
const ORCHARD: PriorMatter = { kind: 'decision', text: 'The summer party stays in the orchard' };
const HEDGE: PriorMatter = { kind: 'question', text: 'Should the neighbours contribute towards the hedge trimming costs?' };
/** Put off, with a reason the talk holds as well */
const LANTERN: PriorMatter = { kind: 'later', text: 'Postpone the lantern purchase until spring (the hardware budget for decorations is exhausted)' };
/** The same, with a reason nobody said */
const LANTERN_WRONG: PriorMatter = { kind: 'later', text: 'Postpone the lantern purchase until spring (the treasurer refused to sign the invoices)' };
const CATERER: PriorMatter = { kind: 'risk', text: 'The caterer cancelled the booking yesterday evening' };

describe('a remake that passed over earlier matters', () => {
    it('after the talk changed: keeps each one the transcript holds whole, as its own kind, and drops the one it does not hold', () => {
        const out = carryForward(reading(), [MARQUEE, ORCHARD, HEDGE, LANTERN, CATERER], LINES, { talkChanged: true });
        expect(out.carried).toEqual([MARQUEE, ORCHARD, HEDGE, LANTERN]);
        expect(out.dropped).toEqual([CATERER]);
        const rows = minutesRows(out.settled).map((r) => [r.kind, r.text]);
        expect(rows).toEqual(expect.arrayContaining([
            ['risk', MARQUEE.text], ['decision', ORCHARD.text], ['question', HEDGE.text], ['later', LANTERN.text],
        ]));
        expect(rows.some(([, t]) => t.includes('caterer'))).toBe(false);
        // Each carried matter has the time its words were found at
        expect(out.settled.decisionTimes[out.settled.json.decisions[0].id]).toBe('02:00');
        expect(out.settled.apart.open[0].at).toBe('03:40');
        // A carried risk keeps its time too, as the minutes show it
        expect(minutesRows(out.settled).find((r) => r.kind === 'risk')).toMatchObject({ text: MARQUEE.text, at: '00:20' });
    });

    it('after the talk changed: drops a line whose first part the talk holds and whose reason it does not, and never trims it to the part found', () => {
        const out = carryForward(reading(), [LANTERN_WRONG], LINES, { talkChanged: true });
        expect(out).toMatchObject({ carried: [], dropped: [LANTERN_WRONG] });
        expect(minutesRows(out.settled).some((r) => r.text.includes('lantern'))).toBe(false);
        // Every clause is looked for by itself: brackets, "because", "since", a dash and a semicolon all split a line
        expect(heldAt('Postpone the lantern purchase until spring', LINES)).toBe(320);
        expect(heldAt('Postpone the lantern purchase until spring because the hardware budget for decorations is exhausted', LINES)).toBe(320);
        expect(heldAt('Postpone the lantern purchase until spring since the treasurer refused to sign the invoices', LINES)).toBeNull();
        expect(heldAt('Postpone the lantern purchase until spring - the treasurer refused to sign the invoices', LINES)).toBeNull();
        expect(heldAt('Postpone the lantern purchase until spring; it rains', LINES)).toBeNull();
        // Each clause is said, but an hour apart: no one stretch of talk holds the line
        expect(heldAt('The treasurer refused to sign the invoices', LINES)).toBe(3900);
        expect(heldAt('Postpone the lantern purchase until spring (the treasurer refused to sign the invoices)', LINES)).toBeNull();
        expect(carryForward(reading(), [LANTERN_WRONG], LINES, { talkChanged: true }).dropped).toEqual([LANTERN_WRONG]);
    });

    it('adds nothing twice: after the talk changed, a matter the new reading tells in other words stays as the new reading says it', () => {
        const fresh = reading({ risks: [{ text: 'Storm damage to the rented marquee is possible on arrival.' }], decisions: [
            { text: 'The summer party is held in the orchard.', quote: 'We keep the summer party in the orchard', source_timecodes: ['02:00'], state: 'agreed', made: 'here' },
        ] });
        const out = carryForward(fresh, [MARQUEE, ORCHARD], LINES, { talkChanged: true });
        expect(out.carried).toEqual([]);
        expect(out.settled).toBe(fresh);
    });

    it('adds nothing twice: with the talk unchanged, the earlier words stay and the new reading\'s row for the same matter goes', () => {
        const fresh = reading({ risks: [{ text: 'Storm damage to the rented marquee is possible on arrival.' }], decisions: [
            { text: 'The summer party is held in the orchard.', quote: 'We keep the summer party in the orchard', source_timecodes: ['02:00'], state: 'agreed', made: 'here' },
        ] });
        const out = carryForward(fresh, [MARQUEE, ORCHARD], LINES);
        expect(out.carried).toEqual([MARQUEE, ORCHARD]);
        expect(out.replaced).toBe(2);
        const rows = minutesRows(out.settled).filter((r) => r.kind === 'risk' || r.kind === 'decision').map((r) => [r.kind, r.text, r.at]);
        // Each kept line takes the time of the row it stands for, or the talk's when the row had none
        expect(rows).toEqual([['decision', ORCHARD.text, '02:00'], ['risk', MARQUEE.text, '00:20']]);
    });

    it('changes nothing without earlier matters, and keeps a matter too short to judge unless a line of the new reading says it whole', () => {
        const fresh = reading();
        expect(carryForward(fresh, [], LINES).settled).toBe(fresh);
        const SHORT: PriorMatter = { kind: 'risk', text: 'Storm damage' };
        expect(carryForward(fresh, [SHORT], LINES).carried).toEqual([SHORT]);
        const told = reading({ risks: [{ text: 'Storm damage to the rented marquee is possible on arrival.' }] });
        expect(carryForward(told, [SHORT], LINES, { talkChanged: true })).toEqual({ settled: told, carried: [], dropped: [], replaced: 0 });
        // The same talk: the line stays as the note says it; a row that says it whole goes, one that says more stays beside it
        const whole = reading({ risks: [{ text: 'Storm damage is possible.' }] });
        const same = carryForward(whole, [SHORT], LINES);
        expect(same).toMatchObject({ carried: [SHORT], replaced: 1 });
        expect(minutesRows(same.settled).filter((r) => r.kind === 'risk' && r.text !== '').map((r) => r.text)).toEqual([SHORT.text]);
        const more = carryForward(told, [SHORT], LINES);
        expect(more).toMatchObject({ carried: [SHORT], replaced: 0 });
        expect(minutesRows(more.settled).filter((r) => r.kind === 'risk').map((r) => r.text)).toEqual(['Storm damage to the rented marquee is possible on arrival.', SHORT.text]);
    });

    it('with the talk unchanged, keeps every line the new reading passed over, even one the talk does not hold word for word', () => {
        const out = carryForward(reading(), [MARQUEE, LANTERN_WRONG, CATERER], LINES);
        expect(out.carried).toEqual([MARQUEE, LANTERN_WRONG, CATERER]);
        expect(out.dropped).toEqual([]);
        const rows = minutesRows(out.settled);
        expect(rows.filter((r) => r.kind === 'risk').map((r) => r.text)).toEqual([MARQUEE.text, CATERER.text]);
        // The time stays where the talk holds the line, and a line it does not hold has none
        expect(rows.find((r) => r.text === MARQUEE.text)?.at).toBe('00:20');
        expect(rows.find((r) => r.text === CATERER.text)?.at).toBeUndefined();
    });
});

describe('a put-off line carried by a remake', () => {
    const parts = { checks: '', shape: '', documents: [] };
    const laterRows = (s: SettledMinutes) => briefInputOf(s, parts, [], ['Anna']).rows.filter((r) => r.kind === 'later').map((r) => [r.text, r.reason ?? '']);
    it('keeps its own reason, and the reading\'s own put-off keeps its own, however the lists line up', () => {
        const fresh = reading({ deferred_items: [{ text: 'Pond repair', reason: 'no budget this year' }] });
        const out = carryForward(fresh, [LANTERN], LINES);
        expect(out.carried).toEqual([LANTERN]);
        expect(laterRows(out.settled)).toEqual([['Pond repair: no budget this year', 'no budget this year'], [LANTERN.text, '']]);
        // The reading's deferred items no longer line up with its put-off rows: reasons still go by their words, never by their place
        const unequal: SettledMinutes = { ...out.settled, json: { ...out.settled.json, deferred_items: [{ id: 'D9', text: 'Fence paint', reason: 'too wet' }, ...out.settled.json.deferred_items] } };
        expect(laterRows(unequal)).toEqual([['Pond repair: no budget this year', 'no budget this year'], [LANTERN.text, '']]);
    });
});

describe('the matters of the previous version', () => {
    const brief = {
        sections: {
            decided: [{ id: 'D1', text: ORCHARD.text }],
            open: [{ id: 'Q1', text: HEDGE.text }, { id: 'R1', label: 'Risk', text: MARQUEE.text }, { id: 'P1', label: 'Put off', text: LANTERN.text }, { label: 'Options weighed', text: 'tent or marquee' }],
            worth: [{ id: 'N1', text: 'The florist opens at nine' }], added: [],
        },
    } as unknown as ExecBriefV1;
    it('are the lines of Decided and Still open the note still shows there', () => {
        const note = `## Decided\n\n- ${ORCHARD.text}\n\n## Still open\n\n- Risk: ${MARQUEE.text}\n- Put off: ${LANTERN.text}\n`;
        expect(priorMattersOf(brief, note)).toEqual([ORCHARD, MARQUEE, LANTERN]);
    });
    // The person changed the line: the line is theirs, and it is carried as they wrote it, never as the old matter
    for (const [what, edited] of [
        ['a negation put in front', `Do not approve: ${ORCHARD.text}`],
        ['a verdict put after it', `${ORCHARD.text} — dismissed`],
        ['a label put in front', `Rejected alternative: ${ORCHARD.text}`],
    ] as const) {
        it(`carry a line the person changed in their own words: ${what}`, () => {
            const note = `## Decided\n\n- ${edited}\n\n## Still open\n\n- Risk: ${MARQUEE.text}\n`;
            expect(priorMattersOf(brief, note)).toEqual([{ kind: 'decision', text: edited }, MARQUEE]);
        });
    }
    it('count a line the same when only case, punctuation, the bullet or a quote mark differ', () => {
        const note = `## Decided\n\n* ${ORCHARD.text.toUpperCase()}.\n\n## Still open\n\n> - risk:  ${MARQUEE.text}!\n`;
        expect(priorMattersOf(brief, note)).toEqual([ORCHARD, MARQUEE]);
    });
    it('leave out a line taken out of those sections, though its words stand elsewhere in the note', () => {
        const note = `## Decided\n\n- ${ORCHARD.text}\n\n## Still open\n\n- Risk: ${MARQUEE.text}\n\n## Worth knowing\n\n- ${HEDGE.text}\n\n> ${LANTERN.text}\n`;
        expect(priorMattersOf(brief, note)).toEqual([ORCHARD, MARQUEE]);
    });
});
