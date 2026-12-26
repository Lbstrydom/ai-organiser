import { describe, it, expect } from 'vitest';
import { planFiling, type PlanInput } from '../src/services/filing/filingChoices';

const DAY = 86400000;
const NOW = new Date('2026-12-17T12:00:00').getTime();
const input = (over: Partial<PlanInput> = {}): PlanInput => ({
    title: '2026-12-15 Scoring workshop', created: NOW - DAY, later: undefined, now: NOW, projectFolder: null, earlier: [],
    folders: ['1 Projects/Scoring', '2 Areas/Partners'], archive: '4 Archive', undecidedActions: false, haveRoots: true, ...over,
});

describe('planFiling: what the window offers', () => {
    it('suggestions come with their reason, and the archive is its own choice, last', () => {
        const p = planFiling(input());
        expect(p.suggestions).toEqual([{ folder: '1 Projects/Scoring', reason: 'title' }]);
        expect(p.archiveFirst).toBe(false);
        expect(p.archive).toBe('4 Archive');
    });

    it('no match: no suggestion, never a guess', () => {
        expect(planFiling(input({ title: 'Lunch' })).suggestions).toEqual([]);
    });

    it('trash is offered only when no action is undecided', () => {
        expect(planFiling(input()).trashOffered).toBe(true);
        expect(planFiling(input({ undecidedActions: true })).trashOffered).toBe(false);
    });

    it('later: tomorrow and next Monday', () => {
        expect(planFiling(input()).later).toEqual({ tomorrow: '2026-12-18', nextWeek: '2026-12-21' });
    });

    it('a note that came back after more than 14 days shows the archive first, with its date', () => {
        const p = planFiling(input({ created: NOW - 20 * DAY, later: '2026-12-01' }));
        expect(p.archiveFirst).toBe(true);
        expect(p.waitedSince).toBe('2026-11-27');
        expect(planFiling(input({ created: NOW - 20 * DAY })).archiveFirst).toBe(false);
        // Just added to a note: the folder of that note comes first
        expect(planFiling(input({ created: NOW - 20 * DAY, later: '2026-12-01', beside: '1 Projects/Boats' })).archiveFirst).toBe(false);
        expect(planFiling(input({ created: NOW - 5 * DAY, later: '2026-12-10' })).archiveFirst).toBe(false);
    });

    it('with no folders chosen the note goes to the archive the plugin keeps, and says how to choose', () => {
        const p = planFiling(input({ haveRoots: false, folders: [] }));
        expect(p.suggestions).toEqual([]);
        expect(p.chooseFoldersHint).toBe(true);
        expect(planFiling(input()).chooseFoldersHint).toBe(false);
    });
});
