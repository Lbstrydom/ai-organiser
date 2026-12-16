/** Small PowerPoint, Word and PDF fixtures with invented content. */
import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { DOMParser } from '@xmldom/xmldom';
import { ok, err, type Result } from '../../src/core/result';
import type { PdfHandle } from '../../src/services/pdf/pdfPageRenderer';
import type { ReaderPorts } from '../../src/services/meetingPipeline/meetingDocs/documentReader';

export const parseXml = (xml: string): Document => new DOMParser({ onError: (level, msg) => { if (level !== 'warning') throw new Error(msg); } }).parseFromString(xml, 'text/xml') as unknown as Document;

export const readerPorts = (over: Partial<ReaderPorts> = {}): ReaderPorts => ({
    parseXml,
    openPdf: async () => err('corrupt'),
    ...over,
});

export const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

export async function deck(build: (pptx: PptxGenJS) => void): Promise<Uint8Array> {
    const pptx = new PptxGenJS();
    build(pptx);
    return new Uint8Array(await pptx.write({ outputType: 'nodebuffer' }) as Buffer);
}

/** Changes entries of an archive; a null value removes one. */
export async function rezip(bytes: Uint8Array, change: (zip: JSZip) => Promise<void> | void): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync(bytes);
    await change(zip);
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export const read = async (zip: JSZip, name: string): Promise<string> => (await zip.file(name)?.async('string')) ?? '';

export async function archive(files: Record<string, string | Uint8Array>): Promise<Uint8Array> {
    const zip = new JSZip();
    for (const [name, content] of Object.entries(files)) zip.file(name, content);
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export interface FakePage { lines: string; figure?: boolean; slow?: boolean; image?: Result<string> }

export function fakePdf(pages: FakePage[], log: { disposed: number }): PdfHandle {
    return {
        numPages: pages.length,
        getPageText: async (n) => pages[n - 1].lines,
        getPageLines: (n) => (pages[n - 1].slow ? new Promise<string>(() => {}) : Promise.resolve(pages[n - 1].lines)),
        detectFigurePages: async () => ({ pages: pages.flatMap((p, i) => (p.figure ? [{ page: i + 1, signals: { image: true, vectorOps: 0, textDensityLow: true } }] : [])), capped: false }),
        renderPageImage: async (n) => pages[n - 1].image ?? ok('data:image/jpeg;base64,/9j/4AAQ'),
        dispose: () => { log.disposed++; },
    };
}
