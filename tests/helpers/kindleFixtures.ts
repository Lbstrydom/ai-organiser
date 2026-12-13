import type { KindleBook, KindleHighlight } from '../../src/services/kindle/kindleTypes';

export function makeHighlight(overrides: Partial<KindleHighlight> = {}): KindleHighlight {
    return {
        id: 'kh-00000001',
        text: 'Test highlight text.',
        page: 42,
        location: '1406-1407',
        ...overrides,
    };
}

export function makeBook(overrides: Partial<KindleBook> = {}): KindleBook {
    return {
        title: 'Thinking, Fast and Slow',
        author: 'Daniel Kahneman',
        highlightCount: 1,
        highlights: [makeHighlight()],
        ...overrides,
    };
}
