/** The person's favourites: action ids in their order. */
import { describe, expect, it } from 'vitest';
import { favouriteIds, withFavourite, withoutFavourite } from '../src/core/favourites';

describe('favourites', () => {
    it('are the stored ids, each once, also one this version does not know; what is no text is left out', () => {
        expect(favouriteIds({ pickerPinnedCommandIds: ['a', 'later-version', 'a', 3 as never] })).toEqual(['a', 'later-version']);
        expect(favouriteIds({})).toEqual([]);
        expect(favouriteIds({ pickerPinnedCommandIds: 'a' as never })).toEqual([]);
    });
    it('a new one goes last, an old one stays where it is, and one put back gets its place', () => {
        expect(withFavourite(['a', 'b'], 'c')).toEqual(['a', 'b', 'c']);
        expect(withFavourite(['a', 'b'], 'a')).toEqual(['a', 'b']);
        expect(withFavourite(['a', 'c'], 'b', 1)).toEqual(['a', 'b', 'c']);
        expect(withoutFavourite(['a', 'b'], 'a')).toEqual(['b']);
    });
});
