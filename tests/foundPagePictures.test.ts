// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import { VaultModeHandler } from '../src/ui/chat/VaultModeHandler';
import { RAGService } from '../src/services/ragService';
import * as searchState from '../src/services/embeddings/embeddingUnavailable';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';

const page = {
    kind: 'attachment-page' as const, filePath: 'Notes/a.md', page: 3, chunkIndex: 3, text: 'page words', score: 0.9,
    sourceAttachment: { name: 'slides.pdf', path: 'Files/slides.pdf', contentHash: 'h' },
    renderRef: { pdfPath: 'Files/slides.pdf', page: 3 },
};

function setup(over: Record<string, unknown> = {}, capability = 'image') {
    vi.spyOn(searchState, 'searchProblem').mockReturnValue(null);
    // No note text matched: the page alone answers.
    vi.spyOn(RAGService.prototype, 'retrieveContext').mockResolvedValue({ chunks: [], formattedContext: 'CONTEXT page words', sources: ['Notes/a.md'], totalChunks: 0, items: [page] });
    const rendered: number[] = [];
    const plugin = {
        settings: { ...structuredClone(DEFAULT_SETTINGS), serviceType: 'cloud', ...over },
        app: { vault: { getAbstractFileByPath: () => Object.assign(new TFile(), { path: 'Files/slides.pdf' }) } },
        llmService: { sendMultimodal: vi.fn(), getMultimodalCapability: () => capability },
        visualPool: { lease: async () => ({ ok: true, value: { release: () => {}, handle: { renderPageImage: async (n: number) => { rendered.push(n); return { ok: true, value: 'data:image/jpeg;base64,AAAA' }; } } } }) },
    };
    const ctx = {
        app: plugin.app, fullPlugin: plugin, options: {},
        plugin: { t: en, settings: plugin.settings, embeddingService: {}, llmService: plugin.llmService, vectorStore: { getMetadata: async () => ({ totalDocuments: 1 }) } },
    };
    const handler = new VaultModeHandler();
    return { rendered, ask: () => handler.buildPrompt('which branches?', '', ctx as never) };
}
afterEach(() => vi.restoreAllMocks());

describe('the page an answer found, as a picture', () => {
    it('goes with the question when the person said yes', async () => {
        const { ask } = setup({ allowVisualSynthesisImages: true });
        const result = await ask();
        expect(result.prompt).toContain('CONTEXT page words');
        expect(result.pictures).toEqual([
            { type: 'text', text: '[Image: slides.pdf, page 3 (in note Notes/a.md)]' },
            { type: 'image', data: 'AAAA', mediaType: 'image/jpeg' },
        ]);
        expect(result.systemNotice).toBeUndefined();
    });

    it('is not drawn without the yes, and the person is told once', async () => {
        const { ask, rendered } = setup();
        const first = await ask();
        expect(first.pictures).toBeUndefined();
        expect(first.systemNotice).toBe(en.modals.unifiedChat.pageSentAsText);
        expect((await ask()).systemNotice).toBeUndefined();
        expect(rendered).toEqual([]);
    });

    it.each([
        ['an AI that cannot read pictures', {}, 'text-only'],
        ['a local AI', { serviceType: 'local' }, 'image'],
        ['a PDF in a folder kept out of search', { excludedFolders: ['Files'] }, 'image'],
    ])('stays text for %s', async (_name, over, capability) => {
        const { ask, rendered } = setup({ allowVisualSynthesisImages: true, ...over }, capability);
        const result = await ask();
        expect(result.pictures).toBeUndefined();
        expect(rendered).toEqual([]);
    });
});

describe('a page from a folder kept out after it was read', () => {
    it('sends neither its words nor its place', async () => {
        const hit = { hostNotePath: 'Notes/a.md', pdfPath: 'Files/slides.pdf', page: 3, score: 0.9, pageText: 'secret words', sourceAttachment: page.sourceAttachment, renderRef: page.renderRef };
        const store = { searchByContent: async () => [] };
        const visual = { search: async () => ({ ok: true, value: [hit] }) };
        const settings = { ...structuredClone(DEFAULT_SETTINGS), excludedFolders: ['Files'] };
        const context = await new RAGService(store as never, settings, {} as never, visual as never).retrieveContext('which?');
        expect(context.formattedContext).not.toContain('secret words');
        expect(context.items ?? []).toEqual([]);
        expect(context.sources).toEqual([]);
    });
});
