/**
 * Tiny helpers that many test files had copied verbatim (flagged by `arch:duplicates`).
 */
import { createHash } from 'node:crypto';

/** Wait `turns` zero-delay timer turns (one by default) so pending async work can settle. */
export async function flush(turns = 1): Promise<void> {
    for (let i = 0; i < turns; i++) await new Promise((r) => setTimeout(r, 0));
}

/** Let promises that are already settled run on, without a timer turn. */
export async function microtasks(): Promise<void> {
    for (let i = 0; i < 10; i++) await Promise.resolve();
}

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

export const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
export const sha256Of = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
/** The same hash behind a promise, for a port that hashes asynchronously. */
export const sha256Later = async (text: string): Promise<string> => sha256Of(text);

/** Ids that differ only in their number, each in the shape its reader accepts. */
export const idOf = (n: number): string => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
export const uuidEndingIn = (n: number): string => `3f2b8a4e-1c6d-4e5f-9a7b-${String(n).padStart(12, '0')}`;
export const repeatedId = (n: number): string => `aio-${String(n).repeat(8)}-1111-1111-1111-${String(n).repeat(12)}`;

/** A signal nobody aborts. */
export const neverStopped = (): AbortSignal => new AbortController().signal;

export const buttonsIn = (el: HTMLElement): HTMLButtonElement[] => Array.from(el.querySelectorAll('button'));
/** What the page shows: its text, its buttons, and the one button with this name. */
export const pageText = (): string => document.body.textContent ?? '';
export const pageButtons = (): HTMLButtonElement[] => buttonsIn(document.body);
export function pageButton(name: string | RegExp): HTMLButtonElement {
    const found = pageButtons().find((b) => (typeof name === 'string' ? b.textContent === name : name.test(b.textContent ?? '')));
    if (!found) throw new Error(`no button ${String(name)} in ${pageButtons().map((b) => b.textContent).join(' | ')}`);
    return found;
}
