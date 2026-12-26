/** An insert never lands above the properties or the title; a cursor the person placed lower is kept. */
import { describe, expect, it } from 'vitest';
import { belowTitle, standaloneBlock } from '../src/utils/blockInsert';

const put = (note: string, at: number): string => {
    const fitted = standaloneBlock(note, at, at, 'NEW')!;
    return note.slice(0, fitted.from) + fitted.text + note.slice(fitted.to);
};

describe('where inserted text lands', () => {
    const note = '---\ntags: [a]\n---\n# Title\n\nFirst.\n';

    it.each([0, 4, note.indexOf('# Title')])('below the title from offset %i', (at) => {
        expect(put(note, at)).toBe('---\ntags: [a]\n---\n# Title\n\nNEW\n\nFirst.\n');
    });

    it.each(['  # Title', '#\tTitle'])('knows the title written as %j', (title) => {
        expect(belowTitle(`${title}\nBody.\n`)).toBe(title.length + 1);
    });

    it('knows empty properties', () => {
        expect(put('---\n---\n# Title\n\nFirst.\n', 0)).toBe('---\n---\n# Title\n\nNEW\n\nFirst.\n');
    });

    it('keeps a placed cursor', () => {
        expect(put(note, note.length)).toBe('---\ntags: [a]\n---\n# Title\n\nFirst.\n\nNEW\n');
    });

    it('takes the top of a note without a title, under its properties', () => {
        expect(belowTitle('Text.\n## Part\n')).toBe(0);
        expect(put('---\na: 1\n---\nText.\n', 0)).toBe('---\na: 1\n---\n\nNEW\n\nText.\n');
    });
});
