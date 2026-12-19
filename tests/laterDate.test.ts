import { describe, it, expect } from 'vitest';
import { isSetAside, laterChoices, nextDueAt, parseLaterDay, removeLaterText, setLaterText, validateLaterDay, LATER_KEY } from '../src/services/filing/laterDate';

// 2026-12-17 is a Thursday. All days are the computer's own calendar days.
const at = (day: string, hh = 12): number => new Date(`${day}T${String(hh).padStart(2, '0')}:00:00`).getTime();
const NOW = at('2026-12-17');

describe('laterDate: one rule for aio-later', () => {
    it('the key is aio-later and only a real calendar day counts', () => {
        expect(LATER_KEY).toBe('aio-later');
        expect(parseLaterDay('2026-12-20')).toEqual({ year: 2026, month: 12, day: 20 });
        for (const bad of ['2026-02-30', '2026-13-01', '20-12-2026', 'tomorrow', '', 7, null, undefined, '2026-12-2']) expect(parseLaterDay(bad), String(bad)).toBeNull();
    });

    it('a note is set aside only on days after today; today and unreadable dates are due', () => {
        expect(isSetAside('2026-12-18', NOW)).toBe(true);
        expect(isSetAside('2026-12-17', NOW)).toBe(false);
        expect(isSetAside('2026-12-16', NOW)).toBe(false);
        expect(isSetAside('soon', NOW)).toBe(false);
        expect(isSetAside(undefined, NOW)).toBe(false);
    });

    it('it comes back from the start of its own day, even in the early hours', () => {
        expect(isSetAside('2026-12-18', at('2026-12-17', 23))).toBe(true);
        expect(isSetAside('2026-12-18', new Date('2026-12-18T00:00:00').getTime())).toBe(false);
    });

    it('the next due moment is the earliest future day\'s start, or none', () => {
        expect(nextDueAt(['2026-12-25', '2026-12-18', 'junk', '2026-12-10'], NOW)).toBe(new Date('2026-12-18T00:00:00').getTime());
        expect(nextDueAt(['2026-12-10'], NOW)).toBeNull();
        expect(nextDueAt([], NOW)).toBeNull();
    });

    it('the choices: tomorrow, and next week is the coming Monday (a full week when it is Monday)', () => {
        expect(laterChoices(NOW)).toEqual({ tomorrow: '2026-12-18', nextWeek: '2026-12-21' });
        expect(laterChoices(at('2026-12-21'))).toEqual({ tomorrow: '2026-12-22', nextWeek: '2026-12-28' });
        expect(laterChoices(at('2026-12-31'))).toEqual({ tomorrow: '2027-01-01', nextWeek: '2027-01-04' });
    });

    it('a picked date must be a real day after today', () => {
        expect(validateLaterDay('2027-03-01', NOW)).toEqual({ ok: true, value: '2027-03-01' });
        expect(validateLaterDay('2026-12-17', NOW).ok).toBe(false);
        expect(validateLaterDay('2026-12-01', NOW).ok).toBe(false);
        expect(validateLaterDay('nope', NOW).ok).toBe(false);
    });

    it('writes the date as one frontmatter line, and removes only that line', () => {
        const plain = '# Title\nbody\n';
        const set = setLaterText(plain, '2026-12-20');
        expect(set.ok && set.value).toBe('---\naio-later: "2026-12-20"\n---\n# Title\nbody\n');
        const again = setLaterText('---\ntitle: x\naio-later: "2026-12-20"\n---\nbody\n', '2027-01-04');
        expect(again.ok && again.value).toBe('---\ntitle: x\naio-later: "2027-01-04"\n---\nbody\n');
        expect(removeLaterText('---\ntitle: x\naio-later: "2026-12-20"\ntags: [a]\n---\nbody\naio-later: keep\n')).toBe('---\ntitle: x\ntags: [a]\n---\nbody\naio-later: keep\n');
        expect(removeLaterText('no frontmatter\n')).toBe('no frontmatter\n');
        expect(removeLaterText('---\ntitle: x\n---\nbody\n')).toBe('---\ntitle: x\n---\nbody\n');
    });
});

describe('removeLaterText: the whole property', () => {
    it('removes a quoted key and the indented or list lines under it, and nothing else', () => {
        expect(removeLaterText('---\ntitle: x\n"aio-later": "2026-12-20"\ntags: [a]\n---\nb\n')).toBe('---\ntitle: x\ntags: [a]\n---\nb\n');
        expect(removeLaterText('---\ntitle: x\naio-later: |\n  tomorrow\ntags: [a]\n---\nb\n')).toBe('---\ntitle: x\ntags: [a]\n---\nb\n');
        expect(removeLaterText('---\naio-later:\n- a\n- b\ntitle: x\n---\nb\n')).toBe('---\ntitle: x\n---\nb\n');
    });
});

describe('removeLaterText: a blank line inside the value', () => {
    it('removes the whole block scalar', () => {
        expect(removeLaterText('---\naio-later: |\n  tomorrow\n\n  next week\ncategory: Work\n---\nb\n')).toBe('---\ncategory: Work\n---\nb\n');
    });
});
