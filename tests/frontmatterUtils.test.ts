/**
 * Frontmatter Utilities Tests
 * Tests for summary hook creation, word counting, and language detection
 *
 * MECE Coverage:
 * - createSummaryHook: Empty, short, exact boundary, long with sentences, long without sentences
 */

import { createSummaryHook } from '../src/utils/frontmatterUtils';
import { SUMMARY_HOOK_MAX_LENGTH } from '../src/core/constants';

describe('Frontmatter Utils - createSummaryHook', () => {

    describe('Empty and Short Input', () => {
        it('should return empty string for empty input', () => {
            expect(createSummaryHook('')).toBe('');
        });

        it('should return empty string for null-like input', () => {
            // @ts-expect-error - testing runtime behavior
            expect(createSummaryHook(null)).toBe('');
            // @ts-expect-error - testing runtime behavior
            expect(createSummaryHook(undefined)).toBe('');
        });

        it('should return short text unchanged', () => {
            const text = 'This is a short summary.';
            expect(createSummaryHook(text)).toBe(text);
        });

        it('should return text at exactly max length unchanged', () => {
            const text = 'A'.repeat(SUMMARY_HOOK_MAX_LENGTH);
            expect(createSummaryHook(text)).toBe(text);
        });
    });

    describe('Markdown Removal', () => {
        it('should remove header markers', () => {
            expect(createSummaryHook('## Header text')).toBe('Header text');
            expect(createSummaryHook('### Another header')).toBe('Another header');
            expect(createSummaryHook('###### Deep header')).toBe('Deep header');
        });

        it('should remove bold formatting', () => {
            expect(createSummaryHook('This is **bold** text')).toBe('This is bold text');
        });

        it('should remove italic formatting', () => {
            expect(createSummaryHook('This is *italic* text')).toBe('This is italic text');
        });

        it('should remove inline code', () => {
            expect(createSummaryHook('Use `console.log()` for debugging')).toBe('Use console.log() for debugging');
        });

        it('should convert markdown links to text', () => {
            expect(createSummaryHook('Check [this link](https://example.com) out'))
                .toBe('Check this link out');
        });

        it('should handle multiple markdown elements', () => {
            const input = '## **Bold Header** with `code` and [link](url)';
            expect(createSummaryHook(input)).toBe('Bold Header with code and link');
        });
    });

    describe('Sentence Boundary Truncation', () => {
        it('should truncate at sentence boundary when possible', () => {
            // Text must exceed 280 chars to trigger truncation
            const sentences = 'First sentence here. Second sentence here. Third sentence continues. ' +
                'Fourth sentence added. Fifth sentence written. Sixth sentence included. ' +
                'Seventh sentence present. Eighth sentence follows. Ninth sentence appears. ' +
                'Tenth sentence is here to ensure we exceed the maximum length of 280 characters.';
            const result = createSummaryHook(sentences);

            // Should end with ... and respect sentence boundary
            expect(result.endsWith('...')).toBe(true);
            expect(result.length).toBeLessThanOrEqual(SUMMARY_HOOK_MAX_LENGTH);
        });

        it('should include complete sentences that fit', () => {
            // Create text with sentences that fit
            const shortSentences = 'Short one. Another short. Third one.';
            const result = createSummaryHook(shortSentences);

            expect(result).toBe(shortSentences);
        });

        it('should handle question marks as sentence boundaries', () => {
            const text = 'Is this working? Yes it is. More text here.';
            expect(createSummaryHook(text)).toBe(text);
        });

        it('should handle exclamation marks as sentence boundaries', () => {
            const text = 'Amazing! This works. Great stuff.';
            expect(createSummaryHook(text)).toBe(text);
        });
    });

    describe('Word Boundary Truncation', () => {
        it('should truncate at word boundary when no sentence fits', () => {
            // Single very long sentence with no periods (must exceed 280 chars)
            const longSentence = 'This is a very long sentence without any periods that goes on and on and on and on and keeps going without stopping and continues for quite a while until it exceeds the maximum length allowed for the summary hook which is two hundred and eighty characters and this keeps going further to ensure we exceed that limit';
            const result = createSummaryHook(longSentence);

            expect(result.endsWith('...')).toBe(true);
            expect(result.length).toBeLessThanOrEqual(SUMMARY_HOOK_MAX_LENGTH);
            // Should end with complete word + space + ... OR complete word + ...
            // The implementation adds ... after removing the last (possibly partial) word
            // So result should end with a complete word followed by ...
            expect(result).toMatch(/\w+\.\.\.$/);
        });

        it('should handle text with no spaces', () => {
            const noSpaces = 'A'.repeat(300);
            const result = createSummaryHook(noSpaces);

            expect(result.endsWith('...')).toBe(true);
            expect(result.length).toBeLessThanOrEqual(SUMMARY_HOOK_MAX_LENGTH);
        });
    });

    describe('Edge Cases', () => {
        it('should trim whitespace', () => {
            expect(createSummaryHook('  spaced text  ')).toBe('spaced text');
        });

        it('should handle only whitespace', () => {
            expect(createSummaryHook('   \n\t   ')).toBe('');
        });

        it('should handle mixed newlines', () => {
            const text = 'Line one\nLine two\r\nLine three';
            const result = createSummaryHook(text);
            expect(result).toContain('Line one');
        });
    });
});
