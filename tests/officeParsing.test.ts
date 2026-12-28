/**
 * officeparser never gets a PDF (its bundled pdf.js, GHSA-hq66-cqwq-w95j); PDFs are read with Obsidian's pdf.js.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const parseOffice = vi.hoisted(() => vi.fn());
const getDocument = vi.hoisted(() => vi.fn());
vi.mock('officeparser', () => ({ parseOffice }));
vi.mock('obsidian', async () => ({
    ...(await import('./mocks/obsidian')),
    loadPdfJs: () => Promise.resolve({ getDocument }),
    requestUrl: vi.fn(),
}));

import { App, TFile, requestUrl } from 'obsidian';
import { loadOfficeParser, NOT_AN_OFFICE_FILE } from '../src/services/officeParsing';
import { DocumentExtractionService } from '../src/services/documentExtractionService';
import { __resetPdfJsCacheForTests } from '../src/services/pdf/pdfPageRenderer';

const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const PDF = '%PDF-1.4\nmade up';

function file(path: string): TFile {
    const f = new TFile();
    Object.assign(f, { path, name: path, extension: path.split('.').pop() });
    return f;
}

function pdfSays(line: string): void {
    getDocument.mockReturnValue({
        promise: Promise.resolve({
            numPages: 1,
            getPage: () => Promise.resolve({ getTextContent: () => Promise.resolve({ items: [{ str: line }] }) }),
            destroy: () => undefined,
        }),
    });
}

beforeEach(() => {
    parseOffice.mockReset();
    getDocument.mockReset();
    __resetPdfJsCacheForTests();
});

describe('officeparser guard', () => {
    it.each([
        ['a PDF', PDF],
        ['a PDF behind a byte-order mark', `\uFEFF${PDF}`],
        ['a PDF behind an ID3 tag', `ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000${PDF}`],
        ['nothing', ''],
    ])('refuses %s', async (_name, content) => {
        const parser = await loadOfficeParser();
        await expect(parser!.parseOffice(bytes(content))).rejects.toThrow(NOT_AN_OFFICE_FILE);
        expect(parseOffice).not.toHaveBeenCalled();
    });

    it('passes an RTF file on', async () => {
        parseOffice.mockResolvedValue({ toText: () => 'words' });
        const parser = await loadOfficeParser();
        await parser!.parseOffice(bytes('{\\rtf1 words}'));
        expect(parseOffice).toHaveBeenCalled();
    });

    it('passes a zip-based file on', async () => {
        parseOffice.mockResolvedValue({ toText: () => 'words' });
        const parser = await loadOfficeParser();
        expect((await parser!.parseOffice(bytes('PK\u0003\u0004rest'))).toText()).toBe('words');
    });

    it.each(['a.docx', 'a.pptx'])('says so for a PDF renamed to %s', async (name) => {
        const app = new App();
        app.vault.readBinary = vi.fn().mockResolvedValue(bytes(PDF));
        const result = await new DocumentExtractionService(app).extractText(file(name));
        expect(result).toEqual({ success: false, error: NOT_AN_OFFICE_FILE });
        expect(parseOffice).not.toHaveBeenCalled();
    });

    it('is the only importer of officeparser', () => {
        const root = join(__dirname, '..', 'src');
        const importers = (readdirSync(root, { recursive: true }) as string[])
            .filter((p) => p.endsWith('.ts') && /(from|import\()\s*['"]officeparser/.test(readFileSync(join(root, p), 'utf8')))
            .map((p) => p.replace(/\\/g, '/'));
        expect(importers).toEqual(['services/officeParsing.ts']);
    });
});

describe('PDF text', () => {
    it('fails an external PDF that pdf.js cannot read, without byte-scraping it', async () => {
        getDocument.mockImplementation(() => ({ promise: Promise.reject(new Error('encrypted')) }));
        const result = await new DocumentExtractionService(new App()).extractPdfBytes(bytes(`${PDF} (stream noise)`));
        expect(result.success).toBe(false);
    });

    it('reads a vault PDF with pdf.js, not officeparser', async () => {
        pdfSays('purple herons');
        const app = new App();
        app.vault.readBinary = vi.fn().mockResolvedValue(bytes(PDF));
        const result = await new DocumentExtractionService(app).extractText(file('a.pdf'));
        expect(result).toEqual({ success: true, text: 'purple herons' });
        expect(parseOffice).not.toHaveBeenCalled();
    });

    it.each(['https://example.com/a.pdf', 'https://example.com/download?id=1', 'https://example.com/report.txt'])('reads %s with pdf.js', async (url) => {
        pdfSays('linked herons');
        vi.mocked(requestUrl).mockResolvedValue({ arrayBuffer: bytes(PDF), headers: {} } as never);
        const result = await new DocumentExtractionService(new App()).extractFromUrl(url);
        expect(result).toEqual({ success: true, text: 'linked herons' });
        expect(parseOffice).not.toHaveBeenCalled();
    });
});
