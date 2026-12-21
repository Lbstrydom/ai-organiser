/**
 * A remake accounts for the matters the note it replaces showed: one the new reading passed over comes back only when the transcript holds
 * its words, one it does not hold is dropped, and one the new reading tells in other words is never added twice. Invented content.
 */
import { describe, expect, it } from 'vitest';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';
import { minutesRows } from '../src/services/meetingPipeline/leanMinutes';
import { carryForward, priorMattersOf, type PriorMatter } from '../src/services/meetingPipeline/priorMatters';
import type { ExecBriefV1 } from '../src/services/meetingPipeline/execBriefShape';

const LINES = [
    { at: 0, speaker: 'Anna', text: 'Shall we start with the garden fence and the tent?' },
    { at: 20, speaker: 'Ben', text: 'The rental marquee might arrive damaged after the storm last night.' },
    { at: 120, speaker: 'Anna', text: 'We keep the summer party in the orchard, agreed.' },
    { at: 220, speaker: 'Ben', text: 'Should the neighbours contribute towards the hedge trimming costs?' },
    { at: 320, speaker: 'Cleo', text: 'Let us postpone the lantern purchase until spring.' },
    { at: 420, speaker: 'Anna', text: 'I will phone the florist tomorrow morning.' },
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
const LANTERN: PriorMatter = { kind: 'later', text: 'Lantern purchase until spring (the budget is spent)' };
const CATERER: PriorMatter = { kind: 'risk', text: 'The caterer cancelled the booking yesterday evening' };

describe('a remake that passed over earlier matters', () => {
    it('keeps each one the transcript holds, as its own kind, and drops the one it does not hold', () => {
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

describe('the matters of the previous version', () => {
    const brief = {
        sections: {
            decided: [{ id: 'D1', text: ORCHARD.text }],
            open: [{ id: 'Q1', text: HEDGE.text }, { id: 'R1', label: 'Risk', text: MARQUEE.text }, { id: 'P1', label: 'Put off', text: LANTERN.text }, { label: 'Options weighed', text: 'tent or marquee' }],
            worth: [{ id: 'N1', text: 'The florist opens at nine' }], added: [],
        },
    } as unknown as ExecBriefV1;
    it('are the lines of Decided and Still open the note still shows', () => {
        const note = `## Decided\n\n- ${ORCHARD.text}\n\n## Still open\n\n- Risk: ${MARQUEE.text}\n- Put off: ${LANTERN.text}\n`;
        expect(priorMattersOf(brief, note)).toEqual([ORCHARD, MARQUEE, LANTERN]);
    });
});
