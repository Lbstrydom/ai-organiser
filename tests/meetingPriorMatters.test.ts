/**
 * A remake accounts for the matters the note it replaces showed: one the new reading passed over comes back only when the transcript holds
 * the whole line, every clause of it; one it does not hold, in whole or in part, is dropped; and one the new reading tells in other words is
 * never added twice. Invented content.
 */
import { describe, expect, it } from 'vitest';
import { settleEvidence, type SettledMinutes } from '../src/services/minutes/minutesEvidence';
import { minutesRows } from '../src/services/meetingPipeline/leanMinutes';
import { carryForward, priorMattersOf, wholeLineAt, type PriorMatter } from '../src/services/meetingPipeline/priorMatters';
import { talkTimes } from '../src/services/meetingPipeline/talkTimes';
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
    it('keeps each one the transcript holds whole, as its own kind, and drops the one it does not hold', () => {
        const out = carryForward(reading(), [MARQUEE, ORCHARD, HEDGE, LANTERN, CATERER], LINES);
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

    it('drops a line whose first part the talk holds and whose reason it does not, and never trims it to the part found', () => {
        const out = carryForward(reading(), [LANTERN_WRONG], LINES);
        expect(out).toMatchObject({ carried: [], dropped: [LANTERN_WRONG] });
        expect(minutesRows(out.settled).some((r) => r.text.includes('lantern'))).toBe(false);
        // Every clause is looked for by itself: brackets, "because", "since", a dash and a semicolon all split a line
        const clock = talkTimes(LINES);
        expect(wholeLineAt('Postpone the lantern purchase until spring', clock)).toBe(320);
        expect(wholeLineAt('Postpone the lantern purchase until spring because the hardware budget for decorations is exhausted', clock)).toBe(320);
        expect(wholeLineAt('Postpone the lantern purchase until spring since the treasurer refused to sign the invoices', clock)).toBeNull();
        expect(wholeLineAt('Postpone the lantern purchase until spring - the treasurer refused to sign the invoices', clock)).toBeNull();
        expect(wholeLineAt('Postpone the lantern purchase until spring; it rains', clock)).toBeNull();
        // Each clause is said, but an hour apart: no one stretch of talk holds the line
        expect(wholeLineAt('The treasurer refused to sign the invoices', clock)).toBe(3900);
        expect(wholeLineAt('Postpone the lantern purchase until spring (the treasurer refused to sign the invoices)', clock)).toBeNull();
        expect(carryForward(reading(), [LANTERN_WRONG], LINES).dropped).toEqual([LANTERN_WRONG]);
    });

    it('adds nothing twice: a matter the new reading tells in other words stays as the new reading says it', () => {
        const fresh = reading({ risks: [{ text: 'Storm damage to the rented marquee is possible on arrival.' }], decisions: [
            { text: 'The summer party is held in the orchard.', quote: 'We keep the summer party in the orchard', source_timecodes: ['02:00'], state: 'agreed', made: 'here' },
        ] });
        const out = carryForward(fresh, [MARQUEE, ORCHARD], LINES);
        expect(out.carried).toEqual([]);
        expect(out.settled).toBe(fresh);
    });

    it('changes nothing without earlier matters, and leaves a matter too short to judge to the new reading', () => {
        const fresh = reading();
        expect(carryForward(fresh, [], LINES).settled).toBe(fresh);
        expect(carryForward(fresh, [{ kind: 'risk', text: 'Storm damage' }], LINES)).toEqual({ settled: fresh, carried: [], dropped: [] });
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
    // The person changed the line: the line is theirs, and the old matter is not carried over it
    for (const [what, edited] of [
        ['a negation put in front', `- Do not approve: ${ORCHARD.text}`],
        ['a verdict put after it', `- ${ORCHARD.text} — dismissed`],
        ['a label put in front', `- Rejected alternative: ${ORCHARD.text}`],
    ] as const) {
        it(`leave out a line the person changed: ${what}`, () => {
            const note = `## Decided\n\n${edited}\n\n## Still open\n\n- Risk: ${MARQUEE.text}\n`;
            expect(priorMattersOf(brief, note)).toEqual([MARQUEE]);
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
