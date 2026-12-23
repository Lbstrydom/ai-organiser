/** A time that is no day goes into the Google task's notes as words, and never into its date. */
import { describe, expect, it } from 'vitest';
import { meetingTaskWire } from '../src/services/meetingPipeline/reviewModel';

const wire = (text: string, due?: string) => meetingTaskWire({ text, owner: 'Anna', kind: 'next_action', title: 'Garden', recorded: '2026-12-01', noteLink: null, today: '2026-12-02', ...(due ? { due } : {}) });

describe('a loose time', () => {
    it.each([['Order the hedge plants (in January)', 'in January'], ['Call the nursery next week', 'next week']])('%s', (text, words) => {
        expect(wire(text).notes).toBe(`From meeting: Garden (2026-12-01)\nWhen: ${words}`);
        expect(wire(text).due).toBeUndefined();
    });

    it.each(['Order the hedge plants', 'Send it by 5 January', 'Plan the May party'])('adds no line for "%s"', (text) => {
        expect(wire(text).notes).not.toContain('When:');
    });

    it('keeps the words when the date given is no day', () => {
        expect(wire('Order the hedge plants in January', 'in January').notes).toContain('When: in January');
    });

    it('adds no line beside a day', () => {
        expect(wire('Order the hedge plants in January', '2027-01-15').notes).not.toContain('When:');
    });
});
