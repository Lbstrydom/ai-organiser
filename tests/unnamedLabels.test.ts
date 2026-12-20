import { describe, expect, it } from 'vitest';
import { joinLabels, unnamedLabels } from '../src/services/meetingPipeline/people/unnamedLabels';
import { titleWithoutDay } from '../src/utils/dateInTitle';

describe('speakers without a name', () => {
    it('lists those with no name, in order, and joins them', () => {
        const named = new Set(['Speaker 1']);
        expect(unnamedLabels(['Speaker 1', 'Speaker 2', 'Speaker 3'], named)).toEqual(['Speaker 2', 'Speaker 3']);
        expect(joinLabels(['Speaker 2', 'Speaker 3'])).toBe('Speaker 2 and Speaker 3');
        expect(joinLabels(['A', 'B', 'C'])).toBe('A, B and C');
        expect(joinLabels(['A'])).toBe('A');
        expect(unnamedLabels(['Speaker 1'], named)).toEqual([]);
    });
    it('a title that begins with its day is shown without it', () => {
        expect(titleWithoutDay('2026-12-18 Weekly sync', '2026-12-18')).toBe('Weekly sync');
        expect(titleWithoutDay('Weekly sync', '2026-12-18')).toBe('Weekly sync');
    });
});
