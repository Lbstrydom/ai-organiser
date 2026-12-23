/** Names from an invite, written the many ways invites write them, against the kept people. All names are invented. */
import { describe, it, expect } from 'vitest';
import { parseInvite, readInvite } from '../src/services/meetingPipeline/people/inviteList';
import { displayName, nearName, sameFullName } from '../src/services/meetingPipeline/people/personName';
import { addPatch, applyPatch, combinePeople, keptPerson, matchInvitee, matchSuggestion, renamePatch, sameNameKey, answerPatch, presentNow } from '../src/services/meetingPipeline/people/meetingPeople';
import { emptyPeopleFile, type PeopleFile } from '../src/services/meetingPipeline/people/peopleFile';
import { idOf } from './helpers/testUtils';
import { buildInvitePicturePrompt } from '../src/services/prompts/invitePrompts';

function kept(...names: string[]): PeopleFile {
    let file = emptyPeopleFile('aaaaaaaaaaaaaaaa');
    names.forEach((name, i) => { file = applyPatch(file, addPatch(combinePeople([file]), idOf(i + 1), name)); });
    return file;
}
const match = (names: string[], name: string, invited: string[] = [name]) => {
    const m = matchInvitee(combinePeople([kept(...names)]), name, invited);
    return m.kind === 'new' ? 'new' : m.kind === 'question' ? `question: ${m.options.map((p) => p.name).sort().join(' / ')}` : `${m.kind}: ${m.person.name}`;
};

describe('one name written two ways', () => {
    it.each([
        ['Berg, Anna', 'Anna Berg'],
        ['Berg Anna', 'Anna Berg'],
        ['ANNA   BERG', 'Anna Berg'],
        ['Zoë Ångström', 'Zoe Angstrom'],
        ['Anna Berg (External)', 'Anna Berg'],
        ['Berg, Anna (Finance Department)', 'Anna Berg'],
        ['Dr. Anna Berg', 'Anna Berg'],
        ['Anna Berg, PhD', 'Anna Berg'],
        ['van der Berg, Jan', 'Jan van der Berg'],
        ['Dubois-Martin, Anne-Marie', 'Anne-Marie Dubois-Martin'],
        ['Anne Marie Dubois Martin', 'Anne-Marie Dubois-Martin'],
        ['Garcia Lopez, Maria', 'Maria Garcia Lopez'],
    ])('%s is %s', (a, b) => { expect(sameFullName(a, b)).toBe(true); });
    it('another surname, or a longer name, is somebody else', () => {
        expect(sameFullName('Anna Berg', 'Anna Holm')).toBe(false);
        expect(sameFullName('Anna', 'Anna Berg')).toBe(false);
        expect(sameFullName('Jan van der Berg', 'Jan Berg')).toBe(false);
        expect(displayName('Berg, Anna')).toBe('Anna Berg');
    });
    it('typed and suggested names find the kept person, and the stored key is unchanged', () => {
        const c = combinePeople([kept('Anna Berg', 'Bo Lund')]);
        expect([keptPerson(c, 'Berg, Anna')?.name, matchSuggestion(c, 'Lund Bo')?.name]).toEqual(['Anna Berg', 'Bo Lund']);
        expect(sameNameKey('Berg, Anna')).toBe('berg, anna');
    });
});

describe('a name on the invite among the kept people', () => {
    it('is the kept person, however it is written', () => {
        expect(match(['Anna Berg'], 'Berg, Anna (External)')).toBe('kept: Anna Berg');
        expect(match(['Anna Berg'], 'Anna')).toBe('kept: Anna Berg');
    });
    it('offers the surname to a person kept by first name only', () => {
        expect(match(['Anna'], 'Anna Berg')).toBe('surname: Anna');
    });
    it('asks when two share a first name, on either side', () => {
        expect(match(['Anna Berg', 'Anna Holm'], 'Anna')).toBe('question: Anna Berg / Anna Holm');
        expect(match(['Anna'], 'Anna Berg', ['Anna Berg', 'Anna Holm'])).toBe('question: Anna');
        expect(match(['Anna Berg'], 'Anna', ['Anna', 'Anna Holm'])).toBe('question: Anna Berg');
    });
    it('never merges another surname, and one letter off is only a question', () => {
        expect(match(['Anna Berg'], 'Anna Holm')).toBe('new');
        expect(match(['Anna Berg'], 'Anna Borg')).toBe('question: Anna Berg');
        expect(nearName('Jon', 'Jan')).toBe(false);
        expect(keptPerson(combinePeople([kept('Anna Berg')]), 'Anna Borg')).toBeUndefined();
    });
    it('a surname accepted through the rename keeps older answers linked and the old name as an alias', () => {
        let file = kept('Anna');
        file = applyPatch(file, answerPatch(combinePeople([file]), idOf(50), { id: idOf(60), kind: 'named', recorded: '2026-01-01', present: [idOf(1)], labels: [{ label: 'Speaker 1', name: 'Anna', personId: idOf(1) }] }));
        file = applyPatch(file, renamePatch(combinePeople([file]), idOf(1), 'Anna Berg')!);
        const c = combinePeople([file]);
        expect([...c.people.values()]).toEqual([{ id: idOf(1), name: 'Anna Berg', aliases: ['Anna'] }]);
        expect(presentNow(c, c.live.get(idOf(50))![0])).toEqual([idOf(1)]);
    });
});

describe('text copied from an invite', () => {
    it('reads an Outlook line of "Surname, First <mail>;" and keeps no address', () => {
        const names = parseInvite('Berg, Anna <anna.berg@example.com>; Lund, Bo (External) <bo@example.org>; van der Holm, Gus <g@example.com>');
        expect(names).toEqual(['Anna Berg', 'Bo Lund', 'Gus van der Holm']);
        expect(names.join(' ')).not.toContain('@');
    });
    it('reads a Teams list with roles and answers', () => {
        expect(parseInvite('Anna Berg\nOrganizer\nBo Lund (Guest)\nAccepted\nDora Falk\nNo response\n')).toEqual(['Anna Berg', 'Bo Lund', 'Dora Falk']);
    });
    it('reads a tracking table and labelled lines', () => {
        expect(parseInvite('Name\tAttendance\tResponse\nBerg, Anna\tRequired Attendee\tAccepted\nLund, Bo\tOptional Attendee\tNone')).toEqual(['Anna Berg', 'Bo Lund']);
        expect(parseInvite('Required: Anna Berg, Bo Lund\nOptional: Dora Falk')).toEqual(['Anna Berg', 'Bo Lund', 'Dora Falk']);
    });
    it('splits a comma list and keeps a single "Surname, First"', () => {
        expect(parseInvite('Anna Berg, Bo Lund, Dora Falk')).toEqual(['Anna Berg', 'Bo Lund', 'Dora Falk']);
        expect(parseInvite('Berg, Anna')).toEqual(['Anna Berg']);
        expect(parseInvite('Berg, Anna\nLund, Bo')).toEqual(['Anna Berg', 'Bo Lund']);
        expect(parseInvite('Anna Berg <a@example.com>, Bo Lund <b@example.com>')).toEqual(['Anna Berg', 'Bo Lund']);
    });
    it('uses an address only to make or turn a name', () => {
        expect(parseInvite('anna.berg@example.com; info@example.com')).toEqual(['Anna Berg']);
        expect(parseInvite('Berg Anna <anna.berg@example.com>')).toEqual(['Anna Berg']);
    });
    it('takes no room, group or distribution list for a person', () => {
        expect(parseInvite('Anna Berg; Nordic Room 3.12; Project Team <team@example.com>; DL-Finance; All staff; HR; Meeting room Aurora')).toEqual(['Anna Berg']);
    });
    it('gives one person once', () => {
        expect(parseInvite('Anna Berg\nBerg, Anna\nanna berg')).toEqual(['Anna Berg']);
    });
});

describe('lists written other ways', () => {
    it('gives an answer on its own line to the person above it', () => {
        expect(readInvite('Anna Berg\nRequired\nDeclined\nBo Lund\nRequired\nAccepted').rows).toEqual([{ name: 'Anna Berg', response: 'declined' }, { name: 'Bo Lund', response: 'accepted' }]);
    });
    it('keeps two full names with a comma between them as two people, whatever else is in the list', () => {
        expect(parseInvite('Required: Anna Berg, Bo Lund; Optional: Dora Falk')).toEqual(['Anna Berg', 'Bo Lund', 'Dora Falk']);
        expect(parseInvite('Required: Anna Berg, Bo Lund\nOptional: Dora Falk, Eva Holm')).toEqual(['Anna Berg', 'Bo Lund', 'Dora Falk', 'Eva Holm']);
        expect(parseInvite('Anna Berg, Bo Lund\nCara Dahl, Dan Ek')).toEqual(['Anna Berg', 'Bo Lund', 'Cara Dahl', 'Dan Ek']);
        expect(parseInvite('To: Anna Berg, Bo Lund <bo.lund@example.com>')).toEqual(['Anna Berg', 'Bo Lund']);
        expect(parseInvite('To: Berg, Anna <anna.berg@example.com>, Bo Lund')).toEqual(['Anna Berg', 'Bo Lund']);
        expect(parseInvite('To: Berg Lind, Anna Maria <anna.berg@example.com>')).toEqual(['Anna Maria Berg Lind']);
    });
    it('reads a labelled list as separate people even with role lines or headers around it', () => {
        expect(parseInvite('Required: Anna Berg, Bo Lund\nOptional\nDora Falk')).toEqual(['Anna Berg', 'Bo Lund', 'Dora Falk']);
    });
    it('reads every one of several bare addresses on a line', () => {
        expect(parseInvite('To: anna.berg@example.com, bo.lund@example.com')).toEqual(['Anna Berg', 'Bo Lund']);
    });
    it('ignores a title before the surname, and a hyphen in another order', () => {
        expect(sameFullName('Dr. Berg, Anna', 'Anna Berg')).toBe(true);
        expect(sameFullName('Anne-Marie Dubois-Holm', 'Dubois Holm Anne Marie')).toBe(true);
    });
});

describe('two people or one, surname first', () => {
    it.each([
        ['Anna Berg, Bo Lund\nOrganizer', ['Anna Berg', 'Bo Lund']],
        ['To: Anna Berg <anna.berg@example.com>, Bo Lund', ['Anna Berg', 'Bo Lund']],
        ['Berg Lind, Anna Maria\nRequired\nLund, Bo\nRequired', ['Anna Maria Berg Lind', 'Bo Lund']],
        ['Berg, Anna\nOrganizer', ['Anna Berg']],
    ])('%j', (text, names) => { expect(parseInvite(text)).toEqual(names); });
    it('a row\'s own "None" is no answer, also under "Accepted"', () => {
        expect(readInvite('Accepted: 1\nLund, Bo\tOptional Attendee\tNone').rows).toEqual([{ name: 'Bo Lund', response: 'none' }]);
    });
});

describe('who sent the invite', () => {
    it.each([
        'Mara Lind invited you', 'Mara Lind has invited you to Budget review', 'Sent by Mara Lind', 'Sent by: Mara Lind', 'Meeting organizer: Mara Lind',
        'Organizer: Mara Lind', 'From: Lind, Mara', 'Mara Lind (Organizer)',
    ])('is a person, and the header words are not: %s', (line) => {
        expect(parseInvite(line)).toEqual(['Mara Lind']);
    });

    it('is one person when the list names them too', () => {
        expect(parseInvite('Mara Lind invited you\nRequired: Mara Lind; Gus Holm\nSent by\nMeeting organizer')).toEqual(['Mara Lind', 'Gus Holm']);
    });

    it('is asked of the model too', () => {
        expect(buildInvitePicturePrompt(1)).toContain('"Organizer: name"');
    });
});
