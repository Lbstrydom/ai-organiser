import { describe, expect, it } from 'vitest';
import { newestFirst, recordingLines } from '../src/ui/modals/plaudRowText';

const rec = (title: string, recorded = '2026-12-14', duration = '38m') => ({ id: 'f_s_aaaaaaaa', title, recorded, duration });

describe('recordings list text', () => {
    it('a title that is only the date and time becomes a plain day and time, with the length alone below', () => {
        const l = recordingLines(rec('2026-12-14 09:30:49'));
        expect(l.first).toMatch(/Monday/);
        expect(l.first).toMatch(/14/);
        expect(l.first).toMatch(/09:30/);
        expect(l.second).toBe('38m');
        expect(l.first).not.toContain('2026-12-14');
    });

    it('says the date once: no digits of the stamp appear in the second line', () => {
        const l = recordingLines(rec('2026-12-14 09:30:49'));
        expect(l.second).not.toMatch(/2026|09:30/);
    });

    it('a real title stays as it is, with the date and length below', () => {
        expect(recordingLines(rec('Budget workshop'))).toEqual({ first: 'Budget workshop', second: '2026-12-14 · 38m' });
    });

    it('a title that merely starts with a date is a real title', () => {
        expect(recordingLines(rec('2026-12-14 Budget workshop')).first).toBe('2026-12-14 Budget workshop');
    });

    it('two recordings in the same minute are ordered by the seconds', () => {
        const a = { ...rec('2026-12-14 09:30:01'), id: 'a' }; const b = { ...rec('2026-12-14 09:30:49'), id: 'b' };
        expect(newestFirst([a, b]).map((r) => r.id)).toEqual(['b', 'a']);
    });

    it('newest first, by date and then by the time in the title', () => {
        const a = rec('x', '2026-12-10'); const b = { ...rec('2026-12-14 08:00:00'), id: 'b' }; const c = { ...rec('2026-12-14 09:30:49'), id: 'c' };
        expect(newestFirst([a, b, c]).map((r) => r.id)).toEqual(['c', 'b', a.id]);
    });
});
