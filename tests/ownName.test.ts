import { describe, expect, it } from 'vitest';
import { ownNameMatcher } from '../src/services/rhythm/ownName';
import { presentOthers } from '../src/services/rhythm/raiseChoices';

describe('is this name me', () => {
    it('a one-word own name covers a full name that starts with it', () => {
        const isMe = ownNameMatcher(['Alex'], ['Alex Example', 'Bo Berg']);
        expect(isMe('Alex Example')).toBe(true);
        expect(isMe('alex')).toBe(true);
        expect(isMe('Bo Berg')).toBe(false);
        expect(isMe('Alexander Great')).toBe(false);
    });
    it('not when two people share that first name', () => {
        const isMe = ownNameMatcher(['Alex'], ['Alex Example', 'Alex Other']);
        expect(isMe('Alex Example')).toBe(false);
        expect(isMe('Alex')).toBe(true);
    });
    it('a full own name matches only itself', () => {
        const isMe = ownNameMatcher(['Alex Example'], ['Alex Example', 'Alex Other']);
        expect(isMe('Alex Example')).toBe(true);
        expect(isMe('Alex Other')).toBe(false);
    });
    it('the picker leaves the person out', () => {
        expect(presentOthers(['Alex Example', 'Bo Berg'], ['Alex'])).toEqual(['Bo Berg']);
        expect(presentOthers(['Alex Example', 'Alex Other'], ['Alex'])).toEqual(['Alex Example', 'Alex Other']);
    });
});
