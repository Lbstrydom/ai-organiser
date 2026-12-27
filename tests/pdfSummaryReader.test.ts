import { describe, it, expect, vi } from 'vitest';
import {
    summarizePdfInParts, incompleteCallout, PdfReadStopped,
    type PartsDeps, type PartReply, type PdfPageSource,
} from '../src/services/pdf/pdfSummaryReader';
import type { ContentPart } from '../src/services/adapters/types';

const source = (numPages: number, over: Partial<PdfPageSource> = {}): PdfPageSource => ({
    numPages,
    getPageLines: async n => `text of page ${n}`,
    renderPageImage: async () => ({ ok: true, value: 'data:image/jpeg;base64,QUJD' }),
    ...over,
});

/** The page numbers a request holds. */
const pagesOf = (parts: ContentPart[]): number[] =>
    parts.flatMap(p => (p.type === 'text' ? [...p.text.matchAll(/<page number="(\d+)">/g)].map(m => Number(m[1])) : []));

const answer = (parts: ContentPart[]): PartReply => ({ success: true, content: `pages ${pagesOf(parts).join(',')}` });

const run = (pages: PdfPageSource, send: PartsDeps['send'], over: Partial<PartsDeps> = {}) =>
    summarizePdfInParts({
        pages, send, unreadableReason: 'unreadable',
        partPrompt: (from, to, total) => `PART ${from}-${to}/${total}`,
        ...over,
    });

describe('summarizePdfInParts', () => {
    it('sends every page exactly once, in order, as text and picture', async () => {
        const seen: number[] = [];
        let pictures = 0;
        const result = await run(source(114), async parts => {
            seen.push(...pagesOf(parts));
            pictures += parts.filter(p => p.type === 'image').length;
            return answer(parts);
        });
        expect(result.ok).toBe(true);
        expect(seen).toEqual(Array.from({ length: 114 }, (_, i) => i + 1));
        expect(pictures).toBe(114);
        if (result.ok) expect(result.value.missing).toEqual([]);
    });

    it('closes a part early when the pages hold much text', async () => {
        const sizes: number[] = [];
        await run(source(10, { getPageLines: async () => 'x'.repeat(25_000) }), async parts => {
            sizes.push(pagesOf(parts).length);
            return answer(parts);
        });
        expect(sizes).toEqual([2, 2, 2, 2, 2]);
    });

    it('names the pages of a part that failed twice, and keeps the rest', async () => {
        const send = vi.fn(async (parts: ContentPart[]): Promise<PartReply> =>
            pagesOf(parts)[0] === 21 ? { success: false, error: 'boom' } : answer(parts));
        const result = await run(source(60), send);
        expect(send).toHaveBeenCalledTimes(4);
        expect(result).toMatchObject({ ok: true, value: { missing: [{ from: 21, to: 40, reason: 'boom' }] } });
    });

    it('keeps the parts already read when the sender throws', async () => {
        const result = await run(source(40), async parts => {
            if (pagesOf(parts)[0] !== 1) throw new Error('socket closed');
            return answer(parts);
        }, { overviewPrompt: texts => texts });
        expect(result).toMatchObject({ ok: true, value: { missing: [{ from: 21, to: 40, reason: 'socket closed' }] } });
    });

    it('does not take an answer of blanks for a summary', async () => {
        const result = await run(source(5), async () => ({ success: true, content: '  ' }));
        expect(result.ok).toBe(false);
    });

    it('does not ask again for a declined part', async () => {
        const send = vi.fn(async (parts: ContentPart[]): Promise<PartReply> =>
            pagesOf(parts)[0] === 1 ? { success: false, declined: true, error: 'declined' } : answer(parts));
        await run(source(40), send);
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('splits a part whose answer is cut off, and marks a single page that still is', async () => {
        const result = await run(source(4), async parts => {
            const pages = pagesOf(parts);
            return pages.length > 1 || pages[0] === 3
                ? { success: true, content: `cut ${pages.join(',')}`, truncated: true }
                : answer(parts);
        });
        expect(result).toMatchObject({ ok: true, value: { cutShort: [3], missing: [] } });
        if (result.ok) expect(result.value.text).toBe('pages 1\n\npages 2\n\ncut 3\n\npages 4');
    });

    it('stops sending after a failure every later part would meet', async () => {
        const send = vi.fn(async (): Promise<PartReply> => ({ success: false, lasting: true, error: 'no credit' }));
        const result = await run(source(100), send);
        expect(send).toHaveBeenCalledTimes(1);
        expect(result).toEqual({ ok: false, error: 'no credit' });
    });

    it('stops after three failed parts in a row, keeping what was done', async () => {
        const send = vi.fn(async (parts: ContentPart[]): Promise<PartReply> =>
            pagesOf(parts)[0] === 1 ? answer(parts) : { success: false, error: 'busy' });
        const result = await run(source(200), send);
        expect(send).toHaveBeenCalledTimes(7);
        expect(result).toMatchObject({ ok: true, value: { missing: [{ from: 21, to: 200, reason: 'busy' }] } });
    });

    it('names a page that cannot be drawn and has no text', async () => {
        const result = await run(source(3, {
            getPageLines: async n => (n === 2 ? '' : 'words'),
            renderPageImage: async n => (n === 2 ? { ok: false, error: 'x' } : { ok: true, value: 'data:image/jpeg;base64,QUJD' }),
        }), async parts => answer(parts));
        expect(result).toMatchObject({ ok: true, value: { missing: [{ from: 2, to: 2, reason: 'unreadable' }] } });
    });

    it('puts an overview made from the parts on top', async () => {
        const result = await run(source(30), async parts => (parts.length === 1 ? { success: true, content: 'OVERVIEW' } : answer(parts)),
            { overviewPrompt: texts => texts });
        if (!result.ok) throw new Error('failed');
        expect(result.value.text.startsWith('OVERVIEW\n\npages 1,')).toBe(true);
    });

    it('gives the overview every part to its end, as long as they fit', async () => {
        let asked = '';
        await run(source(120), async parts => {
            if (parts.length > 1) return { success: true, content: 'x'.repeat(30_000) + `END ${pagesOf(parts)[0]}.` };
            asked = parts[0].type === 'text' ? parts[0].text : '';
            return { success: true, content: 'OVERVIEW' };
        }, { overviewPrompt: texts => texts });
        for (const from of [1, 21, 41, 61, 81, 101]) expect(asked).toContain(`END ${from}.`);
    });

    it('sends nothing more after Cancel', async () => {
        const abort = new AbortController();
        const send = vi.fn(async (parts: ContentPart[]) => { abort.abort(); return answer(parts); });
        await expect(run(source(100), send, { signal: abort.signal })).rejects.toBeInstanceOf(PdfReadStopped);
        expect(send).toHaveBeenCalledTimes(1);
    });
});

describe('incompleteCallout', () => {
    const words = { title: 'Incomplete', missingLine: 'Pages {pages}: {reason}', cutShortLine: 'Cut at {pages}.' };

    it('is empty when everything is there', () => {
        expect(incompleteCallout(words, { missing: [], cutShort: [] })).toBe('');
    });

    it('lists what is missing', () => {
        expect(incompleteCallout(words, { missing: [{ from: 3, to: 3, reason: 'a' }, { from: 5, to: 9, reason: 'b' }], cutShort: [11] }))
            .toBe('> [!warning] Incomplete\n> Pages 3: a\n> Pages 5–9: b\n> Cut at 11.\n\n');
    });
});

describe('the short summary over folded details', () => {
    const folds = { page: 'Page {from}', pages: 'Pages {from}–{to}', detailsBelow: 'Details below.' };
    const section = (parts: ContentPart[]): string => `## Part from ${pagesOf(parts)[0]}\ntext of ${pagesOf(parts)[0]}`;
    const withOverview = (overview: PartReply) => run(source(40), async parts => (parts.length === 1 ? overview : { success: true, content: section(parts) }),
        { overviewPrompt: texts => texts, folds });

    it('folds the sections under the summary', async () => {
        const result = await withOverview({ success: true, content: 'SHORT' });
        expect(result).toMatchObject({ ok: true, value: { text:
            'SHORT\n\nDetails below.\n\n> [!aio-section]- Part from 1\n> text of 1\n\n> [!aio-section]- Part from 21\n> text of 21' } });
    });

    it.each([
        ['fails', { success: false, error: 'x' }],
        ['is declined', { success: false, declined: true }],
        ['is cut off', { success: true, content: 'SHO', truncated: true }],
        ['is blank', { success: true, content: '  ' }],
    ])('leaves the sections open when the summary %s', async (_how, overview) => {
        const result = await withOverview(overview);
        expect(result).toMatchObject({ ok: true, value: { text: '## Part from 1\ntext of 1\n\n## Part from 21\ntext of 21' } });
    });
});
