/** Somebody with these settings and keys: the real plugin class and key store, nothing loaded. The test file mocks `obsidian` with `./mocks/obsidian`. */
import { App } from 'obsidian';
import AIOrganiserPlugin from '../../src/main';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../../src/core/settings';
import { PLUGIN_SECRET_IDS as OWN, PROVIDER_TO_SECRET_ID } from '../../src/core/secretIds';
import { en } from '../../src/i18n/en';
import type { AdapterType } from '../../src/services/adapters';
import { SecretStorageService } from '../../src/services/secretStorageService';
import { MockSecretStorage } from '../mocks/mockSecretStorage';

export type Settings = Partial<AIOrganiserSettings>;
export interface Person { settings?: Settings; secrets?: Record<string, string>; storage?: boolean }

export const keyOf = (company: AdapterType): Record<string, string> => ({ [PROVIDER_TO_SECRET_ID[company] as string]: `KEY-${company}` });
export const own = (...ids: string[]): Record<string, string> => Object.fromEntries(ids.map((id) => [id, `KEY-${id}`]));

export function person({ settings = {}, secrets = {}, storage = true }: Person): AIOrganiserPlugin {
    const app = new App();
    const store = new MockSecretStorage();
    for (const [id, value] of Object.entries(secrets)) void store.setSecret(id, value);
    if (storage) (app as unknown as { secretStorage: unknown }).secretStorage = store;

    const plugin = new AIOrganiserPlugin(app as never, { id: 't', version: '1.0.0', name: 'T', author: 'T', minAppVersion: '0.0.0', description: 'T' });
    plugin.settings = { ...structuredClone(DEFAULT_SETTINGS), featureFlags: { 'semantic-search': true }, ...settings };
    plugin.t = en;
    (plugin.app.vault as unknown as { read: unknown }).read = () => Promise.resolve('Words to read aloud.');
    plugin.secretStorageService = new SecretStorageService(app as never, plugin as never);
    return plugin;
}

/** Company Azure on one resource, with its keys, and its speech service. */
export const AZURE: Settings = {
    cloudServiceType: 'azure-claude', cloudModel: 'claude-x', azureAIEndpoint: 'https://a.services.ai.azure.com', azureOpenAIEndpoint: 'https://a.openai.azure.com',
};
export const AZURE_KEYS = own(OWN.AZURE_AI_FOUNDRY, OWN.AZURE_OPENAI);
export const SPEECH: Settings = { azureSpeechRegion: 'swedencentral', azureSpeechVoice: 'en-US-AvaNeural', azureSpeechEndpoint: 'https://a.cognitiveservices.azure.com' };

/** Start the main AI service as the plugin does, and keep what is heard in a plain object. */
export async function started(who: Person): Promise<AIOrganiserPlugin> {
    const plugin = person(who);
    const kept = new Map<string, unknown>();
    Object.assign(plugin.app, { loadLocalStorage: (key: string) => kept.get(key) ?? null, saveLocalStorage: (key: string, value: unknown) => { kept.set(key, structuredClone(value)); } });
    plugin.saveSettings = async () => undefined;
    await (plugin as unknown as { initializeLLMService(): Promise<void> }).initializeLLMService();
    return plugin;
}
