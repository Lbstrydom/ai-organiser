import { describe, expect, it } from 'vitest';
import { nameFit } from '../src/services/meetingPipeline/people/nameSearch';

const fit = (typed: string, ...names: string[]): string | null => nameFit(typed, names);

describe('how a typed text finds a person', () => {
    it.each([
        ['anna berg', 'Anna Berg', 'exact'],
        ['Berg, Anna', 'Anna Berg', 'exact'],
        ['kim froberg', 'Kim Fröberg', 'exact'],
        ['Froberg', 'Kim Fröberg', 'start'],
        ['FRÖ', 'Kim Froberg', 'start'],
        ['an be', 'Anna Berg', 'start'],
        ['be an', 'Anna Berg', 'start'],
        ['ek', 'Mia Lind-Ek', 'start'],
        ['a an', 'Anna Axel', 'start'],
        ['an a', 'Axel Anna', 'start'],
        ['erg', 'Anna Berg', 'inside'],
        ['na be', 'Anna Berg', 'inside'],
        ['Jonatan', 'Joonatan Holm', 'close'],
        ['Joonnatan', 'Jonatan Holm', 'close'],
        ['Jona', 'Joonatan Holm', 'close'],
        ['Mat', 'Matt Holm', 'start'],
        ['Matt', 'Mat Holm', 'close'],
        ['Brega', 'Anna Berga', 'close'],
        ['Kristna', 'Kristina Holm', 'close'],
        ['Anna Brg', 'Anna Berg', null],
        ['Anna Brge', 'Anna Berge', 'close'],
        ['Cristofer', 'Kristoffer Holm', 'close'],
    ])('%s finds %s: %s', (typed, name, expected) => { expect(fit(typed, name)).toBe(expected); });

    it('a short word is never nearly another, and other people are not found', () => {
        expect([fit('Kim', 'Tim Holm'), fit('Bo', 'Jo Lund'), fit('Anna', 'Bo Lund'), fit('Martin', 'Karin Holm')]).toEqual([null, null, null, null]);
        // Two typed words need two words of the name.
        expect(fit('an an', 'Anna Berg')).toBeNull();
    });

    it('two typed words that are nearly the same two words are found in any order', () => {
        for (const [a, b, x, y] of [['Anna', 'Anne', 'Anne', 'Anya'], ['Alice', 'Alixe', 'Alixe', 'Alace']]) {
            for (const typed of [`${a} ${b}`, `${b} ${a}`]) for (const name of [`${x} ${y}`, `${y} ${x}`]) expect([typed, name, fit(typed, name)]).toEqual([typed, name, 'close']);
        }
        expect(fit('a '.repeat(49) + 'b', 'A '.repeat(50))).toBeNull();
    });

    it('a doubled letter is enough for a word of three', () => { expect(fit('Ana', 'Anna Berg')).toBe('close'); });

    it('any of the names counts, and the best one decides', () => {
        expect(fit('Jonatan', 'Joonatan Holm', 'Jonatan')).toBe('exact');
        expect(fit('jo', 'Bo Lund', 'Jojo')).toBe('start');
    });

    it('nothing typed finds nobody, and odd signs do no harm', () => {
        expect([fit('', 'Anna Berg'), fit('   ', 'Anna Berg'), fit('(', 'Anna Berg'), fit('-', 'Anna Berg'), fit('.', 'Anna Berg'), fit('a', '')]).toEqual([null, null, null, null, null, null]);
    });

    it('whatever stands in a name is still found', () => {
        for (const name of ['Anna Berg', "Mia O'Hara", 'Dr. Ed Fox', 'Lee (guest)', 'Åsa Öst-Ek', 'Anna  Berg']) {
            for (let from = 0; from < name.length; from++) for (let to = from + 1; to <= name.length; to++) {
                const part = name.slice(from, to);
                if (part.trim() !== '') expect([name, part, fit(part, name) !== null]).toEqual([name, part, true]);
            }
        }
    });
});
