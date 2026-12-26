// @vitest-environment happy-dom
/** "Insert last answer" writes an answer, never the words of a failed try. */
import { describe, it, expect } from 'vitest';
import { UnifiedChatModal } from '../src/ui/modals/UnifiedChatModal';

const last = (history: unknown[]): unknown =>
    (UnifiedChatModal.prototype as unknown as { getLastAssistantMessage(): unknown }).getLastAssistantMessage.call({ getActiveHistory: () => history });

describe('the last answer', () => {
    const good = { role: 'assistant', content: 'an answer' };
    const bad = { role: 'assistant', content: 'The AI did not accept the key.', failed: true };

    it('is not a failed one', () => {
        expect(last([good, { role: 'user', content: 'q' }, bad])).toBe(good);
        expect(last([{ role: 'user', content: 'q' }, bad])).toBeNull();
    });
});
