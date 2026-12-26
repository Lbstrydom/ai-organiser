import { describe, it, expect } from 'vitest';
import { TagUtils, extractTagsFromCache } from '../src/utils/tagUtils';

describe('tags that are numbers or other types', () => {
    it.each([
        [{ tags: 2026 as never }, ['2026']],
        [{ tags: [2026, null, '#draft'] as never }, ['2026', 'draft']],
    ])('are read as text from the cache %#', (frontmatter, expected) => {
        expect(extractTagsFromCache({ frontmatter })).toEqual(expected);
    });

    it('a single number tag is kept when a note is read for its tags', () => {
        expect(TagUtils.getExistingTags({ tags: 2026 as never })).toEqual(['2026']);
    });
});
