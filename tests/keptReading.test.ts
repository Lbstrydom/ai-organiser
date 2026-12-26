/** What stands behind the links of kept things: which are read, with which company, who has to agree first, and what is said of those that could not be read. */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));
const m = vi.hoisted(() => ({ consent: vi.fn(), video: vi.fn(), audio: vi.fn(), pdf: vi.fn() }));
vi.mock('../src/services/privacyNotice', () => ({ ensurePrivacyConsent: m.consent }));
vi.mock('../src/services/apiKeyHelpers', () => ({ getYouTubeGeminiApiKey: m.video, getAudioTranscriptionApiKey: m.audio }));
vi.mock('../src/services/pdfTranslationService', () => ({ getPdfProviderConfig: m.pdf }));

import { createTFile } from './mocks/obsidian';
import { ContentExtractionService, type ExtractedContent } from '../src/services/contentExtractionService';
import { readKept } from '../src/services/keptForLater/workInReading';
import { en } from '../src/i18n/en';
import { FIXED } from '../src/core/fixedValues';
import type { DetectedContent } from '../src/utils/embeddedContentDetector';
import { entriesOf } from '../src/utils/keptSection';
import { fitKept, isWhole, type ReadKept } from '../src/services/keptForLater/workInText';

const PDF = { provider: 'gemini', apiKey: 'pdf-key', model: 'some-model' };
const VAULT = ['report.pdf', 'talk.wav', 'pic.png', 'Sails.md'].map((p) => createTFile(p));
const plugin = (settings: object = {}) => ({
    app: { metadataCache: { getFirstLinkpathDest: (p: string) => VAULT.find((f) => f.path === p || f.path === `${p}.md`) ?? null }, vault: {} },
    settings: { serviceType: 'cloud', cloudServiceType: 'claude', summarizeTimeoutSeconds: 120, summaryLanguage: 'auto', ...settings },
    t: en,
}) as any;
const kept = (...lines: string[]) => entriesOf(`## Kept for later\n\n${lines.map((l, i) => `### Source: T${i} (2026-01-01)\n\n${l}`).join('\n\n')}\n`);
const read = async (p: any, entries = kept('https://a.example/x'), signal?: AbortSignal): Promise<ReadKept[]> => { const r = await readKept(p, entries, VAULT[0], () => undefined, signal); if (!r.ok) throw new Error(r.error); return r.value; };

let extract: ReturnType<typeof vi.spyOn>;
const asked = (): DetectedContent[] => extract.mock.calls.flatMap((c: unknown[]) => c[0] as DetectedContent[]);
beforeEach(() => {
    vi.clearAllMocks();
    m.consent.mockResolvedValue(true);
    for (const key of [m.video, m.audio, m.pdf]) key.mockResolvedValue(null);
    extract = vi.spyOn(ContentExtractionService.prototype, 'extractContent').mockImplementation(async (items: DetectedContent[]) => ({ items: items.map((source): ExtractedContent => (/dead/.test(source.url) ? { source, content: '', success: false, error: 'HTTP 404' } : { source, content: `words of ${source.url}`, success: true })), textContent: [], binaryContent: [], errors: [] }));
});
afterEach(() => { extract.mockRestore(); });

describe('reading kept things', () => {
    it('a text without links goes as it is, and nothing is opened', async () => {
        expect(await read(plugin(), kept('Just some words.'))).toMatchObject([{ text: 'Just some words.', read: [], unread: [] }]);
        expect(extract).not.toHaveBeenCalled();
    });
    it('every link of every thing is read, each for its own thing: titled, bare, with a bracket in it, and a file', async () => {
        const out = await read(plugin(), kept('Look at [Hulls](https://a.example/x_(y)). And https://b.example/z.', '![[report.pdf]]'));
        expect(asked().map((i) => [i.type, i.url])).toEqual([['web-link', 'https://a.example/x_(y)'], ['web-link', 'https://b.example/z'], ['pdf', 'report.pdf']]);
        expect(out[0].text).toBe('Look at [Hulls](https://a.example/x_(y)). And https://b.example/z.\n\nText of Hulls:\nwords of https://a.example/x_(y)\n\nText of Z — b.example:\nwords of https://b.example/z'.replace('Z — b.example', out[0].read[1].title));
        expect(out[1].text).toBe('Text of report.pdf:\nwords of report.pdf');
        expect(out.map((o) => o.read.map((s) => s.link))).toEqual([['https://a.example/x_(y)', 'https://b.example/z'], ['report.pdf']]);
    });
    it('a link that stands in two things is opened once and counts for both', async () => {
        const out = await read(plugin(), kept('One https://a.example/x', 'Two https://a.example/x'));
        expect(extract).toHaveBeenCalledTimes(1);
        for (const o of out) expect(o.text).toContain('words of https://a.example/x');
    });
    it('another note is read when it is the thing itself, not when a text only names it', async () => {
        const [itself, named] = await read(plugin(), kept('[[Sails]]', 'As I say in [[Sails]], wood.'));
        expect(asked().map((i) => i.url)).toEqual(['Sails']);
        expect(itself.text).toContain('words of Sails');
        expect(itself.read).toEqual([{ type: 'note', title: 'Sails', link: 'Sails', isInternal: true }]);
        expect(named).toMatchObject({ text: 'As I say in [[Sails]], wood.', unread: [] });
    });
    it('says of each that could not be read why, and keeps the rest; one with nothing else has nothing to send', async () => {
        const out = await read(plugin(), kept('Mine. https://dead.example/a and https://a.example/x', 'https://dead.example/b', '![[gone.pdf]] ![[pic.png]] ![[talk.wav]]'));
        expect(out[0].text).toContain('words of https://a.example/x');
        expect(out[0].unread).toEqual([{ name: expect.stringContaining('dead.example'), reason: 'page' }]);
        expect(out[1]).toMatchObject({ text: '', read: [] });
        expect(out[2].unread.map((u) => u.reason)).toEqual(['picture', 'audio-key']);
        expect(asked().map((i) => i.url)).not.toContain('talk.wav');
        extract.mockImplementation(async (items: DetectedContent[]) => ({ items: items.map((source): ExtractedContent => ({ source, content: '', success: false })), textContent: [], binaryContent: [], errors: [] }));
        expect((await read(plugin(), kept('![[gone.pdf]] ![[report.pdf]] https://youtu.be/dQw4w9WgXcQ')))[0].unread.map((u) => u.reason).sort()).toEqual(['file', 'missing', 'video']);
    });
});

describe('what the links are', () => {
    it('a page in a document is that document, and a heading that is a link is a source', async () => {
        const [, ...things] = await read(plugin(), entriesOf('## Kept for later\n\nx\n\n### Source: P (2026-01-01)\n> From: [[report.pdf#page=3]]\n\n### [Article](https://a.example/y)\n\nMine.\n'));
        expect(asked().map((i) => [i.type, i.resolvedFile?.path ?? i.url])).toEqual([['pdf', 'report.pdf'], ['web-link', 'https://a.example/y']]);
        expect(things.map((o) => o.unread)).toEqual([[], []]);
    });
    it('one that was read only in part stays kept', async () => {
        extract.mockImplementationOnce(async (items: DetectedContent[]) => ({ items: [{ source: items[0], content: 'the start', success: true, truncated: true }], textContent: [], binaryContent: [], errors: [] }));
        const out = await read(plugin(), kept('https://a.example/x', 'https://b.example/z'));
        expect(fitKept(out, 5000).sent.map(isWhole)).toEqual([false, true]);
    });
});

describe('when something breaks', () => {
    it('one link: the others are still read', async () => {
        extract.mockRejectedValueOnce(new Error('socket'));
        const [thing] = await read(plugin(), kept('https://a.example/x https://b.example/z'));
        expect(thing.unread.map((u) => u.reason)).toEqual(['page']);
        expect(thing.text).toContain('words of https://b.example/z');
    });
    it('the keys cannot be reached: the same as without keys, and the rest is read', async () => {
        for (const key of [m.video, m.audio, m.pdf]) key.mockRejectedValue(new Error('locked'));
        const [thing] = await read(plugin(), kept('Mine. https://youtu.be/dQw4w9WgXcQ ![[talk.wav]] ![[report.pdf]] https://a.example/x'));
        expect(thing.unread.map((u) => u.reason)).toEqual(['audio-key']);
        expect(thing.read).toHaveLength(3);
    });
    it('the question about sending breaks: a reason in words, and nothing is opened', async () => {
        m.consent.mockRejectedValue(new Error('closed'));
        await expect(read(plugin())).rejects.toThrow(en.modals.workIn.nothingRead);
        expect(extract).not.toHaveBeenCalled();
    });
});

describe('with which company, and who agrees', () => {
    it('without their own keys: a video by its captions, a document as text', async () => {
        const pdf = vi.spyOn(ContentExtractionService.prototype, 'setPdfExtractionConfig');
        await read(plugin(), kept('https://youtu.be/dQw4w9WgXcQ ![[report.pdf]]'));
        expect(pdf).toHaveBeenCalledWith(undefined);
        expect((extract.mock.contexts[0] as any).youtubeGeminiConfig).toBeUndefined();
        expect(extract.mock.calls.every((c: unknown[]) => c[2] === true)).toBe(true);
        expect(m.consent.mock.calls.map((c) => c[1])).toEqual(['claude']);
        pdf.mockRestore();
    });
    it('with keys: each is set up with its own, and each company is asked about once, before anything is opened', async () => {
        const pdf = vi.spyOn(ContentExtractionService.prototype, 'setPdfExtractionConfig'), audio = vi.spyOn(ContentExtractionService.prototype, 'setAudioTranscriptionConfig');
        m.video.mockResolvedValue('video-key'); m.pdf.mockResolvedValue(PDF); m.audio.mockResolvedValue({ key: 'audio-key', provider: 'openai' });
        m.consent.mockImplementation(async () => { expect(extract).not.toHaveBeenCalled(); return true; });
        await read(plugin({ summaryLanguage: 'Dutch' }), kept('https://youtu.be/dQw4w9WgXcQ ![[report.pdf]] ![[talk.wav]]'));
        expect(m.consent.mock.calls.map((c) => c[1])).toEqual(['claude', 'gemini', 'openai']);
        expect(pdf).toHaveBeenCalledWith({ ...PDF, language: 'Dutch' });
        expect(audio).toHaveBeenCalledWith({ provider: 'openai', apiKey: 'audio-key' });
        expect(extract.mock.calls.every((c: unknown[]) => c[2] === false)).toBe(true);
        expect((extract.mock.contexts[0] as any).youtubeGeminiConfig).toEqual({ apiKey: 'video-key', model: FIXED.youtubeModel, timeoutMs: 120000 });
        pdf.mockRestore(); audio.mockRestore();
    });
    it('an AI on this computer needs no word, the others still do', async () => {
        m.video.mockResolvedValue('k');
        await read(plugin({ serviceType: 'local' }), kept('https://youtu.be/dQw4w9WgXcQ'));
        expect(m.consent.mock.calls.map((c) => c[1])).toEqual(['gemini']);
    });
    it('no means no: nothing is opened', async () => {
        m.consent.mockResolvedValue(false);
        await expect(read(plugin())).rejects.toThrow('cancelled');
        expect(extract).not.toHaveBeenCalled();
    });
    it('stopped in the middle: the next link is not opened', async () => {
        const stop = new AbortController();
        extract.mockImplementationOnce(async () => { stop.abort(); return { items: [], textContent: [], binaryContent: [], errors: [] }; });
        await expect(read(plugin(), kept('https://a.example/x https://b.example/z'), stop.signal)).rejects.toThrow('cancelled');
        expect(extract).toHaveBeenCalledTimes(1);
    });
});
