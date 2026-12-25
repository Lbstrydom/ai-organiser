/**
 * SecretStorage Service
 *
 * Manages secure storage of API keys using Obsidian's SecretStorage API (v1.11+).
 * Provides cross-plugin key sharing, inheritance chain resolution, and backward compatibility.
 */

import type { App } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import type { AdapterType } from './adapters';
// AIOrganiserSettings type available via plugin
import {
    STANDARD_SECRET_IDS,
    PLUGIN_SECRET_IDS,
    PROVIDER_TO_SECRET_ID,
    type KeyResolutionOptions,
    type MigrationResult,
    type MigrationEntry,
} from '../core/secretIds';
import { isAzureMode } from './azure/endpointResolver';
import { labelSearchKey } from './apiKeyHelpers';
import { logger } from '../utils/logger';

/**
 * SecretStorage service interface
 */
export interface ISecretStorageService {
    /** Check if SecretStorage is available */
    isAvailable(): boolean;

    /** Get a secret by ID */
    getSecret(id: string): Promise<string | null>;

    /** Set a secret by ID */
    setSecret(id: string, value: string): Promise<void>;

    /** Remove a secret by ID */
    removeSecret(id: string): Promise<void>;

    /** Get provider-specific API key */
    getProviderKey(provider: AdapterType): Promise<string | null>;

    /** Set provider-specific API key */
    setProviderKey(provider: AdapterType, value: string): Promise<void>;

    /** Resolve API key via inheritance chain */
    resolveApiKey(options: KeyResolutionOptions): Promise<string | null>;

    /** Migrate from plain-text settings */
    migrateFromPlainText(): Promise<MigrationResult>;
}

/**
 * SecretStorage service implementation
 */
export class SecretStorageService implements ISecretStorageService {
    private app: App;
    private plugin: AIOrganiserPlugin;

    constructor(app: App, plugin: AIOrganiserPlugin) {
        this.app = app;
        this.plugin = plugin;
    }

    /**
     * Check if SecretStorage API is available (Obsidian 1.11+)
     */
    isAvailable(): boolean {
        return 'secretStorage' in this.app;
    }

    /**
     * Get a secret by ID from SecretStorage
     */
    getSecret(id: string): Promise<string | null> {
        if (!this.isAvailable()) {
            return Promise.resolve(null);
        }

        // Obsidian SecretStorage API is synchronous; Promise.resolve handles both
        // sync and Promise returns (for test mocks using async signatures).
        return Promise.resolve()
            .then(() => this.app.secretStorage.getSecret(id) as unknown as string | null)
            .then(v => v || null)
            .catch(error => {
                logger.error('Core', `SecretStorage: Failed to get secret ${id}:`, error);
                return null;
            });
    }

    /**
     * Set a secret by ID in SecretStorage
     */
    setSecret(id: string, value: string): Promise<void> {
        if (!this.isAvailable()) {
            return Promise.reject(new Error('SecretStorage not available'));
        }

        return Promise.resolve()
            .then(() => this.app.secretStorage.setSecret(id, value) as unknown as void)
            .then(() => this.plugin.aiRetest?.changed(value))
            .catch(error => {
                logger.error('Core', `SecretStorage: Failed to set secret ${id}:`, error);
                throw error instanceof Error ? error : new Error(String(error));
            });
    }

    /**
     * Remove a secret by ID from SecretStorage
     */
    removeSecret(id: string): Promise<void> {
        if (!this.isAvailable()) {
            return Promise.resolve();
        }

        // SecretStorage has no delete method - set to empty string to clear
        return Promise.resolve()
            .then(() => this.app.secretStorage.setSecret(id, '') as unknown as void)
            .catch(error => {
                logger.error('Core', `SecretStorage: Failed to remove secret ${id}:`, error);
            });
    }

    /**
     * Get provider-specific API key using standardized ID
     */
    async getProviderKey(provider: AdapterType): Promise<string | null> {
        const secretId = PROVIDER_TO_SECRET_ID[provider];
        if (!secretId) {
            logger.warn('Core', `SecretStorage: No secret ID mapped for provider ${provider}`);
            return null;
        }

        return await this.getSecret(secretId);
    }

    /**
     * Set provider-specific API key using standardized ID
     */
    async setProviderKey(provider: AdapterType, value: string): Promise<void> {
        const secretId = PROVIDER_TO_SECRET_ID[provider];
        if (!secretId) {
            throw new Error(`No secret ID mapped for provider ${provider}`);
        }

        await this.setSecret(secretId, value);
    }

    /**
     * Resolve API key via inheritance chain
     *
     * Resolution order:
     * 1. Primary plugin-specific secret (e.g., PLUGIN_SECRET_IDS.EMBEDDING)
     * 2. Provider-specific secret (e.g., STANDARD_SECRET_IDS.OPENAI)
     * 3. Main cloud provider secret (from settings.cloudServiceType)
     * 4. Plain-text fallback (backward compatibility)
     *
     * The main key (steps 3 and 4) is used only when `useMainKeyFallback` allows it AND the main provider is the one
     * asked for: a key of one company is never returned for another.
     */
    async resolveApiKey(options: KeyResolutionOptions): Promise<string | null> {
        const {
            primaryId,
            providerFallback,
            useMainKeyFallback = true,
            plainTextFallback,
        } = options;

        const mainProvider = this.plugin.settings.cloudServiceType;
        const mainKeyAllowed = useMainKeyFallback && (!providerFallback || providerFallback === mainProvider);

        // 1. Check primary plugin-specific secret
        if (primaryId) {
            const key = await this.getSecret(primaryId);
            if (key) return key;
        }

        // 2. Check provider-specific secret
        if (providerFallback) {
            const key = await this.getProviderKey(providerFallback);
            if (key) return key;
        }

        // 3. Check main cloud provider secret
        if (mainKeyAllowed) {
            const key = await this.getProviderKey(mainProvider);
            if (key) return key;
        }

        // 4. Fallback to plain-text settings (backward compatibility)
        if (plainTextFallback) {
            if (plainTextFallback.primaryKey) return plainTextFallback.primaryKey;
            if (plainTextFallback.providerKey) return plainTextFallback.providerKey;
            // With Azure as the main AI the main key field is not shown: a key in there is a personal one.
            if (mainKeyAllowed && !isAzureMode(this.plugin.settings) && plainTextFallback.mainCloudKey) return plainTextFallback.mainCloudKey;
        }

        return null;
    }

    /**
     * Migrate API keys from plain-text settings to SecretStorage
     *
     * This is user-initiated (not automatic) to avoid surprising users.
     * Shows confirmation modal with multi-device warning.
     */
    async migrateFromPlainText(): Promise<MigrationResult> {
        if (!this.isAvailable()) {
            return {
                migrated: false,
                reason: 'SecretStorage not available',
            };
        }

        const entries: MigrationEntry[] = [];
        const settings = this.plugin.settings;

        try {
            // Migrate embedding API key. First: a copy of another key is recognised only while that key is still in the settings.
            if (settings.embeddingApiKey) {
                try {
                    await this.setSecret(PLUGIN_SECRET_IDS.EMBEDDING, settings.embeddingApiKey);
                    // Before the key leaves the settings: without its company it could go to the next one chosen.
                    await labelSearchKey(this.plugin);
                    settings.embeddingApiKey = '';
                    entries.push({
                        field: 'embeddingApiKey',
                        secretId: PLUGIN_SECRET_IDS.EMBEDDING,
                        success: true,
                    });
                } catch {
                    entries.push({
                        field: 'embeddingApiKey',
                        secretId: PLUGIN_SECRET_IDS.EMBEDDING,
                        success: false,
                    });
                }
            }

            // Migrate main cloud API key. Not with Azure as the main AI: a key left in this field is not an Azure key.
            if (settings.cloudApiKey && !isAzureMode(settings)) {
                const provider = settings.cloudServiceType;
                const secretId = PROVIDER_TO_SECRET_ID[provider];
                if (secretId) {
                    try {
                        await this.setSecret(secretId, settings.cloudApiKey);
                        settings.cloudApiKey = '';
                        entries.push({
                            field: 'cloudApiKey',
                            secretId,
                            success: true,
                        });
                    } catch {
                        entries.push({
                            field: 'cloudApiKey',
                            secretId,
                            success: false,
                        });
                    }
                }
            }

            // Migrate provider-specific keys
            if (settings.providerSettings) {
                for (const [provider, config] of Object.entries(settings.providerSettings)) {
                    if (config?.apiKey) {
                        const secretId = PROVIDER_TO_SECRET_ID[provider as AdapterType];
                        if (secretId) {
                            try {
                                await this.setSecret(secretId, config.apiKey);
                                config.apiKey = '';
                                entries.push({
                                    field: `providerSettings.${provider}.apiKey`,
                                    secretId,
                                    success: true,
                                });
                            } catch {
                                entries.push({
                                    field: `providerSettings.${provider}.apiKey`,
                                    secretId,
                                    success: false,
                                });
                            }
                        }
                    }
                }
            }

            // Migrate YouTube API key
            if (settings.youtubeGeminiApiKey) {
                try {
                    await this.setSecret(PLUGIN_SECRET_IDS.YOUTUBE, settings.youtubeGeminiApiKey);
                    settings.youtubeGeminiApiKey = '';
                    entries.push({
                        field: 'youtubeGeminiApiKey',
                        secretId: PLUGIN_SECRET_IDS.YOUTUBE,
                        success: true,
                    });
                } catch {
                    entries.push({
                        field: 'youtubeGeminiApiKey',
                        secretId: PLUGIN_SECRET_IDS.YOUTUBE,
                        success: false,
                    });
                }
            }

            // Migrate PDF API key
            if (settings.pdfApiKey) {
                try {
                    await this.setSecret(PLUGIN_SECRET_IDS.PDF, settings.pdfApiKey);
                    settings.pdfApiKey = '';
                    entries.push({
                        field: 'pdfApiKey',
                        secretId: PLUGIN_SECRET_IDS.PDF,
                        success: true,
                    });
                } catch {
                    entries.push({
                        field: 'pdfApiKey',
                        secretId: PLUGIN_SECRET_IDS.PDF,
                        success: false,
                    });
                }
            }

            // Migrate audio transcription API key
            if (settings.audioTranscriptionApiKey) {
                try {
                    await this.setSecret(PLUGIN_SECRET_IDS.AUDIO, settings.audioTranscriptionApiKey);
                    settings.audioTranscriptionApiKey = '';
                    entries.push({
                        field: 'audioTranscriptionApiKey',
                        secretId: PLUGIN_SECRET_IDS.AUDIO,
                        success: true,
                    });
                } catch {
                    entries.push({
                        field: 'audioTranscriptionApiKey',
                        secretId: PLUGIN_SECRET_IDS.AUDIO,
                        success: false,
                    });
                }
            }

            // Migrate Azure Speech API key (azure-audio plan)
            if (settings.azureSpeechApiKey) {
                try {
                    await this.setSecret(PLUGIN_SECRET_IDS.AZURE_SPEECH, settings.azureSpeechApiKey);
                    settings.azureSpeechApiKey = '';
                    entries.push({
                        field: 'azureSpeechApiKey',
                        secretId: PLUGIN_SECRET_IDS.AZURE_SPEECH,
                        success: true,
                    });
                } catch {
                    entries.push({
                        field: 'azureSpeechApiKey',
                        secretId: PLUGIN_SECRET_IDS.AZURE_SPEECH,
                        success: false,
                    });
                }
            }

            // Migrate Deepgram API key (v2 diarization)
            if (settings.deepgramApiKey) {
                try {
                    await this.setSecret(PLUGIN_SECRET_IDS.DEEPGRAM, settings.deepgramApiKey);
                    settings.deepgramApiKey = '';
                    entries.push({
                        field: 'deepgramApiKey',
                        secretId: PLUGIN_SECRET_IDS.DEEPGRAM,
                        success: true,
                    });
                } catch {
                    entries.push({
                        field: 'deepgramApiKey',
                        secretId: PLUGIN_SECRET_IDS.DEEPGRAM,
                        success: false,
                    });
                }
            }

            // Migrate LLM enhancer Gemini API key (audioNarration LLM pre-pass)
            if (settings.llmEnhancerGeminiApiKey) {
                try {
                    await this.setSecret(PLUGIN_SECRET_IDS.LLM_ENHANCER_GEMINI, settings.llmEnhancerGeminiApiKey);
                    settings.llmEnhancerGeminiApiKey = '';
                    entries.push({
                        field: 'llmEnhancerGeminiApiKey',
                        secretId: PLUGIN_SECRET_IDS.LLM_ENHANCER_GEMINI,
                        success: true,
                    });
                } catch {
                    entries.push({
                        field: 'llmEnhancerGeminiApiKey',
                        secretId: PLUGIN_SECRET_IDS.LLM_ENHANCER_GEMINI,
                        success: false,
                    });
                }
            }

            // Migrate LLM enhancer Anthropic API key (audioNarration LLM pre-pass)
            if (settings.llmEnhancerAnthropicApiKey) {
                try {
                    await this.setSecret(PLUGIN_SECRET_IDS.LLM_ENHANCER_ANTHROPIC, settings.llmEnhancerAnthropicApiKey);
                    settings.llmEnhancerAnthropicApiKey = '';
                    entries.push({
                        field: 'llmEnhancerAnthropicApiKey',
                        secretId: PLUGIN_SECRET_IDS.LLM_ENHANCER_ANTHROPIC,
                        success: true,
                    });
                } catch {
                    entries.push({
                        field: 'llmEnhancerAnthropicApiKey',
                        secretId: PLUGIN_SECRET_IDS.LLM_ENHANCER_ANTHROPIC,
                        success: false,
                    });
                }
            }

            // Mark migration as complete
            settings.secretStorageMigrated = true;
            await this.plugin.saveSettings();

            return {
                migrated: true,
                entries,
            };
        } catch (error) {
            logger.error('Core', 'SecretStorage: Migration failed:', error);
            return {
                migrated: false,
                reason: error instanceof Error ? error.message : 'Unknown error',
                entries,
            };
        }
    }

    /**
     * Check if a specific secret has a value
     */
    async hasSecret(id: string): Promise<boolean> {
        const value = await this.getSecret(id);
        return value !== null && value.length > 0;
    }

    /**
     * Get all standard secret IDs
     */
    getStandardSecretIds(): typeof STANDARD_SECRET_IDS {
        return STANDARD_SECRET_IDS;
    }

    /**
     * Get all plugin-specific secret IDs
     */
    getPluginSecretIds(): typeof PLUGIN_SECRET_IDS {
        return PLUGIN_SECRET_IDS;
    }

    /**
     * Get secret ID for a provider
     */
    getProviderSecretId(provider: AdapterType): string | undefined {
        return PROVIDER_TO_SECRET_ID[provider];
    }
}
