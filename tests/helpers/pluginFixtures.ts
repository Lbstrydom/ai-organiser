import { vi } from 'vitest';

export const asPlugin = (p: unknown) => p as any;

export function storedDataPlugin(initial: Record<string, unknown>) {
    const state = { stored: structuredClone(initial) as Record<string, unknown> };
    return { state, loadData: async () => structuredClone(state.stored), saveData: vi.fn(async (d: Record<string, unknown>) => { state.stored = structuredClone(d); }) };
}
