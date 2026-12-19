import { describe, it, expect } from 'vitest';
import { raiseAvailable, meetingRowChoice, sweepItemRaisable, presentOthers, stepForName, searchPeople } from '../src/services/rhythm/raiseChoices';
import { buildPersonIndex, type PersonEntry } from '../src/services/rhythm/personNotes';

const person = (path: string, aliases: string[] = []): PersonEntry => ({ path, name: path.split('/').pop()!.replace(/\.md$/, ''), aliases, folder: path.slice(0, path.lastIndexOf('/')) });
const index = buildPersonIndex([person('5 People/Anna Berg.md', ['Anna']), person('5 People/Ben Olsen.md'), person('5 People/Cara.md', ['Sam']), person('5 People/Team/Dan.md', ['Sam']), person('5 People/Anja Lund.md')]);

describe('where Raise with… exists', () => {
    const on = { weeklyRhythm: true, featureFlags: { 'inbox-sweep': true }, peopleNotesFolder: '5 People' } as never;
    it('needs the switch, an inbox feature and a people folder', () => {
        expect(raiseAvailable(on)).toBe(true);
        expect(raiseAvailable({ ...(on as object), peopleNotesFolder: '' } as never)).toBe(false);
        expect(raiseAvailable({ ...(on as object), peopleNotesFolder: '   ' } as never)).toBe(false);
        expect(raiseAvailable({ ...(on as object), weeklyRhythm: false } as never)).toBe(false);
        expect(raiseAvailable({ ...(on as object), featureFlags: {} } as never)).toBe(false);
    });
});

describe('who can be raised', () => {
    it.each([
        ['open', 'mine', 'raise'], ['open', 'unassigned', 'raise'], ['open', 'other', 'track'], ['other-person', 'other', 'track'],
        ['queued', 'mine', 'none'], ['sent', 'mine', 'none'], ['done', 'mine', 'none'], ['failed', 'mine', 'none'], ['changed', 'mine', 'none'],
    ])('meeting row %s / %s: %s', (state, ownerKind, want) => expect(meetingRowChoice({ state, ownerKind })).toBe(want));
    it.each([['next_action', true], ['project', true], ['someday_maybe', true], ['waiting_for', false], ['anything else', false]])('sweep item %s: %s', (kind, want) => expect(sweepItemRaisable(kind)).toBe(want));
});

describe('the names to choose from', () => {
    it('the people who were there, without the person\'s own names, each once', () => {
        expect(presentOthers(['Louis Strydom', 'Anna Berg', 'anna  berg', 'Ben Olsen', ''], ['louis strydom'])).toEqual(['Anna Berg', 'Ben Olsen']);
    });
    it('one exact note is acted on; two notes with the alias are asked, with their folders; none is asked, same first name first', () => {
        expect(stepForName(index, 'Anna')).toMatchObject({ kind: 'found', person: { path: '5 People/Anna Berg.md' } });
        expect(stepForName(index, 'sam')).toMatchObject({ kind: 'ambiguous', candidates: [{ folder: '5 People' }, { folder: '5 People/Team' }] });
        const ask = stepForName(index, 'Anna Lund');
        expect(ask).toMatchObject({ kind: 'ask', make: 'Anna Lund' });
        if (ask.kind !== 'ask') return;
        expect(ask.sameFirstName.map((p) => p.name)).toEqual(['Anna Berg']);
        expect(ask.others.map((p) => p.name)).not.toContain('Anna Berg');
        expect(ask.sameFirstName.length + ask.others.length).toBe(5);
    });
    it('a search finds by file name or alias, capitals and spaces ignored', () => {
        expect(searchPeople(index, 'OLS').map((p) => p.name)).toEqual(['Ben Olsen']);
        expect(searchPeople(index, 'sam').map((p) => p.name)).toEqual(['Cara', 'Dan']);
        expect(searchPeople(index, '  ')).toEqual([]);
    });
});
