/** Who a heard name most likely is, with and without an invite. All names are invented. */
import { describe, expect, it } from 'vitest';
import { fullerName, type CombinedPeople, type Person } from '../src/services/meetingPipeline/people/meetingPeople';
import { suggestName } from '../src/services/meetingPipeline/people/suggestName';

const person = (id: string, name: string, aliases: string[] = []): Person => ({ id, name, aliases });
const kept = (...list: Person[]): CombinedPeople => ({ people: new Map(list.map((p) => [p.id, p])), finalId: (id: string) => (list.some((p) => p.id === id) ? id : undefined) }) as unknown as CombinedPeople;
const invite = (...names: string[]): Array<{ name: string; id?: string }> => names.map((name) => ({ name }));

describe('with an invite', () => {
    it.each([
        ['the full name', 'Berg, Mara', ['Mara Berg'], 'Mara Berg'],
        ['a first name one person has', 'Mara', ['Mara Berg', 'Gus Holm'], 'Mara Berg'],
    ])('%s is sure', (_what, heard, names, expected) => {
        expect(suggestName(heard, invite(...names), kept())).toEqual({ kind: 'one', name: expected, sure: true });
    });

    it('a first name two have is a choice between the full names', () => {
        expect(suggestName('Mara', invite('Mara Berg', 'Mara Lind'), kept(person('1', 'Mara')))).toEqual({ kind: 'which', options: [{ name: 'Mara Berg' }, { name: 'Mara Lind' }] });
    });

    it('a kept alias finds the invitee, who is shown under the fuller name with their id', () => {
        const c = kept(person('1', 'Mara', ['Mimi']));
        expect(suggestName('Mimi', [{ name: 'Mara Berg', id: '1' }], c)).toEqual({ kind: 'one', name: 'Mara Berg', personId: '1', sure: true });
        expect(suggestName('Mara', [{ name: 'Mara', id: '1' }], kept(person('1', 'Mara Berg')))).toEqual({ kind: 'one', name: 'Mara Berg', personId: '1', sure: true });
    });

    it.each([[['Mara Berg', 'Mara']], [['Mara', 'Mara Berg']]])('somebody the invite names twice keeps the full name: %j', (names) => {
        const c = kept(person('1', 'Mara'));
        expect(suggestName('Mara', names.map((name) => ({ name, id: '1' })), c)).toEqual({ kind: 'one', name: 'Mara Berg', personId: '1', sure: true });
    });

    it.each([[['Mara Berg Lund', 'Mara Berg']], [['Mara Berg', 'Mara Berg Lund']]])('of two longer names the fullest one stays: %j', (names) => {
        expect(suggestName('Mara', names.map((name) => ({ name, id: '1' })), kept(person('1', 'Mara')))).toMatchObject({ name: 'Mara Berg Lund' });
    });

    it('a surname spelled nearly the same is not sure', () => {
        expect(suggestName('Mara Lindt', invite('Mara Lind'), kept())).toEqual({ kind: 'one', name: 'Mara Lind', sure: false });
    });

    it('nobody on it fits: the kept person or the heard name, not sure', () => {
        expect(suggestName('Gus', invite('Mara Lind'), kept(person('2', 'Gus Holm')))).toEqual({ kind: 'one', name: 'Gus Holm', personId: '2', sure: false, why: 'not-on-invite' });
        expect(suggestName('Eva', invite('Mara Lind'), kept())).toEqual({ kind: 'one', name: 'Eva', sure: false, why: 'not-on-invite' });
    });
});

describe('without an invite', () => {
    it('one kept person or an unknown name is sure; a shared first name is a choice; nothing heard is nothing', () => {
        expect(suggestName('Gus', [], kept(person('2', 'Gus Holm')))).toEqual({ kind: 'one', name: 'Gus Holm', personId: '2', sure: true });
        expect(suggestName('Eva', [], kept())).toEqual({ kind: 'one', name: 'Eva', sure: true });
        expect(suggestName('Gus', [], kept(person('2', 'Gus Holm'), person('3', 'Gus Ray')))).toEqual({ kind: 'which', options: [{ name: 'Gus Holm', personId: '2' }, { name: 'Gus Ray', personId: '3' }] });
        expect(suggestName('  ', [], kept())).toBeNull();
    });
});

it('a fuller name goes on where the kept one stops and was never theirs', () => {
    expect(fullerName(person('1', 'Mara'), 'Mara Berg')).toBe(true);
    expect(fullerName(person('1', 'Mara'), 'Gus Berg')).toBe(false);
    // Shortened by a rename: the old name is an alias and does not come back.
    expect(fullerName(person('1', 'Mara', ['Mara Berg']), 'Mara Berg')).toBe(false);
});
