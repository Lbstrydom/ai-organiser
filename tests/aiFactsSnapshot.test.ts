/** What the AI can do, as last looked up: never waited for, never a stale "no" after a save, one look-up at a time. */
import { describe, it, expect, vi } from 'vitest';
import { AiFactsSnapshot, FACTS_MAX_AGE_MS } from '../src/services/aiFactsSnapshot';
import { err, ok, type Result } from '../src/core/result';
import type { AiFacts } from '../src/services/aiJobs';

const facts = (cloud: string): AiFacts => ({ cloud }) as AiFacts;
function snapshot() {
    const waiting: ((r: Result<AiFacts>) => void)[] = [];
    const read = vi.fn(() => new Promise<Result<AiFacts>>((resolve) => { waiting.push(resolve); }));
    let now = 0;
    const s = new AiFactsSnapshot(read, () => now);
    const answer = async (r: Result<AiFacts>): Promise<void> => { waiting.shift()!(r); await new Promise((done) => setTimeout(done, 0)); };
    return { s, read, answer, later: (ms: number) => { now += ms; } };
}

describe('AiFactsSnapshot', () => {
    it('answers at once with what it knows, and looks again only when that is old', async () => {
        const { s, read, answer, later } = snapshot();
        expect(s.current()).toBeNull();
        for (let i = 0; i < 50; i++) s.current(); // one menu asks for every action
        expect(read).toHaveBeenCalledTimes(1);
        await answer(ok(facts('gemini')));
        expect(read).toHaveBeenCalledTimes(1);
        expect(s.current()?.cloud).toBe('gemini');
        later(FACTS_MAX_AGE_MS + 1);
        expect(s.current()?.cloud).toBe('gemini');
        expect(read).toHaveBeenCalledTimes(2);
    });
    it('a save during a look-up: that answer is dropped and it looks once more', async () => {
        const { s, read, answer } = snapshot();
        const first = s.refresh();
        void s.changed();
        void s.changed();
        await answer(ok(facts('old')));
        expect(s.current()).toBeNull();
        await answer(ok(facts('new')));
        await first;
        expect(s.current()?.cloud).toBe('new');
        expect(read).toHaveBeenCalledTimes(2);
    });
    it('after a save nothing is known until it was looked up; a failed look-up is "not known", not "no"', async () => {
        const { s, answer, later } = snapshot();
        void s.refresh();
        await answer(ok(facts('gemini')));
        void s.changed();
        expect(s.current()).toBeNull();
        await answer(ok(facts('claude')));
        later(FACTS_MAX_AGE_MS + 1);
        s.current();
        await answer(err('ai-facts-unreadable'));
        expect(s.current()).toBeNull();
    });
    it('a save at the very moment a look-up ends still gets a look-up of its own', async () => {
        const { s, read, answer } = snapshot();
        const first = s.refresh();
        let again: Promise<void> | null = null;
        const { reading } = s as unknown as { reading: Promise<void> };
        void reading.then(() => { again = s.changed(); });
        await answer(ok(facts('old')));
        await first;
        await answer(ok(facts('new')));
        await again;
        expect(read).toHaveBeenCalledTimes(2);
        expect(s.current()?.cloud).toBe('new');
    });
    it('a look-up that throws does not stop the next one', async () => {
        const read = vi.fn().mockRejectedValueOnce(new Error('locked')).mockResolvedValue(ok(facts('claude')));
        const s = new AiFactsSnapshot(read);
        await s.refresh();
        expect(s.current()).toBeNull();
        await s.refresh();
        expect(s.current()?.cloud).toBe('claude');
    });
});
