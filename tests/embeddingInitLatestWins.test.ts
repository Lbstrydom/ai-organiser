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
        const first = (plugin as never as { initializeEmbeddingService(): Promise<boolean> }).initializeEmbeddingService();
        await tick();
        const second = (plugin as never as { initializeEmbeddingService(): Promise<boolean> }).initializeEmbeddingService();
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
        const run = (plugin as never as { initializeEmbeddingService(): Promise<boolean> }).initializeEmbeddingService();
        await tick();
        plugin.settings = { ...plugin.settings, featureFlags: { 'semantic-search': false } };
        created[0].release();
        await run;
        expect(plugin.embeddingService).toBeNull();
        expect(created[0].service.dispose).toHaveBeenCalled();
    });

    it('a model chosen while the service is built abandons it: nothing published, nothing remembered as applied', async () => {
        const plugin = make();
        const inner = plugin as never as { initializeEmbeddingService(): Promise<boolean>; lastEmbeddingConfig: { model: string } };
        inner.lastEmbeddingConfig = { model: 'before' };
        plugin.settings.embeddingModel = 'model-a';
        const run = inner.initializeEmbeddingService();
        await tick();
        plugin.settings.embeddingModel = 'model-b';
        created[0].release();
        expect(await run).toBe(true);
        expect(plugin.embeddingService).toBeNull();
        expect(created[0].service.dispose).toHaveBeenCalled();
        expect(inner.lastEmbeddingConfig.model).toBe('before');
    });

    it('a provider switched during the key lookup builds no service with the old key', async () => {
        const plugin = make();
        let giveKey: (k: string) => void = () => undefined;
        (plugin as never as { resolveEmbeddingApiKey: () => Promise<string> }).resolveEmbeddingApiKey = () => new Promise((r) => { giveKey = r; });
        plugin.settings.embeddingProvider = 'openai';
        const run = (plugin as never as { initializeEmbeddingService(): Promise<boolean> }).initializeEmbeddingService();
        await tick();
        plugin.settings.embeddingProvider = 'gemini';
        giveKey('old-openai-key');
        expect(await run).toBe(true);
        expect(created).toHaveLength(0);
        expect(plugin.embeddingService).toBeNull();
    });

    it('a null service is a failure: not recorded, retried by the next unchanged save, and reported by the apply step', async () => {
        const plugin = make();
        const { createEmbeddingServiceFromSettings } = await import('../src/services/embeddings');
        const inner = plugin as never as {
            initializeEmbeddingService(): Promise<boolean>;
            applyEmbeddingSettings(changed: boolean): Promise<void>;
            lastEmbeddingConfig: { model: string };
            embeddingRetryPending: boolean;
        };
        inner.lastEmbeddingConfig = { model: 'before' };
        vi.mocked(createEmbeddingServiceFromSettings).mockResolvedValueOnce({ service: null, unavailableReason: 'local-onnx-load-failed' } as never);
        expect(await inner.initializeEmbeddingService()).toBe(false);
        expect(inner.lastEmbeddingConfig.model).toBe('before');
        expect(inner.embeddingRetryPending).toBe(true);

        vi.mocked(createEmbeddingServiceFromSettings).mockResolvedValueOnce({ service: null, unavailableReason: 'creation-failed' } as never);
        const { createApplyRunner } = await import('../src/core/settingsApply');
        const runner = createApplyRunner();
        await runner.part('search index', () => inner.applyEmbeddingSettings(true));
        expect(runner.outcome().failed).toEqual(['search index']);

        // a later build that works clears the retry
        const ok = inner.initializeEmbeddingService();
        await tick();
        created[created.length - 1].release();
        expect(await ok).toBe(true);
        expect(inner.embeddingRetryPending).toBe(false);
    });

    it('a call that a newer one overtook is not remembered as applied', async () => {
        const plugin = make();
        const inner = plugin as never as { initializeEmbeddingService(): Promise<boolean>; lastEmbeddingConfig: { model: string } };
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

    it.each(['local-onnx-not-consented', 'credentials-missing'])('a deliberate no-service state (%s) is nothing to build: no retry, no failure, recorded', async (reason) => {
        const plugin = make();
        const { createEmbeddingServiceFromSettings } = await import('../src/services/embeddings');
        const inner = plugin as never as {
            applyEmbeddingSettings(changed: boolean): Promise<void>;
            lastEmbeddingConfig: { model: string };
            embeddingRetryPending: boolean;
            embeddingCredential: string | null;
        };
        inner.lastEmbeddingConfig = { model: 'before' };
        plugin.settings.embeddingModel = 'model-a';
        vi.mocked(createEmbeddingServiceFromSettings).mockResolvedValueOnce({ service: null, unavailableReason: reason } as never);
        const { createApplyRunner } = await import('../src/core/settingsApply');
        const runner = createApplyRunner();
        await runner.part('search index', () => inner.applyEmbeddingSettings(true));
        expect(runner.outcome().failed).toEqual([]);
        expect(inner.embeddingRetryPending).toBe(false);
        expect(inner.lastEmbeddingConfig.model).toBe('model-a');
        expect(inner.embeddingCredential).not.toBeNull();
    });

    it('the snapshot copies providerSettings and featureFlags, so a later edit to them is not seen', async () => {
        const plugin = make();
        plugin.settings.providerSettings = { openai: { apiKey: 'a' } } as never;
        const { createEmbeddingServiceFromSettings } = await import('../src/services/embeddings');
        const run = (plugin as never as { initializeEmbeddingService(): Promise<boolean> }).initializeEmbeddingService();
        await tick();
        const seen = vi.mocked(createEmbeddingServiceFromSettings).mock.calls.at(-1)?.[0];
        expect(seen?.providerSettings).not.toBe(plugin.settings.providerSettings);
        expect(seen?.featureFlags).not.toBe(plugin.settings.featureFlags);
        created[created.length - 1].release();
        await run;
    });

    it('a pending retry rebuilds the service only: the persisted index is never cleared', async () => {
        const plugin = make();
        const update = vi.fn(async (_service: unknown, _clear: boolean) => undefined);
        const inner = plugin as never as { vectorStoreService: unknown; embeddingRetryPending: boolean; applyEmbeddingSettings(c: boolean): Promise<void> };
        inner.vectorStoreService = { updateEmbeddingService: update, rebuildVault: vi.fn() };
        inner.embeddingRetryPending = true;
        const run = inner.applyEmbeddingSettings(false);
        await tick();
        created[0].release();
        await run;
        expect(update).toHaveBeenCalledTimes(1);
        expect(update.mock.calls[0][1]).toBe(false);
        expect((inner.vectorStoreService as { rebuildVault: ReturnType<typeof vi.fn> }).rebuildVault).not.toHaveBeenCalled();
    });

    it('a failed automatic rebuild is logged and does not escape as a rejection', async () => {
        const { logger } = await import('../src/utils/logger');
        const err = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
        const plugin = make();
        plugin.settings.autoIndexNewNotes = true;
        const inner = plugin as never as { vectorStoreService: unknown; applyEmbeddingSettings(c: boolean): Promise<void> };
        inner.vectorStoreService = { updateEmbeddingService: vi.fn(async () => undefined), rebuildVault: vi.fn(async () => { throw new Error('boom'); }) };
        const run = inner.applyEmbeddingSettings(true);
        await tick();
        created[0].release();
        await run;
        await tick();
        expect(err).toHaveBeenCalledWith('Core', 'Automatic index rebuild failed', expect.any(Error));
        err.mockRestore();
    });
});
