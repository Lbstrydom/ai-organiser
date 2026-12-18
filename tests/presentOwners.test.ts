import { describe, expect, it } from 'vitest';
import type { SettledMinutes } from '../src/services/minutes/minutesEvidence';
import { presentOwners } from '../src/services/minutes/presentOwners';
import { leanMinutes } from '../src/services/meetingPipeline/leanMinutes';

const action = (id: string, owner: string, text: string, due = 'TBC') => ({ id, agenda_item_ref: 2, text, owner, due_date: due, status: 'new', confidence: 'high', source_timecodes: ['08:20'] });
const ev = (speaker = 'Louis Strydom', speakerConfirmed = true) => ({ state: 'agreed' as const, ownerGround: 'unclear' as const, at: '08:20', quote: 'q', speaker, speakerConfirmed });
const settled = (actions: ReturnType<typeof action>[], o: { evidence?: SettledMinutes['evidence']; ownerOpen?: string[]; unproven?: string[]; unstated?: string[] } = {}): SettledMinutes => ({
    json: { actions, notable_points: [], decisions: [], open_questions: [], risks: [], deferred_items: [], agenda: [], participants: [], metadata: {} } as unknown as SettledMinutes['json'],
    evidence: o.evidence ?? Object.fromEntries(actions.map((a) => [a.id, ev()])), decisionTimes: {}, apart: { small: [], proposed: [], dropped: [], open: [], later: [] },
    unproven: o.unproven ?? [], unstated: o.unstated ?? [], ownerOpen: o.ownerOpen ?? [], subjects: [],
    counts: { read: 0, main: 0, small: 0, proposed: 0, dropped: 0, joined: 0, unproven: 0, unusable: 0 },
});
const PRESENT = ['Louis Strydom', 'Kenneth Engblom'];
const owners = (s: SettledMinutes): string[] => s.json.actions.map((a) => a.owner ?? '');

describe('only people at the meeting take on its actions', () => {
    it('work said for someone who was not there is what the meeting was told, with its owner, time, day and agenda point', () => {
        const s = presentOwners(settled([action('A1', 'Louis', 'Send the deck.'), action('A2', 'Chris', 'Add the missing CRM link.', '2026-12-25'), action('A3', 'Kenneth', 'Propose the bonus basis.')]), PRESENT, ['Louis']);
        expect(owners(s)).toEqual(['Louis', 'Kenneth']);
        expect(s.apart.told).toEqual([{ text: 'Add the missing CRM link, by 2026-12-25.', owner: 'Chris', at: '08:20', agenda: 2 }]);
        expect(s.evidence.A2).toBeUndefined();
    });
    it('a full name is the same person only when the full name agrees; a first name only when one person has it', () => {
        const names = ['Louis Botha', 'louis strydom', 'Louis S.', 'Chris van der Merwe', 'chris', 'Kenneth'];
        const s = presentOwners(settled(names.map((n, i) => action(`A${i + 1}`, n, `Task ${i}.`))), PRESENT, []);
        expect(owners(s)).toEqual(['louis strydom', 'Louis S.', 'Kenneth']);
        expect(s.apart.told?.map((t) => t.owner)).toEqual(['Louis Botha', 'Chris van der Merwe', 'chris']);
        const two = presentOwners(settled([action('A1', 'Anna', 'Book it.'), action('A2', 'Anna Berg', 'Call.'), action('A3', 'Anna B.', 'Write.')]), ['Anna Bergman', 'Anna Lind'], []);
        expect(owners(two)).toEqual(['Anna', 'Anna B.']);
        expect(two.apart.told?.map((t) => t.owner)).toEqual(['Anna Berg']);
        const alias = presentOwners(settled([action('A1', 'Louis Botha', 'Ship.'), action('A2', 'Kenneth Berg', 'Fly.')]), ['Louis Strydom', 'Kenneth'], ['Louis']);
        expect(alias.apart.told?.map((t) => t.owner)).toEqual(['Louis Botha']);
        expect(owners(alias)).toEqual(['Kenneth Berg']);
    });
    it('an action whose words were not found, or that was not clearly agreed, keeps its flags and stays', () => {
        const s = presentOwners(settled([action('A1', 'Chris', 'Add the link.'), action('A2', 'Chris', 'Fix it.')], { unproven: ['A1'], unstated: ['A2'] }), PRESENT, []);
        expect(owners(s)).toEqual(['Chris', 'Chris']);
        expect(s.unproven).toEqual(['A1']);
        expect(s.unstated).toEqual(['A2']);
    });
    it('an action nobody was named for goes to its confirmed speaker who was there, and only then', () => {
        const s = presentOwners(settled(
            [action('A1', 'TBC', 'Do the segment research.'), action('A2', '', 'Help with the utilities list.'), action('A3', 'TBC', 'Book the room.'), action('A4', 'TBC', 'Call back.'), action('A5', 'Kenneth', 'Draft it.')],
            { evidence: { A1: ev(), A2: ev('Louis Strydom', false), A3: ev('Speaker 3'), A4: ev('Louis'), A5: ev() }, ownerOpen: ['A1', 'A5'] },
        ), PRESENT, ['Louis']);
        expect(owners(s)).toEqual(['Louis Strydom', '', 'TBC', 'Louis', 'Kenneth']);
        expect(s.ownerOpen).toEqual(['A5']);
    });
    it('leaves a team or several people, and changes nothing when nobody said who was there', () => {
        const all = [action('A1', 'G&D team', 'Research segments.'), action('A2', 'Chris and Thorsten', 'Agree terms.'), action('A3', 'Chris', 'Add the link.')];
        expect(owners(presentOwners(settled(all), PRESENT, []))).toEqual(['G&D team', 'Chris and Thorsten']);
        const none = settled(all);
        expect(presentOwners(none, [], [])).toBe(none);
    });
    it('the minutes list what the meeting was told under Informed, once', () => {
        const s = presentOwners(settled([action('A1', 'Louis', 'Send the deck.'), action('A2', 'Chris', 'Add the missing CRM link.')]), PRESENT, ['Louis']);
        const md = leanMinutes(s, '', { agenda: [], endSeconds: 3600, myNames: ['Louis'] }).render(new Set());
        expect(md).toMatch(/### Informed\n- Chris: Add the missing CRM link\. \(08:20\)/);
        expect(md.match(/CRM link/g)).toHaveLength(1);
    });
});

describe('the numbering of questions and what was put off', () => {
    it('is the same in the summary and the body when an empty one comes first', () => {
        const s = settled([]);
        s.apart.open = [{ text: '' }, { text: 'Budget approved?', at: '01:00' }, { text: 'Who approves the release?', at: '02:00' }];
        s.apart.later = [{ text: ' ' }, { text: 'Hiring plan.', at: '03:00' }];
        const lean = leanMinutes(s, '', { agenda: [], endSeconds: 3600, myNames: [] });
        const md = lean.render(new Set(['Q2', 'P2']));
        expect(md).not.toMatch(/Budget approved/);
        expect(md).not.toMatch(/Hiring plan/);
        expect(md).toMatch(/Who approves the release\?/);
    });
});
