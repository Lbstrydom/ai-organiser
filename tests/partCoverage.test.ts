/**
 * Each part of a meeting told as the person chose: what a part told in brief keeps and leaves out. Pure; an invented meeting.
 */
import { describe, expect, it } from 'vitest';
import { settleEvidence, type SettledMinutes } from '../src/services/minutes/minutesEvidence';
import { reconcile, type ReconciledPart } from '../src/services/meetingPipeline/meetingParts';
import { briefLine, coverageView, withoutParts } from '../src/services/meetingPipeline/partCoverage';

const LINES = [
    { at: 0, speaker: 'Ben', text: 'First the hall: we book the hall for March.' },
    { at: 30, speaker: 'Anna', text: "I'll send the hall contract to Carl tomorrow." },
    { at: 70, speaker: 'Ben', text: 'Then the bikes: the bike shed is full again.' },
    { at: 90, speaker: 'Carl', text: "I'll ask the council for a second shed by Friday." },
    { at: 110, speaker: 'Anna', text: 'Maybe someone could paint the shed one day.' },
    { at: 130, speaker: 'Ben', text: 'The board already chose the green paint last week.' },
    { at: 150, speaker: 'Carl', text: 'We agree to keep the old shed open at night.' },
    { at: 170, speaker: 'Anna', text: 'I can tidy the bike list as well.' },
    { at: 240, speaker: 'Ben', text: 'Back to the hall: the hall needs new chairs.' },
];
const RAW = {
    understanding: { purpose: 'Plan the club year', subjects: [{ id: 'S1', title: 'Hall' }, { id: 'S2', title: 'Bikes' }] },
    parts: [
        { id: 'T1', title: 'The hall', spans: [['00:00', '01:00'], ['04:00', '04:30']], brief: 'The hall is booked for March.' },
        { id: 'T2', title: 'Bikes', spans: [['01:00', '04:00']], brief: 'The bike shed is full. A second shed is asked for.' },
    ],
    decisions: [
        { text: 'Book the hall for March', quote: 'we book the hall for March', source_timecodes: ['00:00'], state: 'agreed', part: 'T1' },
        { text: 'Green paint', quote: 'The board already chose the green paint', source_timecodes: ['02:10'], state: 'agreed', made: 'elsewhere', part: 'T2' },
        { text: 'Keep the old shed open at night', quote: 'We agree to keep the old shed open at night', source_timecodes: ['02:30'], state: 'agreed', part: 'T2' },
    ],
    actions: [
        { text: 'Send the hall contract', owner: 'Anna', quote: "I'll send the hall contract to Carl", source_timecodes: ['00:30'], state: 'agreed', weight: 'main', serves: 'S1', part: 'T1' },
        { text: 'Ask the council for a second shed', owner: 'Carl', due_date: '2026-12-25', quote: "I'll ask the council for a second shed", source_timecodes: ['01:30'], state: 'agreed', weight: 'main', serves: 'S2', part: 'T2' },
        { text: 'Paint the shed', owner: 'TBC', quote: 'someone could paint the shed one day', source_timecodes: ['01:50'], state: 'proposed', part: 'T2' },
        { text: 'Tidy the bike list', owner: 'Anna', quote: 'I can tidy the bike list as well', source_timecodes: ['02:50'], state: 'agreed', weight: 'small', serves: '', part: 'T2' },
    ],
    risks: [{ text: 'Shed theft', impact: 'bikes lost', part: 'T2' }, { text: 'Hall too small', part: 'T1' }],
    notable_points: [{ id: 'N1', text: 'The hall has a stage', part: 'T1' }, { id: 'N2', text: 'The shed holds 40 bikes', part: 'T2' }, { id: 'N3', text: 'Chairs are old', part: 'T1' }],
    open_questions: [{ text: 'Who pays the shed?', quote: 'the bike shed is full again', source_timecodes: ['01:10'], part: 'T2' }],
    deferred_items: [{ text: 'Bike repair day', reason: 'spring', part: 'T2' }],
};
const read = (): SettledMinutes => settleEvidence(RAW, LINES, { parts: true });
const levels = (settled: SettledMinutes, brief: string[]): ReconciledPart[] =>
    reconcile(null, settled.parts!).map((p) => (brief.includes(p.readId) ? { ...p, choice: 'brief', level: 'brief' } : p));

describe('the reading without parts', () => {
    it('has the shape of a reading that never asked for parts', () => {
        const on = read();
        const off = settleEvidence(RAW, LINES);
        // Fields the model gives that are no part of the reading pass through as before; the parts and the items' parts are gone
        const strip = (s: SettledMinutes): string => JSON.stringify(s, (k, v) => (k === 'part' || k === 'parts' ? undefined : v));
        expect(JSON.stringify(withoutParts(on))).not.toMatch(/"parts?"/);
        expect(strip(withoutParts(on))).toBe(strip(off));
        expect(Object.keys(withoutParts(on))).toEqual(Object.keys(off));
    });

    it('all full, or no parts at all, is that same reading', () => {
        const on = read();
        expect(coverageView(on, null)).toEqual(withoutParts(on));
        expect(coverageView(on, levels(on, []))).toEqual(withoutParts(on));
        // A part chosen brief without a short version is told in full
        const none = levels(on, ['T2']).map((p) => ({ ...p, brief: null }));
        expect(coverageView(on, none)).toEqual(withoutParts(on));
    });
});

describe('a part told in brief', () => {
    const on = read();
    const view = coverageView(on, levels(on, ['T2']));

    it('keeps its real commitments and its decisions made at the meeting', () => {
        expect(on.apart.small.map((a) => a.text)).toEqual(['Tidy the bike list']);
        expect(view.json.actions.map((a) => a.text)).toEqual(['Send the hall contract', 'Ask the council for a second shed']);
        expect(view.json.decisions.map((d) => d.text)).toEqual(['Book the hall for March', 'Keep the old shed open at night']);
        expect(view.evidence[view.json.actions[1].id]).toEqual(on.evidence[view.json.actions[1].id]);
    });

    it('leaves out its points, risks, questions, ideas, small follow-ups, what was put off and what was only announced', () => {
        expect(view.json.risks.map((r) => r.text)).toEqual(['Hall too small']);
        expect(view.json.open_questions).toEqual([]);
        expect(view.json.deferred_items).toEqual([]);
        expect(view.apart.small).toEqual([]);
        expect(view.apart.proposed).toEqual([]);
        expect(view.apart.open).toEqual([]);
        expect(view.apart.later).toEqual([]);
        expect(view.announced ?? []).toEqual([]);
        expect(view.counts).toMatchObject({ main: 2, small: 0, proposed: 0 });
        expect(JSON.stringify(view)).not.toMatch(/Shed theft|holds 40|Who pays|repair day|Paint the shed|Tidy the bike|Green paint/);
    });

    it('stands as one line, by its start among the points, in the order of the meeting', () => {
        // The chairs came up when the hall came back: the hall is one part, so its points stand at its first start
        expect(view.json.notable_points.map((p) => p.text)).toEqual(['The hall has a stage', 'Chairs are old', briefLine({ title: 'Bikes', brief: 'The bike shed is full. A second shed is asked for.' })]);
        expect(view.json.notable_points[2]).toMatchObject({ function: 'inform' });
        expect(briefLine({ title: 'Bikes', brief: 'It is full.' })).toBe('**Bikes** — It is full.');
    });

    it('a part that comes back is told once, at its first start', () => {
        const hall = coverageView(on, levels(on, ['T1', 'T2']));
        expect(hall.json.notable_points.map((p) => p.text)).toEqual([briefLine({ title: 'The hall', brief: 'The hall is booked for March.' }), briefLine({ title: 'Bikes', brief: 'The bike shed is full. A second shed is asked for.' })]);
        expect(hall.json.risks).toEqual([]);
    });

    it('an action with nobody clearly named is left out', () => {
        const unclear = { ...on, ownerOpen: [on.json.actions[1].id] };
        expect(coverageView(unclear, levels(on, ['T2'])).json.actions.map((a) => a.text)).toEqual(['Send the hall contract']);
        expect(coverageView(unclear, levels(on, ['T2'])).ownerOpen).toEqual([]);
    });

    it('follows the parts by this reading\'s ids, not the kept ones', () => {
        // The reading calls the bikes T2; the kept list called them T7
        const parts = reconcile([{ id: 'T1', choice: 'full', title: 'Hall', spans: [[0, 60], [240, 270]] }, { id: 'T7', choice: 'brief', title: 'Bikes', spans: [[60, 240]] }], on.parts!);
        expect(parts.map((p) => [p.readId, p.id, p.level])).toEqual([['T1', 'T1', 'full'], ['T2', 'T7', 'brief']]);
        expect(coverageView(on, parts)).toEqual(view);
    });

    it('a line the person added about a risk follows the risk to its new place', () => {
        const noted = { ...on, noted: [{ text: 'Locks ordered', about: 'R2' }, { text: 'Theft insured', about: 'R1' }] } as SettledMinutes;
        expect(coverageView(noted, levels(on, ['T2'])).noted).toEqual([{ text: 'Locks ordered', about: 'R1' }, { text: 'Theft insured' }]);
    });
});
