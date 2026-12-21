import { describe, it, expect } from 'vitest';
import { isLikelyLocalEndpoint } from '../src/utils/smallHelpers';

describe('isLikelyLocalEndpoint', () => {
    it.each([
        ['http://localhost:11434', true],
        ['http://127.0.0.1:1234/v1', true],
        ['http://0.0.0.0:8080', true],
        ['http://[::1]:11434', true],
        ['https://api.example.com', false],
        ['not a url', false],
    ])('%s -> %s', (url, expected) => {
        expect(isLikelyLocalEndpoint(url)).toBe(expected);
    });
});
