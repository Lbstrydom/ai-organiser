import { describe, it, expect } from 'vitest';
import { isSameTriageIdentity, triageRouteKey } from '../src/services/azure/azureTriageRouting';

const route = { type: 'azure-openai', endpoint: 'https://x/', modelName: 'nano' } as Parameters<typeof triageRouteKey>[0];

describe('triage service identity', () => {
    it('is reusable for the same route and the same key', () => {
        const id = { route: triageRouteKey(route), apiKey: 'k'.repeat(32) };
        expect(isSameTriageIdentity(id, { ...id })).toBe(true);
    });

    it('a rotated key of the SAME length forces a rebuild', () => {
        const a = { route: triageRouteKey(route), apiKey: 'a'.repeat(32) };
        const b = { route: triageRouteKey(route), apiKey: 'b'.repeat(32) };
        expect(a.apiKey.length).toBe(b.apiKey.length);
        expect(isSameTriageIdentity(a, b)).toBe(false);
    });

    it('a changed route forces a rebuild', () => {
        const a = { route: triageRouteKey(route), apiKey: 'k' };
        const b = { route: triageRouteKey({ ...route, modelName: 'other' }), apiKey: 'k' };
        expect(isSameTriageIdentity(a, b)).toBe(false);
    });

    it('nothing cached is never reusable, and the route key carries no secret', () => {
        expect(isSameTriageIdentity(null, { route: 'r', apiKey: 'k' })).toBe(false);
        expect(triageRouteKey(route)).not.toMatch(/\|\d+$/);
    });
});
