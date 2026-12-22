/**
 * New names for the speakers of a finished note are put into the note as it is, never by reading the meeting again. All names are invented.
 */
import { describe, expect, it } from 'vitest';
import { GLANCE_CLOSE, MINUTES_CLOSE, MINUTES_OPEN } from '../src/services/meetingPipeline/meetingNoteFormat';
import { namesShown, renamedBrief, renamedNote, renamesOf, renameText, writtenNames } from '../src/services/meetingPipeline/people/renameInNote';
import { briefInput, builtBrief } from './helpers/briefFixtures';

const NOTE = [
    '# Garden club',
    '',
    'Kim Ash said to bring gloves.',
    '',
    '<!-- aio:meeting-glance write=w-old -->',
    '## Decided',
    '- Kim Ash runs the seed swap; Speaker 2 keeps the stall rota.',
    '- Kimberley orders the compost.',
    GLANCE_CLOSE,
    '',
    '## Actions',
    '- [ ] Kim Ash: Book the hall ^a1',
    '',
    MINUTES_OPEN,
    '## Detailed minutes',
    '**Attendees:** Kim Ash, Speaker 2',
    'Kim said the soil test came back fine.',
    MINUTES_CLOSE,
].join('\n');

describe('the names a note was written with', () => {
    it('a generic label goes by the newest name it was filed under, any other label by itself', () => {
        const filed = [{ label: 'Speaker 1', names: ['Kim', 'Kim Ash'] }];
        expect(writtenNames([{ label: 'Speaker 1' }, { label: 'Speaker 2' }, { label: 'Rae' }], filed)).toEqual([
            { label: 'Speaker 1', name: 'Kim Ash' }, { label: 'Speaker 2', name: 'Speaker 2' }, { label: 'Rae', name: 'Rae' },
        ]);
    });

    it('what changes: by label, with the first name too when it is the only one; nothing it cannot tell apart', () => {
        const before = [{ label: 'Speaker 1', name: 'Kim Ash' }, { label: 'Speaker 2', name: 'Speaker 2' }];
        expect(renamesOf(before, [{ label: 'Speaker 1', name: 'Joy Reed' }, { label: 'Speaker 2', name: 'Lee Fox' }])).toEqual([
            { from: 'Kim Ash', to: 'Joy Reed' }, { from: 'Speaker 2', to: 'Lee Fox' }, { from: 'Kim', to: 'Joy' },
        ]);
        // The same first name: "Kim" alone may be the new name, so it is not changed
        expect(renamesOf(before, [{ label: 'Speaker 1', name: 'Kim Berg' }])).toEqual([{ from: 'Kim Ash', to: 'Kim Berg' }]);
        // One old name is part of another person's: a line about "Kim Ash" would change too
        expect(renamesOf([{ label: 'Speaker 1', name: 'Kim' }, { label: 'Speaker 2', name: 'Kim Ash' }], [{ label: 'Speaker 1', name: 'Joy' }, { label: 'Speaker 2', name: 'Kim Ash' }])).toBeNull();
        // Someone present (who never spoke) shares the first name: only the full name changes
        expect(renamesOf(before, [{ label: 'Speaker 1', name: 'Joy Reed' }], ['Kim Dale'])).toEqual([{ from: 'Kim Ash', to: 'Joy Reed' }]);
        // Somebody present who never spoke keeps the old name: a line about them would change too
        expect(renamesOf(before, [{ label: 'Speaker 1', name: 'Joy Reed' }], ['Kim Ash'])).toBeNull();
        // A first name that is also a word ("May": due in May) is never changed alone
        expect(renamesOf([{ label: 'Speaker 1', name: 'May Chen' }], [{ label: 'Speaker 1', name: 'Joy Chen' }])).toEqual([{ from: 'May Chen', to: 'Joy Chen' }]);
        // Two speakers had one name: which line is whose cannot be told
        expect(renamesOf([{ label: 'Speaker 1', name: 'Kim Ash' }, { label: 'Speaker 2', name: 'Kim Ash' }], [{ label: 'Speaker 1', name: 'Joy Reed' }])).toBeNull();
    });

    it('whole words only, all at once: two speakers who swap names swap', () => {
        expect(renameText('Kim and Kimberley met Kim.', [{ from: 'Kim', to: 'Joy' }])).toBe('Joy and Kimberley met Joy.');
        expect(renameText('Ann thanked Bea.', [{ from: 'Ann', to: 'Bea' }, { from: 'Bea', to: 'Ann' }])).toBe('Bea thanked Ann.');
    });
});

describe('the note and its brief, with the new names', () => {
    const renames = [{ from: 'Kim Ash', to: 'Joy Reed' }, { from: 'Speaker 2', to: 'Lee Fox' }, { from: 'Kim', to: 'Joy' }];

    it('only the owned blocks change, and the glance block says which write changed it', () => {
        const out = renamedNote(NOTE, renames, 'w-new')!;
        expect(out).toContain('<!-- aio:meeting-glance write=w-new -->');
        expect(out).toContain('- Joy Reed runs the seed swap; Lee Fox keeps the stall rota.');
        expect(out).toContain('- Kimberley orders the compost.');
        expect(out).toContain('**Attendees:** Joy Reed, Lee Fox');
        expect(out).toContain('Joy said the soil test came back fine.');
        // The person's own words and the actions are left to them and to the action move
        expect(out).toContain('Kim Ash said to bring gloves.');
        expect(out).toContain('- [ ] Kim Ash: Book the hall ^a1');
        expect(renamedNote('# No glance\n', renames, 'w')).toBeNull();
    });

    it('a name the summary does not have cannot be put in by a change of names', () => {
        const out = renamedNote(NOTE, renames, 'w-new')!;
        expect(namesShown(out, ['Joy Reed', 'Lee Fox'])).toBe(true);
        expect(namesShown(out, ['Joy Reed', 'Cy Dahl'])).toBe(false);
    });

    it('the brief gets the names in its words, never in its ids', () => {
        const brief = builtBrief(briefInput([{ id: 'D1', kind: 'decision', text: 'Kim Ash runs the seed swap.' }]), null);
        const out = renamedBrief(brief, renames);
        expect(out).not.toBeNull();
        expect(JSON.stringify(out)).not.toContain('Kim Ash');
        expect(out!.sections.decided.map((l) => l.id)).toEqual(brief.sections.decided.map((l) => l.id));
    });
});
