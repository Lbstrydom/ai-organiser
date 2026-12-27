import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestUrl, type App } from 'obsidian';
import { fetchArticle } from '../src/services/webContentService';
import { PdfService } from '../src/services/pdfService';

vi.mock('obsidian', async (original) => ({ ...await original<typeof import('obsidian')>(), requestUrl: vi.fn() }));

const asked = () => vi.mocked(requestUrl).mock.calls.map(call => (call[0] as { url: string }).url);
const reply = (value: object) => vi.mocked(requestUrl).mockResolvedValue(value as never);

describe('web links to a PDF', () => {
    beforeEach(() => vi.mocked(requestUrl).mockReset());

    it('does not read a PDF through the text service when the address does not say it is one', async () => {
        reply({ status: 200, headers: { 'content-type': 'application/pdf' }, text: '%PDF-1.7' });
        const result = await fetchArticle('https://example.com/download?id=1');
        expect(result.isPdfUrl).toBe(true);
        expect(asked()).toEqual(['https://example.com/download?id=1']);
    });

    it('asks for an http link over https', async () => {
        reply({ status: 200, headers: {}, text: '', arrayBuffer: new TextEncoder().encode('%PDF-1.7\n').buffer });
        const result = await new PdfService({} as App).readOutsidePdfBytes('http://example.com/a.pdf');
        expect(result.ok).toBe(true);
        expect(asked()).toEqual(['https://example.com/a.pdf']);
    });

    it('says a shared Drive file that is not a PDF is not a PDF', async () => {
        reply({ status: 200, headers: {}, text: 'PK\u0003\u0004', arrayBuffer: new TextEncoder().encode('PK\u0003\u0004').buffer });
        const result = await new PdfService({} as App).readOutsidePdfBytes('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUv/view');
        expect(result).toEqual({ ok: false, error: 'pdf-link-not-pdf' });
    });
});
