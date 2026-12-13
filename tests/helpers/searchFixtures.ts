import { vi } from 'vitest';
import type { ClaudeWebSearchAdapter } from '../../src/services/research/adapters/claudeWebSearchAdapter';

export function makeClaudeSearchService(adapter: ClaudeWebSearchAdapter) {
    return {
        search: vi.fn(),
        getProvider: vi.fn().mockReturnValue(adapter),
    } as any;
}

export function makeSearchStub() {
    return { search: vi.fn() } as any;
}

export function makeUsageService() {
    return {
        checkBudget: vi.fn().mockReturnValue({ allowed: true }),
        recordOperation: vi.fn().mockResolvedValue(undefined),
    } as any;
}
