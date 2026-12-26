// @vitest-environment happy-dom
/**
 * Picture search starts only on Start: no page picture may leave for a company the person has not said yes to,
 * a key entered in the panel is the choice for Cohere unless an Azure name is set, and kept-out folders are not read.
 */
import { describe, it, expect } from 'vitest';
import { EmbeddingCooldown } from '../src/services/embeddings/embeddingCooldown';
import { createVisualEmbedBackend, createVisualEmbedderProvider } from '../src/services/visualEmbedding/visualEmbedBackend';
import { chooseCohereForNewKey, visualWorkload } from '../src/services/visualEmbedding/visualStart';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { createTFile } from './mocks/obsidian';

function pluginWith(settings: Record<string, unknown>, notes: Record<string, string[]> = {}) {
    const files = new Map(Object.entries(notes).flatMap(([note, pdfs]) => [note, ...pdfs]).map((p) => [p, createTFile(p)]));
    return {
        settings: { ...structuredClone(DEFAULT_SETTINGS), cloudServiceType: 'claude', ...settings },
        secretStorageService: { isAvailable: () => true, getSecret: async () => 'key-of-the-test', resolveApiKey: async () => 'key-of-the-test', getProviderKey: async () => null },
        saveSettings: async () => {},
        app: {
            vault: {
                getMarkdownFiles: () => Object.keys(notes).map((p) => files.get(p)),
                getAbstractFileByPath: (p: string) => files.get(p) ?? null,
            },
            metadataCache: {
                getFileCache: (f: { path: string }) => ({ embeds: (notes[f.path] ?? []).map((link) => ({ link })) }),
                getFirstLinkpathDest: (link: string) => files.get(link) ?? null,
            },
        },
    } as never as Parameters<typeof visualWorkload>[0];
}

describe('nothing is sent before Start', () => {
    it('has no embedder without a yes, and none when the yes was for another company', async () => {
        for (const visualSearchConsent of ['', 'azure']) {
            const provider = createVisualEmbedderProvider(pluginWith({ visualSearchConsent }));
            expect(await provider.getEmbedder()).toBeNull();
        }
    });

    it('has one after a yes for this company', async () => {
        const provider = createVisualEmbedderProvider(pluginWith({ visualSearchConsent: 'cohere' }));
        expect((await provider.getEmbedder())?.backend).toBe('cohere-native');
    });
});

describe('a page that is waiting', () => {
    const task = { hostNotePath: 'a.md', pdfPath: 'a.pdf', pageNumber: 1, contentHash: 'h' };
    const run = async (mayRead: () => boolean) => {
        let sent = 0;
        const app = { vault: { getAbstractFileByPath: () => createTFile('a.pdf') } } as never;
        const pool = { lease: async () => ({ ok: true, value: { release: () => {}, handle: { renderPageImage: async () => ({ ok: true, value: 'data:x' }) } } }) } as never;
        const provider = { getEmbedder: async () => ({ embedImages: async () => { sent++; return { ok: true, value: { vectors: [[1]] } }; } }), dispose: () => {} } as never;
        const backend = createVisualEmbedBackend({ app, pool, provider, visualCooldown: new EmbeddingCooldown(), mayRead });
        await backend.embedBatch([task]);
        return sent;
    };

    it('is not sent when it was stopped while the page was drawn', async () => {
        let asked = 0;
        expect(await run(() => ++asked === 1)).toBe(0);
        expect(await run(() => true)).toBe(1);
    });
});

describe('a page that cannot be drawn', () => {
    it('does not fail the other pages of its PDF', async () => {
        const app = { vault: { getAbstractFileByPath: () => createTFile('a.pdf') } } as never;
        const pool = { lease: async () => ({ ok: true, value: { release: () => {}, handle: { renderPageImage: async () => ({ ok: false, error: 'bad page' }) } } }) } as never;
        const provider = { getEmbedder: async () => null, dispose: () => {} } as never;
        const backend = createVisualEmbedBackend({ app, pool, provider, visualCooldown: new EmbeddingCooldown() });
        const made = await backend.embedBatch([{ hostNotePath: 'a.md', pdfPath: 'a.pdf', pageNumber: 1, contentHash: 'h' }]);
        expect(made).toEqual({ success: true, embeddings: [[]] });
    });
});

describe('a key entered in the panel', () => {
    const azure = { cloudServiceType: 'azure-openai' };

    it('is the choice for Cohere when no Azure name is set', async () => {
        const plugin = pluginWith(azure);
        await chooseCohereForNewKey(plugin);
        expect(plugin.settings.azureCapabilities['visual-embeddings']?.mode).toBe('byo');
    });

    it('leaves Azure the choice when its name is set', async () => {
        const plugin = pluginWith({ ...azure, azureCapabilities: { 'visual-embeddings': { mode: 'azure', deployment: 'pictures' } } });
        await chooseCohereForNewKey(plugin);
        expect(plugin.settings.azureCapabilities['visual-embeddings']?.mode).toBe('azure');
    });
});

describe('what would be read', () => {
    it('counts the PDFs and the most pages, and names the folder that leaves some out', () => {
        const plugin = pluginWith({ excludedFolders: ['Private'], maxVisualPagesPerAttachment: 3 }, {
            'Work/a.md': ['Work/one.pdf', 'Private/two.pdf'],
            'Private/b.md': ['Work/three.pdf'],
        });
        expect(visualWorkload(plugin)).toEqual({ pdfs: 1, pages: 3, keptOut: 2, folders: ['Private'] });
    });
});
