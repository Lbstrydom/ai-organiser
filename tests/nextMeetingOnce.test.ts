import { describe, expect, it } from 'vitest';
import { agendaOffersNext } from '../src/ui/raiseHost';

describe('Next meeting is offered once for a person', () => {
    const entries = new Map([['k', { personPath: '5 People/Anna.md', offerNext: true }]]);
    it('the agenda block gives way to a raised row of the same person that offers it', () => {
        expect(agendaOffersNext(true, entries, '5 People/Anna.md')).toBe(false);
    });
    it('another person, a raised row that no longer offers it, or no raised row leaves it with the agenda block', () => {
        expect(agendaOffersNext(true, entries, '5 People/Ben.md')).toBe(true);
        expect(agendaOffersNext(true, new Map([['k', { personPath: '5 People/Anna.md', offerNext: false }]]), '5 People/Anna.md')).toBe(true);
        expect(agendaOffersNext(true, new Map(), '5 People/Anna.md')).toBe(true);
        expect(agendaOffersNext(false, new Map(), '5 People/Anna.md')).toBe(false);
    });
});
