/** A text file as parts of a bounded size, with every word kept; and links in code are no links. */
import { describe, expect, it } from 'vitest';
import { textSections } from '../src/services/meetingPipeline/meetingDocs/textReader';
import { blankCode } from '../src/utils/markdownFences';

describe('a long text without a blank line', () => {
    const words = Array.from({ length: 20_000 }, (_, i) => `w${i}`);
    it.each([['one line', ' '], ['many lines', '\n']])('%s: parts of a bounded size, and no word lost', (_n, between) => {
        const parts = textSections('txt', words.join(between));
        expect(Math.max(...parts.map((p) => p.text.length))).toBeLessThan(10_000);
        expect(parts.flatMap((p) => p.text.split(/\s+/))).toEqual(words);
    });
});
it('code is blanked out and everything else keeps its place', () => {
    const text = 'a [[x]]\n```\n<!-- aio:x -->\n[[y]]\n```\nb [[y]]';
    expect(blankCode(text)).toHaveLength(text.length);
    expect(blankCode(text)).not.toContain('aio:x');
    expect(blankCode(text).indexOf('b [[y]]')).toBe(text.indexOf('b [[y]]'));
});
