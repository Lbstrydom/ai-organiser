/**
 * A long or large PDF is read in parts: each page goes as a picture plus its text, to the company that reads PDFs,
 * which is what that company does with a PDF sent whole. Every page is in exactly one part, or is named as missing.
 * Pure over the page source and the sender.
 */
import type { Result } from '../../core/result';
import type { ContentPart } from '../adapters/types';
import { foldSections, type FoldTitles, type PartText } from '../../utils/pdfSectionFolds';

/** The largest PDF sent whole. As base64 it stays under the smallest documented request limit (32 MB). */
export const WHOLE_PDF_MAX_BYTES = 20 * 1024 * 1024;
/** Above this many pages one answer no longer fits the document, so it is read in parts. */
export const WHOLE_PDF_MAX_PAGES = 30;
/** Nothing larger is opened: it would not fit in memory. */
export const PDF_MAX_BYTES = 400 * 1024 * 1024;

const PART_PAGES = 20;
const PART_TEXT_CHARS = 60_000;
/** Base64 characters of the pictures of one part. */
const PART_IMAGE_CHARS = 16 * 1024 * 1024;
const LONG_EDGE = 1600;
const PART_TOKENS = 8192;
/** About 100,000 tokens: the summaries of some 400 pages whole. Above it each part gives an equal share. */
const OVERVIEW_CHARS = 400_000;
const FAILED_IN_A_ROW = 3;

/** The pages of an open PDF. */
export interface PdfPageSource {
    readonly numPages: number;
    getPageLines(page: number): Promise<string>;
    renderPageImage(page: number, maxPx?: number, longEdge?: number): Promise<Result<string>>;
}

export interface PartReply {
    success: boolean;
    content?: string;
    error?: string;
    truncated?: boolean;
    declined?: boolean;
    /** The same would happen to every later part (key, credit, model, no network). */
    lasting?: boolean;
}

export type SendParts = (parts: ContentPart[], maxTokens: number) => Promise<PartReply>;

export interface MissingPages { from: number; to: number; reason: string }

export interface PartsSummary {
    /** The parts in page order. With a short summary on top, their sections are folded under it. */
    text: string;
    missing: MissingPages[];
    /** Pages whose answer stopped before its end. */
    cutShort: number[];
}

export interface PartsDeps {
    pages: PdfPageSource;
    send: SendParts;
    partPrompt: (from: number, to: number, total: number) => string;
    /** Asks for the short summary of the part texts. Left out when there is one part. */
    overviewPrompt?: (partTexts: string) => string;
    /** Folds the sections under the short summary, with the line that says so. Without it, or without a summary, they stand open. */
    folds?: FoldTitles & { detailsBelow: string };
    onProgress?: (from: number, to: number, total: number) => void;
    signal?: AbortSignal;
    /** Said for a page that could not be drawn and has no text. */
    unreadableReason: string;
}

interface Page { number: number; image?: string; text: string }

export class PdfReadStopped extends Error {
    constructor() { super('Aborted'); this.name = 'AbortError'; }
}

export async function summarizePdfInParts(deps: PartsDeps): Promise<Result<PartsSummary>> {
    const { pages: source, signal } = deps;
    // A sender that throws is a failed part, not the end of the parts already read.
    const send: SendParts = async (parts, maxTokens) => {
        try {
            return await deps.send(parts, maxTokens);
        } catch (error) {
            if (signal?.aborted) throw error;
            return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
    };
    const total = source.numPages;
    const texts: PartText[] = [];
    const missing: MissingPages[] = [];
    const cutShort: number[] = [];
    let failedInARow = 0;
    let stop: string | null = null;
    let lastError = deps.unreadableReason;

    const checkStopped = (): void => { if (signal?.aborted) throw new PdfReadStopped(); };

    const miss = (from: number, to: number, reason: string): void => {
        const last = missing.at(-1);
        if (last && last.reason === reason && last.to + 1 === from) last.to = to;
        else missing.push({ from, to, reason });
    };

    const read = async (number: number): Promise<Page> => {
        const text = await source.getPageLines(number).catch(() => '');
        const drawn = await source.renderPageImage(number, undefined, LONG_EDGE).catch(() => null);
        return { number, text, image: drawn?.ok ? drawn.value : undefined };
    };

    const request = (part: Page[]): ContentPart[] => {
        const content: ContentPart[] = [];
        for (const page of part) {
            content.push({ type: 'text', text: `<page number="${page.number}">\n${page.text}\n</page>` });
            const data = page.image?.slice(page.image.indexOf(',') + 1);
            if (data) content.push({ type: 'image', data, mediaType: 'image/jpeg' });
        }
        content.push({ type: 'text', text: deps.partPrompt(part[0].number, part[part.length - 1].number, total) });
        return content;
    };

    const ask = async (part: Page[]): Promise<void> => {
        checkStopped();
        const from = part[0].number;
        const to = part[part.length - 1].number;
        if (stop !== null) { miss(from, to, stop); return; }
        deps.onProgress?.(from, to, total);
        let reply = await send(request(part), PART_TOKENS);
        checkStopped();
        // One more try, unless trying again cannot help.
        if (!reply.success && !reply.truncated && !reply.declined && !reply.lasting) {
            reply = await send(request(part), PART_TOKENS);
            checkStopped();
        }
        // An answer of blanks is no answer.
        const content = reply.content?.trim() ?? '';
        if (reply.truncated) {
            if (part.length > 1) {
                const half = Math.ceil(part.length / 2);
                await ask(part.slice(0, half));
                await ask(part.slice(half));
                return;
            }
            if (content) { texts.push({ from, to, text: content }); cutShort.push(from); failedInARow = 0; return; }
        }
        if (reply.success && content && !reply.truncated) {
            texts.push({ from, to, text: content });
            failedInARow = 0;
            return;
        }
        lastError = reply.error || lastError;
        miss(from, to, lastError);
        failedInARow++;
        if (reply.lasting || failedInARow >= FAILED_IN_A_ROW) stop = lastError;
    };

    let part: Page[] = [];
    let textChars = 0;
    let imageChars = 0;
    const flush = async (): Promise<void> => {
        if (part.length) await ask(part);
        part = [];
        textChars = 0;
        imageChars = 0;
    };

    for (let number = 1; number <= total; number++) {
        checkStopped();
        if (stop !== null) { await flush(); miss(number, total, stop); break; }
        const page = await read(number);
        if (!page.image && !page.text.trim()) {
            await flush();
            miss(number, number, deps.unreadableReason);
            continue;
        }
        const size = page.image?.length ?? 0;
        if (part.length && (textChars + page.text.length > PART_TEXT_CHARS || imageChars + size > PART_IMAGE_CHARS)) await flush();
        part.push(page);
        textChars += page.text.length;
        imageChars += size;
        if (part.length >= PART_PAGES) await flush();
    }
    await flush();

    if (!texts.length) return { ok: false, error: lastError };

    const summaries = texts.map(t => t.text);
    const whole = summaries.join('\n\n');
    let text = whole;
    if (texts.length > 1 && deps.overviewPrompt && stop === null) {
        checkStopped();
        // An equal share of each part, so that the end counts as much as the start.
        const share = whole.length <= OVERVIEW_CHARS ? Infinity : Math.floor(OVERVIEW_CHARS / texts.length);
        const reply = await send([{ type: 'text', text: deps.overviewPrompt(summaries.map(t => t.slice(0, share)).join('\n\n')) }], PART_TOKENS);
        checkStopped();
        const overview = reply.success && !reply.truncated ? reply.content?.trim() : undefined;
        if (overview) {
            const details = deps.folds ? `${deps.folds.detailsBelow}\n\n${foldSections(texts, deps.folds)}` : whole;
            text = `${overview}\n\n${details}`;
        }
    }
    return { ok: true, value: { text, missing: missing.sort((a, b) => a.from - b.from), cutShort } };
}

export interface CalloutWords {
    /** "Incomplete: not every page is in this summary" */
    title: string;
    /** "Pages {pages}: {reason}" */
    missingLine: string;
    /** "The summary of page {pages} stops before its end." */
    cutShortLine: string;
}

/** The warning on top of a summary that does not hold everything. Built here, never by a model. Empty when all is there. */
export function incompleteCallout(words: CalloutWords, summary: Pick<PartsSummary, 'missing' | 'cutShort'>): string {
    const lines = summary.missing.map(m => words.missingLine
        .replace('{pages}', () => (m.from === m.to ? `${m.from}` : `${m.from}–${m.to}`))
        .replace('{reason}', () => m.reason));
    if (summary.cutShort.length) lines.push(words.cutShortLine.replace('{pages}', summary.cutShort.join(', ')));
    return lines.length ? `> [!warning] ${words.title}\n${lines.map(l => `> ${l}`).join('\n')}\n\n` : '';
}
