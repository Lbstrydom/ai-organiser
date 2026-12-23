import { describe, expect, it } from 'vitest';
import { keepEmbeds } from '../src/services/meetingPipeline/join/keepEmbeds';
import { archivedTasks } from '../src/services/meetingPipeline/join/placeholderText';
import { suggestPlaceholders, type PlaceholderFile } from '../src/services/meetingPipeline/join/placeholders';
import { parseMyNotes } from '../src/services/meetingPipeline/noteChanges/myNotes';
import { sketchName } from '../src/services/sketch/sketchPage';

const [A, B] = ['a'.repeat(12), 'b'.repeat(12)];
const file = (first: string, second: string): string => ['---', 'aio-notes-of: m1', '---', '', '## From "One"', `%% aio-note ${A} %%`, first, `%% aio-note-end ${A} %%`, '', '## From "Two"', `%% aio-note ${B} %%`, second, `%% aio-note-end ${B} %%`, ''].join('\n');

describe('notes that joined a meeting', () => {
    it('a code block left open in one hides no task of the next', () => {
        expect(archivedTasks(file('```\nsome code', '- [ ] Buy string')).map((t) => t.text)).toEqual(['Buy string']);
    });
    it('headings and lines that begin with a tag are the person\'s words; the app\'s own headings are not', () => {
        const words = parseMyNotes(file('## Decision: take the second offer', '#budget at most 40k'))!.entries.map((e) => e.text);
        expect(words).toEqual(['Decision: take the second offer', '#budget at most 40k']);
    });
});

it('a dropped picture stays when the part it stood in is not written any more', () => {
    const minutes = '<!-- aio:meeting-minutes -->\n## Topics\n![[a.png]]\n<!-- /aio:meeting-minutes -->\n';
    expect(keepEmbeds(`# T\n\n${minutes}`, '# T\n')).toBe('# T\n\n![[a.png]]\n');
});

it('pages of which only some were made in the call are a question, not a clear match', () => {
    const at = (h: number, m: number): number => new Date(2026, 11, 23, h, m).getTime();
    const calls = [{ meetingId: 'm1', day: '2026-12-23', start: at(10, 0), lengthMs: 3_600_000 }];
    const note = (...times: number[]): PlaceholderFile => ({ path: 'In/U.md', basename: 'U', ctime: at(10, 5), mtime: Math.max(...times), frontmatter: undefined, embeds: times.map(sketchName) });
    const sure = (...times: number[]): unknown => suggestPlaceholders([note(...times)], calls, at(18, 0))[0]?.sure;
    expect(sure(at(10, 15), at(10, 40))).toBe(true);
    expect(sure(at(10, 15), at(15, 0))).toBeUndefined();
});
