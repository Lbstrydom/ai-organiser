import { describe, expect, it } from 'vitest';
import { isPendingState, waitsForDecision } from '../src/services/meetingPipeline/reviewModel';

describe('what counts as to review', () => {
    it("another person's action and a ticked one wait for no decision; the person's own and an unassigned one do", () => {
        expect(waitsForDecision({ ticked: false, ownerKind: 'other' })).toBe(false);
        expect(waitsForDecision({ ticked: true, ownerKind: 'mine' })).toBe(false);
        expect(waitsForDecision({ ticked: false, ownerKind: 'mine' })).toBe(true);
        expect(waitsForDecision({ ticked: false, ownerKind: 'unassigned' })).toBe(true);
    });
    it('the window counts open, failed, changed, needs-id, quarantined and unknown rows', () => {
        for (const s of ['open', 'failed', 'changed', 'needs-id', 'quarantined', 'unknown'] as const) expect(isPendingState(s)).toBe(true);
        for (const s of ['done', 'queued', 'sent', 'other-person'] as const) expect(isPendingState(s)).toBe(false);
    });
});
