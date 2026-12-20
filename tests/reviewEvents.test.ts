import { describe, expect, it, vi } from 'vitest';
import { announceReviewOpened, whenReviewOpens } from '../src/ui/reviewEvents';

describe('the review window announces that it opened', () => {
    it('a listener hears it until it stops; one that throws does not stop the others', () => {
        const heard = vi.fn();
        const stop = whenReviewOpens(heard);
        whenReviewOpens(() => { throw new Error('x'); });
        announceReviewOpened();
        expect(heard).toHaveBeenCalledTimes(1);
        stop();
        announceReviewOpened();
        expect(heard).toHaveBeenCalledTimes(1);
    });
});
