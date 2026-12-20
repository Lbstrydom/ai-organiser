vi.mock('obsidian', async () => await import('./mocks/obsidian'));
const created: Array<{ service: { dispose: ReturnType<typeof vi.fn> }; release: () => void }> = [];
vi.mock('../src/services/embeddings', () => ({
    createEmbeddingServiceFromSettings: vi.fn(() => new Promise((resolve) => {
        const service = { dispose: vi.fn(async () => undefined) };
        created.push({ service, release: () => resolve({ service, unavailableReason: 'none' }) });
    })),
}));
vi.mock('../src/services/vector/voyVectorStore', () => ({ VoyVectorStore: class {} }));

import AIOrganiserPlugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { App } from 'obsidian';

const make = (): AIOrganiserPlugin => {
    const plugin = new AIOrganiserPlugin(new App() as never, { id: 't', version: '1.0.0', name: 'T', author: 'T', minAppVersion: '0.0.0', description: 'T' });
    plugin.settings = { ...DEFAULT_SETTINGS, enableSemanticSearch: true, featureFlags: { 'semantic-search': true } };
    vi.spyOn(plugin as unknown as { resolveEmbeddingApiKey(): Promise<string> }, 'resolveEmbeddingApiKey').mockResolvedValue('k');
    return plugin;
};
const tick = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('initializeEmbeddingService: the latest call wins', () => {
    beforeEach(() => { created.length = 0; });

    it('an older call that finishes last does not replace the newer service', async () => {
        const plugin = make();
        const first = (plugin as never as { initializeEmbeddingService(): Promise<void> }).initializeEmbeddingService();
        await tick();
        const second = (plugin as never as { initializeEmbeddingService(): Promise<void> }).initializeEmbeddingService();
        await tick();
        expect(created).toHaveLength(2);
        created[1].release();
        await second;
        created[0].release();
        await first;
        expect(plugin.embeddingService).toBe(created[1].service);
        expect(created[0].service.dispose).toHaveBeenCalled();
    });

    it('a call that finishes after the feature was turned off publishes nothing', async () => {
        const plugin = make();
        const run = (plugin as never as { initializeEmbeddingService(): Promise<void> }).initializeEmbeddingService();
        await tick();
        plugin.settings = { ...plugin.settings, featureFlags: { 'semantic-search': false } };
        created[0].release();
        await run;
        expect(plugin.embeddingService).toBeNull();
        expect(created[0].service.dispose).toHaveBeenCalled();
    });

    it('remembers what the service was built for, not what was chosen while it was built', async () => {
        const plugin = make();
        const inner = plugin as never as { initializeEmbeddingService(): Promise<void>; lastEmbeddingConfig: { model: string } };
        plugin.settings.embeddingModel = 'model-a';
        const run = inner.initializeEmbeddingService();
        await tick();
        plugin.settings.embeddingModel = 'model-b';
        created[0].release();
        await run;
        expect(inner.lastEmbeddingConfig.model).toBe('model-a');
    });

    it('a call that a newer one overtook is not remembered as applied', async () => {
        const plugin = make();
        const inner = plugin as never as { initializeEmbeddingService(): Promise<void>; lastEmbeddingConfig: { model: string } };
        inner.lastEmbeddingConfig = { model: 'before' };
        plugin.settings.embeddingModel = 'model-a';
        const first = inner.initializeEmbeddingService();
        await tick();
        void inner.initializeEmbeddingService();
        await tick();
        created[0].release();
        await first;
        expect(inner.lastEmbeddingConfig.model).toBe('before');
    });
});
