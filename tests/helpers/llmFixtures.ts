import { vi } from 'vitest';

export function makeMockLLMRaw(content: string) {
    return {
        summarizeText: vi.fn().mockResolvedValue({
            success: true,
            content
        })
    } as any;
}

export function makeMockLLMUnsuccessful() {
    return {
        summarizeText: vi.fn().mockResolvedValue({
            success: false,
            content: null,
            error: 'Rate limited'
        })
    } as any;
}

export function makeMockLLM(response: object) {
    return {
        summarizeText: vi.fn().mockResolvedValue({
            success: true,
            content: JSON.stringify(response)
        })
    } as any;
}
