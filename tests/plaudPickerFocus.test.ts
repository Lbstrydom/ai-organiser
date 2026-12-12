import { describe, it, expect } from 'vitest';
import { focusFallbackId } from '../src/ui/modals/plaudFocus';

describe('focus after a row leaves the Plaud list', () => {
    const before = ['a', 'b', 'c', 'd'];
    it('moves to the next row that is still there', () => {
        expect(focusFallbackId(before, ['a', 'c', 'd'], 'b')).toBe('c');
        expect(focusFallbackId(before, ['a', 'd'], 'b')).toBe('d');
    });
    it('moves to the previous row when the last row left', () => {
        expect(focusFallbackId(before, ['a', 'b', 'c'], 'd')).toBe('c');
    });
    it('is null when no row is left, so the primary button gets it', () => {
        expect(focusFallbackId(before, [], 'b')).toBeNull();
    });
    it('an id that was never in the list falls to the first remaining row', () => {
        expect(focusFallbackId(before, ['a', 'b'], 'zzz')).toBe('a');
    });
});
