import { describe, it, expect } from 'vitest';
import { VisionService } from '../src/services/visionService';
import { previewText } from '../src/utils/previewText';

const read = (response: string) => (new VisionService({} as never) as unknown as { parseDigitiseResponse(r: string): { extractedText: string; uncertainties?: string[] } }).parseDigitiseResponse(response);

describe('what a picture reading keeps', () => {
    it.each(['[None - purely text-based notes]', '[none]', '- [None - no diagram detected]', '```mermaid\n[No diagram]\n```'])('drops the placeholder %s', (junk) => {
        const r = read(`## Extracted Text\n\nBuy soil\n\n## Diagram\n\n${junk}\n\n## Uncertainties\n\n- one word`);
        expect(r.extractedText).toBe('Buy soil');
        expect(r.uncertainties).toEqual(['one word']);
    });

    it('keeps a bracketed line that is text', () => {
        expect(read('## Extracted Text\n\n[Noneaton depot, door 2]').extractedText).toBe('[Noneaton depot, door 2]');
        expect(read('## Extracted Text\n\n[None of the above]').extractedText).toBe('[None of the above]');
    });
});

describe('the preview of a search result', () => {
    it('leaves out the properties and what is hidden', () => {
        expect(previewText('---\ntags: a\n---\n%% private %%Soil <!-- aio:x -->order\n\nis due')).toBe('Soil order is due');
    });
});
