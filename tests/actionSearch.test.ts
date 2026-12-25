/** How a typed text finds an action by its words. */
import { describe, expect, it } from 'vitest';
import { ActionSearch, foldWords, queryWords, type Searchable } from '../src/core/actionSearch';

const find = (items: Record<string, Searchable>, query: string, loose: ((s: string) => { score: number } | null) | null = null): string[] =>
    new ActionSearch(Object.keys(items), (id) => items[id]).find(query, loose).map((f) => f.item);

describe('words', () => {
    it.each([['organise', 'organize'], ['organisation', 'organization'], ['summarising', 'summarizing'], ['notes', 'note'], ['café', 'cafe'], ['Follow-up', 'follow up'], ['today’s note', "today's note"], ["today's note", 'today note'], ['don’t', 'dont']])('%s is %s', (a, b) => {
        expect(foldWords(a)).toEqual(foldWords(b));
    });

    it('a half typed word finds it at every letter, in either spelling', () => {
        for (const [name, typed] of [['Digitisation', 'digitization'], ['Organizing', 'organising'], ['Summarise', 'summarise']]) {
            for (let i = 1; i <= typed.length; i++) expect(find({ a: { name } }, typed.slice(0, i)), typed.slice(0, i)).toEqual(['a']);
        }
    });

    it.each([['news', 'new'], ['address', 'addres'], ['bus', 'bu']])('%s is not %s', (a, b) => {
        expect(foldWords(a)).not.toEqual(foldWords(b));
    });

    it('small words count only when there is nothing else', () => {
        expect(queryWords('what is the summary of this')).toEqual(['summary']);
        expect(queryWords('what’s a summary')).toEqual(['summary']);
        expect(queryWords('what is it')).toEqual(foldWords('what is it'));
    });
});

describe('order', () => {
    it('a whole word in the name, then another word of it, then the start of a word', () => {
        expect(find({ c: { name: 'Noted' }, b: { name: 'Write', words: ['a note to keep'] }, a: { name: 'New note' } }, 'note')).toEqual(['a', 'b', 'c']);
    });

    it('an everyday word that is all that was typed counts as much as the same word in a name', () => {
        expect(find({ b: { name: 'Bring back', words: ['later'] }, a: { name: 'Keep for later' } }, 'later')).toEqual(['b', 'a']);
        expect(find({ a: { name: 'Keep for later' }, b: { name: 'Bring back', words: ['later'] } }, 'later')).toEqual(['a', 'b']);
    });

    it('equal ones stay as they came', () => {
        expect(find({ x: { name: 'Send note' }, y: { name: 'Move note' } }, 'note')).toEqual(['x', 'y']);
    });

    it('every word must be there', () => {
        expect(find({ a: { name: 'Send note' }, b: { name: 'Send task' } }, 'send task')).toEqual(['b']);
    });

    it('descriptions, parts of words and typing errors count only when nothing else is found', () => {
        const items = { a: { name: 'Write', more: ['about a recording'] }, b: { name: 'Recording' }, c: { name: 'Prerecorded' } };
        expect(find(items, 'recording')).toEqual(['b']);
        expect(find(items, 'about')).toEqual(['a']);
        expect(find(items, 'erecord')).toEqual(['c']);
        const asked: string[] = [];
        const loose = (text: string): { score: number } | null => { asked.push(text); return text === 'Write' ? { score: 1 } : null; };
        expect(find(items, 'recording', loose)).toEqual(['b']);
        expect(asked).toEqual([]);
        expect(find(items, 'wriet', loose)).toEqual(['a']);
    });

    it('a typing error is looked for in one name at a time, not in letters picked from several', () => {
        const loose = (text: string): { score: number } | null => (/z.*z.*z/i.test(text) ? { score: 1 } : null);
        expect(find({ a: { name: 'Summarize', words: ['summarize', 'size', 'freeze'] } }, 'zzz', loose)).toEqual([]);
    });

    it('signs alone, and nothing, find nothing', () => {
        expect(find({ a: { name: 'Note' } }, '???', () => ({ score: 1 }))).toEqual([]);
        expect(find({ a: { name: 'Note' } }, '')).toEqual([]);
    });

    it('a very long text is no problem', () => {
        const items = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [String(i), { name: `Action ${i}`, words: ['one', 'two', 'three'] }]));
        const start = performance.now();
        expect(find(items, 'word '.repeat(5000))).toEqual([]);
        expect(performance.now() - start).toBeLessThan(2000);
    });
});
