/** A message that says "the note is being written" must not stay up while the Review changes window waits for an answer: it hears when that window opens. */
const listeners = new Set<() => void>();

/** Calls `fn` each time a Review changes window opens; the returned function stops listening. */
export function whenReviewOpens(fn: () => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

export function announceReviewOpened(): void {
    for (const fn of [...listeners]) { try { fn(); } catch { /* a listener never stops the window */ } }
}
