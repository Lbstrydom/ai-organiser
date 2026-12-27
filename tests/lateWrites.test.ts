/**
 * What is asked for in one note is written in that note. A tab keeps its editor when another note is opened in it, so while the AI works,
 * or while a window waits for a click, the same editor can come to show another note: that note must stay as it is.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const at = vi.hoisted(() => ({ choose: null as null | ((r: unknown) => void), action: 'cursor', wait: () => { /* the person does nothing meanwhile */ }, answer: 'THE SUMMARY' as string, pick: null as null | ((c: unknown) => void), marked: [] as unknown[][], shown: 0, page: 'Words.', pdf: null as unknown, cut: false, undo: null as null | (() => Promise<void>), cancel: () => { /* nothing runs */ }, fetchFails: false, transcribed: 0, size: 'truncate' }));
// A running summary shows a notice with a ticking time: not drawn here
vi.mock('../src/services/progress/progressReporter', () => ({ ProgressReporter: class { constructor(o: { abortController: AbortController }) { at.cancel = () => o.abortController.abort(); } setPhase(): void { /* not drawn */ } succeed(): void { /* not drawn */ } } }));
vi.mock('../src/ui/modals/MultiSourceModal', () => ({ MultiSourceModal: class { constructor(_a: unknown, _p: unknown, _c: unknown, done: (r: unknown) => void) { at.choose = done; } open() { /* the test chooses */ } } }));
vi.mock('../src/ui/modals/SummaryResultModal', () => ({ SummaryResultModal: class { constructor(_a: unknown, _p: unknown, _o: unknown, private readonly done: (a: string) => void) {} open() { at.shown++; this.done(at.action); } } }));
vi.mock('../src/ui/modals/HighlightColorModal', async (real) => ({ ...(await real<object>()), HighlightColorModal: class { constructor(_a: unknown, _t: unknown, pick: (c: unknown) => void) { at.pick = pick; } open() { /* the test picks */ } } }));
vi.mock('../src/services/llmFacade', () => ({ pluginContext: () => ({}), summarizeText: async () => { at.wait(); return at.answer ? { success: true, content: at.answer, truncated: at.cut } : { success: false, error: 'busy' }; } }));
vi.mock('../src/services/privacyNotice', () => ({ ensurePrivacyConsent: async () => true, resetPrivacyNotice: () => undefined }));
vi.mock('../src/services/apiKeyHelpers', () => ({ checkMainProviderConfigured: async () => null, getYouTubeGeminiApiKey: async () => 'k', getAudioTranscriptionApiKey: async () => null }));
vi.mock('../src/services/webContentService', () => ({ openInBrowser: vi.fn(), fetchArticle: async (url: string) => at.fetchFails ? (at.wait(), { success: false, requiresPdfFallback: true }) : ({ success: true, content: { title: 'Page', url, content: at.page, textContent: at.page, links: [], fetchedAt: new Date(0) } }) }));
vi.mock('../src/services/youtubeService', async (real) => ({ ...(await real<object>()), transcribeYouTubeWithGemini: async () => { at.transcribed++; return { success: false }; }, summarizeYouTubeWithGemini: async () => { at.wait(); return at.answer ? { success: true, content: at.answer, videoInfo: { title: 'Video', channelName: 'C' } } : { success: false, error: 'busy' }; } }));
vi.mock('../src/ui/modals/ContentSizeModal', () => ({ ContentSizeModal: class { constructor(_a: unknown, _t: unknown, _l: unknown, _m: unknown, private readonly done: (c: string) => void) {} open() { this.done(at.size); } } }));
vi.mock('../src/ui/components/doneNotice', () => ({ doneNotice: (_t: string, undo: () => Promise<void>) => { at.undo = undo; } }));
vi.mock('../src/services/pdfTranslationService', () => ({ getPdfProviderConfig: async () => ({ provider: 'claude' }), pdfUsesMainService: () => true }));
vi.mock('../src/services/pdfService', () => ({ isPdfPageLimitError: () => false, PdfService: class { readVaultPdfBytes = async () => ({ ok: true, value: { fileName: 'a.pdf', filePath: 'a.pdf', bytes: new ArrayBuffer(4) } }); readOutsidePdfBytes = async (url: string) => ({ ok: true, value: { fileName: 'a.pdf', filePath: url, bytes: new ArrayBuffer(4) } }); toContent = (v: { fileName: string; filePath: string }) => ({ fileName: v.fileName, filePath: v.filePath, base64Data: '' }); } }));
vi.mock('../src/services/documentExtractionService', () => ({ DocumentExtractionService: class { extractText = async () => ({ success: true, text: 'Words.' }); } }));
vi.mock('../src/services/metadataPostOp', () => ({ markNoteProcessed: async (...a: unknown[]) => { at.marked.push(a); return true; } }));

import { Notice } from 'obsidian';
import { oneTab } from './helpers/oneTab';
import { holdNote } from '../src/services/noteEdit/applyNoteEdit';
import { openQuickPeekFullSummary } from '../src/commands/summarizeCommands';
import { en } from '../src/i18n/en';
import { clearMockNotices, mockNotices } from './mocks/obsidian';
import { registerHighlightCommands } from '../src/commands/highlightCommands';
import { editorContributions } from '../src/ui/contextMenu';
import { HIGHLIGHT_COLORS, NO_HIGHLIGHT } from '../src/ui/modals/HighlightColorModal';

const LINK = 'https://example.org/page';
const VIDEO = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const PDF_LINK = 'https://example.org/paper.pdf';
const ASKED = `# Asked\n\nMy own words.\n\n${LINK}\n\n${VIDEO}\n\n${PDF_LINK}\n`;
const OTHER = '# Other\n\nNothing to do with it.\n';

function desk() {
    const d = oneTab(ASKED, OTHER, async () => { at.wait(); return at.answer ? { success: true, content: at.answer } : { success: false, error: 'busy' }; });
    at.pdf = d.files.pdf;
    return d;
}

const nothing = { urls: [] as string[], youtube: [] as string[], pdfs: [] as unknown[], documents: [] as unknown[], audio: [], images: [] };
/** How often the note is marked as summarised is in the last place. */
const SOURCES: [string, object, number][] = [
    ['a web page', { sources: { ...nothing, urls: [LINK] } }, 0],
    ['a video', { sources: { ...nothing, youtube: [VIDEO] } }, 1],
    ['a PDF', { sources: { ...nothing, pdfs: [{ path: 'a.pdf', isVaultFile: true }] } }, 1],
    ['a document', { sources: { ...nothing, documents: [{ path: 'a.docx', isVaultFile: true }] } }, 0],
    ['the note itself', { summarizeNote: true, sources: nothing }, 0],
];

async function summarize(d: ReturnType<typeof desk>, what: object, before = () => { /* chosen at once */ }) {
    openQuickPeekFullSummary(d.plugin, holdNote(d.plugin.app, d.view), ASKED);
    before();
    at.choose!({ summarizeNote: false, personaId: 'p', ...what });
    // Every step here is a resolved promise; a few turns of the event loop finish them all
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => { Object.assign(at, { action: 'cursor', wait: () => undefined, answer: 'THE SUMMARY', pick: null, marked: [], shown: 0, page: 'Words.', cut: false, cancel: () => undefined, undo: null, fetchFails: false, transcribed: 0 }); vi.mocked(Notice as any).mockClear?.(); });

describe('the summary of one source', () => {
    it.each(SOURCES)('of %s goes into the note it was asked in, also when that tab shows another note by then', async (_n, what, marks) => {
        const d = desk();
        at.wait = d.turn;
        await summarize(d, what);
        expect(d.disk.get('other.md')).toBe(OTHER);
        expect(d.editor.getValue()).toBe(OTHER);
        expect(d.disk.get('asked.md')).toContain('THE SUMMARY');
        expect(d.disk.get('asked.md')).toContain('My own words.');
        expect(at.marked).toHaveLength(marks);
        // The note that is marked as summarised is that note too, and is not counted by the text of the other one
        for (const [, file, , options] of at.marked) {
            expect(file).toBe(d.files.asked);
            expect((options as { contentForWordCount?: string }).contentForWordCount).toBeUndefined();
        }
    });
    it('of a web page marks the note it was asked in, with the summary in its properties', async () => {
        const d = desk();
        d.plugin.settings.enableStructuredMetadata = true;
        at.answer = JSON.stringify({ summary_hook: 'In one line.', body_content: 'THE SUMMARY', suggested_tags: [], content_type: 'research' });
        at.wait = d.turn;
        await summarize(d, SOURCES[0][1]);
        expect(at.marked).toEqual([[d.plugin, d.files.asked, { summary: 'In one line.', source_url: LINK }, { contentForWordCount: undefined }]]);
        expect(d.disk.get('asked.md')).toContain('THE SUMMARY');
        expect(d.disk.get('other.md')).toBe(OTHER);
    });
    it.each([SOURCES[0], SOURCES[4]])('of %s says when the answer was cut off, and only then', async (_n, what) => {
        clearMockNotices();
        const said = (): boolean => mockNotices.includes(en.messages.summaryCutOff);
        await summarize(desk(), what);
        expect(said()).toBe(false);
        at.cut = true;
        await summarize(desk(), what);
        expect(said()).toBe(true);
    });
    it('of the note itself reads what is in the editor and not saved yet', async () => {
        const d = desk();
        d.disk.set('asked.md', '');
        await summarize(d, SOURCES[4][1]);
        expect(d.editor.getValue()).toContain('THE SUMMARY');
    });
    it('goes into the note it was asked in when another note is opened while the window is still open', async () => {
        const d = desk();
        await summarize(d, SOURCES[0][1], d.turn);
        expect(d.disk.get('other.md')).toBe(OTHER);
        expect(d.disk.get('asked.md')).toContain('THE SUMMARY');
    });
    it.each(SOURCES)('of %s keeps what was typed in the note meanwhile', async (_n, what) => {
        const d = desk();
        at.wait = () => d.type('\nTyped while waiting.\n');
        await summarize(d, what);
        expect(d.disk.get('asked.md')).toContain('THE SUMMARY');
        expect(d.disk.get('asked.md')).toContain('Typed while waiting.');
        expect(d.process).not.toHaveBeenCalled();
    });
    it.each([['a web page', SOURCES[0][1], LINK], ['a video', SOURCES[1][1], VIDEO], ['a long web page', SOURCES[0][1], LINK, 'A sentence about sowing. '.repeat(4000)], ['a PDF by its link', { sources: { ...nothing, urls: [PDF_LINK] } }, PDF_LINK]])('takes the link to %s out of the text only when the summary is in the note', async (_n, what, link, page = 'Words.') => {
        at.page = page;
        const body = (d: ReturnType<typeof desk>) => d.disk.get('asked.md')!.split('## References')[0];
        const done = desk();
        await summarize(done, what);
        expect(body(done)).not.toContain(link);
        const discarded = desk();
        at.action = 'discard';
        await summarize(discarded, what);
        expect(discarded.disk.get('asked.md')).toBe(ASKED);
        const failed = desk();
        Object.assign(at, { action: 'cursor', answer: '' });
        await summarize(failed, what);
        expect(failed.disk.get('asked.md')).toBe(ASKED);
    });
});

describe('Undo of a summary', () => {
    it.each(SOURCES)('of %s puts the note back as it was', async (_n, what) => {
        const d = desk();
        await summarize(d, what);
        await at.undo!();
        expect(d.disk.get('asked.md')).toBe(ASKED);
    });
    it('takes nothing away that was typed after the summary went in', async () => {
        const d = desk();
        await summarize(d, SOURCES[0][1]);
        d.type('\nTyped after.\n');
        await at.undo!();
        expect(d.disk.get('asked.md')).toContain('Typed after.');
        expect(d.disk.get('asked.md')).toContain('THE SUMMARY');
    });
    it('is not offered when nothing went in', async () => {
        const d = desk();
        at.action = 'discard';
        await summarize(d, SOURCES[0][1]);
        expect(at.undo).toBeNull();
    });
});

describe('after Cancel', () => {
    beforeEach(() => clearMockNotices());
    /** What had been said by the time Cancel was pressed; only what comes after it counts. */
    let said = 0;
    const press = () => { said = mockNotices.length; at.cancel(); };
    const after = () => mockNotices.slice(said);
    /** Cancel is pressed while the AI works: the call then comes back as failed. */
    const cancelMeanwhile = () => { at.wait = press; at.answer = ''; };

    it.each([...SOURCES, ['a web page with properties', SOURCES[0][1], 0] as const])('%s: nothing is said, written or marked', async (name, what) => {
        const d = desk();
        d.plugin.settings.enableStructuredMetadata = name.endsWith('properties');
        cancelMeanwhile();
        await summarize(d, what);
        // A sent PDF may still be charged: that one thing is said, and only for a PDF
        expect(after()).toEqual(name === 'a PDF' ? [en.messages.pdfCancelled] : []);
        expect(d.disk.get('asked.md')).toBe(ASKED);
        expect(at.marked).toEqual([]);
    });
    it('a video is not sent a second time for its transcript', async () => {
        const d = desk();
        d.plugin.settings.saveTranscripts = 'all';
        at.wait = press;
        await summarize(d, SOURCES[1][1]);
        expect(at.transcribed).toBe(0);
        expect(after()).toEqual([]);
    });
    it('a page that cannot be read opens no browser', async () => {
        const d = desk();
        const { openInBrowser } = await import('../src/services/webContentService');
        vi.mocked(openInBrowser).mockClear();
        at.fetchFails = true;
        cancelMeanwhile();
        await summarize(d, SOURCES[0][1]);
        expect(openInBrowser).not.toHaveBeenCalled();
        expect(after()).toEqual([]);
    });
    it('a text that was cut to fit is not spoken of', async () => {
        const d = desk();
        d.type('A sentence about sowing. '.repeat(100_000));
        cancelMeanwhile();
        await summarize(d, SOURCES[4][1]);
        expect(after()).not.toContain(en.messages.contentTruncated);
    });
});

describe('a summary that could not be written', () => {
    const write = vi.fn<(t: string) => Promise<void>>();
    const gone = (d: ReturnType<typeof desk>) => { d.plugin.app.vault.getAbstractFileByPath = () => null; };
    beforeEach(() => { write.mockReset().mockResolvedValue(undefined); vi.stubGlobal('navigator', { clipboard: { writeText: write } }); });
    afterEach(() => vi.unstubAllGlobals());
    it('is on the clipboard, and the link stays in the note', async () => {
        const d = desk();
        at.wait = () => gone(d);
        await summarize(d, SOURCES[0][1]);
        expect(write.mock.calls).toEqual([[expect.stringContaining('THE SUMMARY')]]);
        expect(d.disk.get('asked.md')).toBe(ASKED);
    });
    it('stays in its window when it cannot be copied either', async () => {
        const d = desk();
        at.wait = () => gone(d);
        write.mockRejectedValueOnce(new Error('denied'));
        await summarize(d, SOURCES[0][1]);
        expect(at.shown).toBe(2);
        expect(write).toHaveBeenCalledTimes(2);
    });
});

describe('the highlight colour window', () => {
    const open: [string, (d: ReturnType<typeof desk>) => void][] = [
        ['from Ctrl+P', (d) => { registerHighlightCommands(d.plugin); d.commands.get('highlight-selection').editorCallback(d.editor, d.view); }],
        ['from the right-click', (d) => { void editorContributions(d.plugin, d.editor, d.files.asked as any).find((c) => c.id === 'highlight-selection')!.run(); }],
    ];
    const pink = HIGHLIGHT_COLORS.find((c) => c.id === 'pink')!;
    it.each(open)('%s colours the selected text, and takes the colour away', (_n, start) => {
        const d = desk();
        d.select('own');
        start(d);
        at.pick!(pink);
        expect(d.editor.getValue()).toContain('My <mark class="ao-highlight ao-highlight-pink">own</mark> words.');
        d.select('<mark class="ao-highlight ao-highlight-pink">own</mark>');
        start(d);
        at.pick!(NO_HIGHLIGHT);
        expect(d.editor.getValue()).toBe(ASKED);
    });
    it.each(open)('%s writes nothing when the tab shows another note by then', (_n, start) => {
        const d = desk();
        d.select('own');
        start(d);
        d.turn();
        at.pick!(pink);
        expect([d.disk.get('asked.md'), d.disk.get('other.md')]).toEqual([ASKED, OTHER]);
    });
    it.each(open)('%s writes nothing when other text, or the same words in another note, are selected by then', (_n, start) => {
        const d = desk();
        d.select('own');
        start(d);
        d.select('words');
        at.pick!(pink);
        expect(d.editor.getValue()).toBe(ASKED);
        const e = desk();
        // The same words at the same place: only the note tells them apart
        const twin = '# Other\n\nMy own list.\n';
        expect(twin.indexOf('own')).toBe(ASKED.indexOf('own'));
        e.disk.set('other.md', twin);
        e.select('own');
        start(e);
        e.turn();
        e.select('own');
        at.pick!(pink);
        expect(e.disk.get('other.md')).toBe(twin);
    });
    it.each(open)('%s writes nothing when the same word at another place of the note is selected by then', (_n, start) => {
        const d = desk();
        d.type('And own once more.\n');
        const before = d.editor.getValue();
        d.select('own');
        start(d);
        d.select('own', before.lastIndexOf('own'));
        at.pick!(pink);
        expect(d.editor.getValue()).toBe(before);
    });
});
