import { describe, expect, it } from 'vitest';
import { describeShortDay } from '../src/services/rhythm/bringBackOn';

describe('days shown in windows and notices', () => {
    it('a day is written as "21 December", with the year only when it is not this one; anything else is kept', () => {
        const now = Date.parse('2026-12-20T10:00:00');
        expect(describeShortDay('2026-12-21', now)).toBe('21 December');
        expect(describeShortDay('2027-01-05', now)).toBe('5 January 2027');
        expect(describeShortDay('2026-12-18 10:30', now)).toBe('2026-12-18 10:30');
        expect(describeShortDay('', now)).toBe('');
    });
});
