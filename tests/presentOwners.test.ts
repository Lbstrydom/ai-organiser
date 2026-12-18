import { describe, expect, it } from 'vitest';
import type { SettledMinutes } from '../src/services/minutes/minutesEvidence';
import { presentOwners } from '../src/services/minutes/presentOwners';

const action = (id: string, owner: string, text: string) => ({ id, agenda_item_ref: null, text, owner, due_date: 'TBC', status: 'new', confidence: 'high', source_timecodes: ['01:00'] });
const settled = (actions: ReturnType<typeof action>[], evidence: SettledMinutes['evidence'] = {}, ownerOpen: string[] = []): SettledMinutes => ({
    json: { actions, notable_points: [{ id: 'N1', text: 'Peak use is at month end.', confidence: 'high' }], decisions: [] } as unknown as SettledMinutes['json'],
    evidence, decisionTimes: {}, apart: { small: [], proposed: [], dropped: [], open: [], later: [] }, unproven: ['A2'], unstated: [], ownerOpen, subjects: [],
    counts: { read: 0, main: 0, small: 0, proposed: 0, dropped: 0, joined: 0, unproven: 0, unusable: 0 },
});
const PRESENT = ['Louis Strydom', 'Kenneth Engblom'];

describe('only people at the meeting take on its actions', () => {
    it('work said for someone who was not there is what the meeting was told', () => {
        const s = presentOwners(settled([action('A1', 'Louis', 'Send the deck.'), action('A2', 'Chris', 'Add the missing CRM link.'), action('A3', 'Kenneth', 'Propose the bonus basis.')]), PRESENT, ['Louis']);
        expect(s.json.actions.map((a) => a.owner)).toEqual(['Louis', 'Kenneth']);
        expect(s.json.notable_points.map((p) => p.text)).toEqual(['Peak use is at month end.', 'Chris: add the missing CRM link.']);
        expect(s.unproven).toEqual([]);
    });
    it('an action nobody was named for goes to its confirmed speaker who was there, and only then', () => {
        const ev = (speaker: string, speakerConfirmed: boolean) => ({ state: 'agreed' as const, ownerGround: 'unclear' as const, speaker, speakerConfirmed });
        const s = presentOwners(settled(
            [action('A1', 'TBC', 'Do the segment research.'), action('A2', '', 'Help with the utilities list.'), action('A3', 'TBC', 'Book the room.')],
            { A1: ev('Louis Strydom', true), A2: ev('Louis Strydom', false), A3: ev('Speaker 3', true) }, ['A1'],
        ), PRESENT, ['Louis']);
        expect(s.json.actions.map((a) => a.owner)).toEqual(['Louis Strydom', '', 'TBC']);
        expect(s.ownerOpen).toEqual([]);
    });
    it('leaves a team, several people, and everything when nobody said who was there', () => {
        const all = [action('A1', 'G&D team', 'Research segments.'), action('A2', 'Chris and Thorsten', 'Agree terms.'), action('A3', 'Chris', 'Add the link.')];
        expect(presentOwners(settled(all), PRESENT, []).json.actions.map((a) => a.owner)).toEqual(['G&D team', 'Chris and Thorsten']);
        const none = settled(all);
        expect(presentOwners(none, [], [])).toBe(none);
    });
});
