/** Where keyboard focus goes when the row it was on has left the list (imported, hidden or linked) and the list is redrawn. */

/**
 * The row to focus instead of `lost`: the next row that is still there, else the previous one that is, else null (the caller then
 * uses the primary button). `before` and `after` are the row ids in display order, before and after the redraw.
 */
export function focusFallbackId(before: readonly string[], after: readonly string[], lost: string): string | null {
    const still = new Set(after);
    const at = before.indexOf(lost);
    if (at === -1) return after[0] ?? null;
    for (let i = at + 1; i < before.length; i++) if (still.has(before[i])) return before[i];
    for (let i = at - 1; i >= 0; i--) if (still.has(before[i])) return before[i];
    return null;
}
