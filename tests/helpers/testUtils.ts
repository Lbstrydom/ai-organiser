/**
 * Tiny helpers that many test files had copied verbatim (flagged by `arch:duplicates`).
 */

/** Wait one zero-delay timer turn so pending async work can settle. */
export const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Install a global `require` stand-in, or remove it with `null`. */
export function setRequireImpl(impl: ((mod: string) => unknown) | null): void {
    if (impl === null) {
        delete (globalThis as { require?: unknown }).require;
    } else {
        (globalThis as { require?: (mod: string) => unknown }).require = impl;
    }
}

/** A deterministic `aio-…` UUID-shaped id for fixture number `n`. */
export const id = (n: number): string => `aio-${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;

export const noop = (): void => {};

type MockEl = { _dispatch(event: string): void };

export function dispatchClick(el: unknown): void {
    (el as MockEl)._dispatch('click');
}
