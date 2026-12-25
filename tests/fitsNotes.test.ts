/** What fits the notes, from the names of files and the properties that Obsidian holds in memory. */
import { describe, expect, it } from 'vitest';
import { fitsNotes, LOOK_AT } from '../src/services/guide/fitsNotes';

describe('what fits the notes', () => {
    const file = (path: string, props?: Record<string, unknown>) => ({ path, extension: path.split('.').at(-1)!, props });
    const look = (files: ReturnType<typeof file>[]) => [...fitsNotes(files, (f) => f.props, () => 0)].sort();
    it('knows by the ending and by the addresses in the properties', () => {
        expect(look([file('a.PDF'), file('b.m4a'), file('c.jpg'), file('d.zip'), file('x.constructor'), file('x.__proto__'), file('e.md')])).toEqual(['digitisation', 'minutes', 'pdf']);
        expect(look([file('a.md', { source: 'https://youtu.be/dQw4w9WgXcQ' })])).toEqual(['youtube']);
        expect(look([file('a.md', { links: ['x', 'https://example.com/a'], n: 3, none: null })])).toEqual(['web-reader']);
    });
    it('many notes fit the search', () => {
        expect(look(Array.from({ length: 499 }, (_, i) => file(`${i}.md`)))).toEqual([]);
        expect(look(Array.from({ length: 500 }, (_, i) => file(`${i}.md`)))).toEqual(['semantic-search']);
    });
    it('looks at so many files and no more, and has no order when it takes too long', () => {
        expect(look([...Array.from({ length: LOOK_AT }, (_, i) => file(`${i}.zip`)), file('a.pdf')])).toEqual([]);
        let t = 0;
        expect([...fitsNotes([file('a.pdf'), ...Array.from({ length: 300 }, (_, i) => file(`${i}.zip`))], () => undefined, () => (t += 120))]).toEqual([]);
    });
});
